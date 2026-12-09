// @vitest-environment jsdom
/**
 * Audio-Visualizer (§14/§15): Die Messung darf die hörbare Wiedergabe nie anfassen.
 *
 * Befund 27.11.2026: Der Publisher leitete das Wiedergabe-Element über
 * createMediaElementSource durch WebAudio. WebKitGTK spielt so ein Element in
 * rund 100 ms „zu Ende" und ohne einen Ton — sobald die Route gekoppelt war,
 * blieb jede lokale Sprachausgabe stumm.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playInWebview } from "@/services/tts/routing";
import { publishers } from "./audio";

const visualizer = publishers.find((p) => p.id === "pub:audio-visualizer")!;

const RATE = 8000;

/** Erste Sekunde still, zweite Sekunde konstant 0,2 (RMS 0,2 → Anzeige 0,5). */
function samples(): Float32Array {
  const data = new Float32Array(RATE * 2);
  data.fill(0.2, RATE);
  return data;
}

class FakeAudio {
  static last: FakeAudio;
  currentTime = 0;
  volume = 1;
  private listeners = new Map<string, () => void>();
  constructor() {
    FakeAudio.last = this;
  }
  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, listener);
  }
  removeEventListener(type: string): void {
    this.listeners.delete(type);
  }
  play(): Promise<void> {
    return Promise.resolve();
  }
  pause(): void {}
  end(): void {
    this.listeners.get("ended")?.();
  }
}

const decodeAudioData = vi.fn();
const liveAudioContext = vi.fn();
const arrayBuffer = vi.fn(async () => new ArrayBuffer(8));
const audio = { blob: { arrayBuffer } as unknown as Blob, base64: "UklGRg==", mime: "audio/wav" };

beforeEach(() => {
  vi.useFakeTimers();
  decodeAudioData.mockReset().mockResolvedValue({ sampleRate: RATE, getChannelData: () => samples() });
  liveAudioContext.mockClear();
  arrayBuffer.mockClear();
  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal("AudioContext", liveAudioContext);
  vi.stubGlobal(
    "OfflineAudioContext",
    class {
      decodeAudioData = decodeAudioData;
    },
  );
  // jsdom kennt keine Object-URLs.
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => undefined;
});

afterEach(() => {
  visualizer.stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Audio-Visualizer", () => {
  it("misst die abgespielten Daten an der Abspielposition und lässt das Element in Ruhe", async () => {
    const publish = vi.fn();
    visualizer.start({ publish, isPaired: () => true });
    const playback = playInWebview(audio, 1);
    await vi.advanceTimersByTimeAsync(150);
    expect(publish).toHaveBeenLastCalledWith("audio-visualizer", { label: "", level: 0 });

    FakeAudio.last.currentTime = 1.5;
    await vi.advanceTimersByTimeAsync(150);
    const [, loud] = publish.mock.lastCall as [string, { level: number }];
    expect(loud.level).toBeCloseTo(0.5, 5);

    FakeAudio.last.end();
    await expect(playback.finished).resolves.toEqual({ kind: "ended" });
    expect(publish).toHaveBeenLastCalledWith("audio-visualizer", { label: "", level: 0 });
    const calls = publish.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600);
    expect(publish).toHaveBeenCalledTimes(calls);

    // Kein Live-WebAudio-Graph: Er nähme dem Element den Ton.
    expect(liveAudioContext).not.toHaveBeenCalled();
  });

  it("liest und dekodiert nichts, solange niemand die Route gekoppelt hat", async () => {
    const publish = vi.fn();
    visualizer.start({ publish, isPaired: () => false });
    playInWebview(audio, 1);
    await vi.advanceTimersByTimeAsync(600);
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(decodeAudioData).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("bleibt dunkel und warnt einmal, wenn die Daten nicht lesbar sind", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    decodeAudioData.mockRejectedValue(new Error("unsupported"));
    const publish = vi.fn();
    visualizer.start({ publish, isPaired: () => true });
    for (let i = 0; i < 2; i += 1) {
      const playback = playInWebview(audio, 1);
      await vi.advanceTimersByTimeAsync(300);
      FakeAudio.last.end();
      await expect(playback.finished).resolves.toEqual({ kind: "ended" });
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls.every(([, data]) => (data as { level: number }).level === 0)).toBe(true);
  });

  it("misst nicht mehr, wenn die Wiedergabe vor dem Dekodieren endet", async () => {
    let decoded: (value: unknown) => void = () => undefined;
    decodeAudioData.mockReturnValue(new Promise((resolve) => (decoded = resolve)));
    const publish = vi.fn();
    visualizer.start({ publish, isPaired: () => true });
    const playback = playInWebview(audio, 1);
    await vi.advanceTimersByTimeAsync(0);
    FakeAudio.last.end();
    await playback.finished;
    const calls = publish.mock.calls.length;
    decoded({ sampleRate: RATE, getChannelData: () => samples() });
    await vi.advanceTimersByTimeAsync(600);
    expect(publish).toHaveBeenCalledTimes(calls);
  });
});
