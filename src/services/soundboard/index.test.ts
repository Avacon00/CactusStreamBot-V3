/**
 * Soundboard-Ausgabeweg (§13/§14/§16): `soundboardService.play` entscheidet
 * pro Wiedergabe zwischen OBS-Quelle (Stream hört) und Webview (Streamer
 * hört). Die beiden Betriebsfälle sind die Abnahme aus stream-output.ts:
 *
 * 1. OBS-Routing AUS  → Webview, still im Stream, kein Warnhinweis.
 * 2. OBS-Routing AN   → nur OBS-Quelle (kein Doppelton). Scheitert sie:
 *    SICHTBARE Meldung (warnStreamFallback) plus Webview-Wiedergabe, damit
 *    der Ton nicht einfach verschwindet (V2-Beleg rebuild/11:22).
 *
 * Der Streamfehler wirft bewusst NICHT: die Soundboardseite sperrt jeden
 * Wurf als „Datei fehlt" ein — die Datei ist aber da, nur OBS nicht.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Sound } from "@cactus/contracts";

const {
  readFile, exists, open, ipc,
  applyLocalAudioOutput, obsSoundRoutingEnabled, playSoundOnObsSource, warnStreamFallback,
  settingsState,
} = vi.hoisted(() => ({
  readFile: vi.fn<(path: string) => Promise<Uint8Array>>(),
  exists: vi.fn<(path: string) => Promise<boolean>>(),
  open: vi.fn(),
  ipc: vi.fn(),
  applyLocalAudioOutput: vi.fn(async (): Promise<void> => undefined),
  obsSoundRoutingEnabled: vi.fn<() => boolean>(() => false),
  playSoundOnObsSource: vi.fn(),
  warnStreamFallback: vi.fn(),
  settingsState: vi.fn(),
}));
const settingsRepo = vi.hoisted(() => ({
  getAll: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
  setMany: vi.fn(async (): Promise<void> => undefined),
}));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo }));

vi.mock("@tauri-apps/plugin-fs", () => ({ readFile, exists }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open }));
vi.mock("@/services/ipc", () => ({ ipc }));
vi.mock("@/services/audio-output", () => ({ applyLocalAudioOutput }));
vi.mock("@/stores/useSettingsStore", () => ({ useSettingsStore: { getState: settingsState } }));
vi.mock("./stream-output", () => ({
  obsSoundRoutingEnabled,
  playSoundOnObsSource,
  warnStreamFallback,
}));

import { soundboardService } from "./index";

const SOUND: Sound = {
  id: "s1", name: "Lolwut", path: "/app-media/lolwut.mp3",
  volume: 0.5, enabled: true, category: "", createdAtMs: 0,
};
const BYTES = new Uint8Array([9, 8, 7]);

interface FakeElement {
  node: EventTarget;
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  volume: number;
}

interface AudioStub {
  /** Eintrag pro Konstruktion — volume wird NACH dem Konstruktor gesetzt. */
  elements: FakeElement[];
  ended(): void;
}

/** `new Audio(url)` → EventTarget mit play/pause; ended() feuert das echte Ende. */
function stubAudio(): AudioStub {
  const elements: FakeElement[] = [];
  vi.stubGlobal("URL", { createObjectURL: () => "blob:sound", revokeObjectURL: () => undefined });
  class FakeAudio {
    volume = 1;
    readonly node = new EventTarget();
    play = vi.fn(async () => undefined);
    pause = vi.fn();
    addEventListener = this.node.addEventListener.bind(this.node);
    removeEventListener = this.node.removeEventListener.bind(this.node);
    constructor() {
      elements.push(this as unknown as FakeElement);
    }
  }
  vi.stubGlobal("Audio", FakeAudio);
  return {
    elements,
    ended() {
      const last = elements[elements.length - 1];
      last?.node.dispatchEvent(new Event("ended"));
    },
  };
}

/** Stream-Wiedergabe, die von außen beendet wird. */
function streamPlayback(): {
  finished: Promise<void>;
  stop: ReturnType<typeof vi.fn>;
  succeed: () => void;
  fail: (err: Error) => void;
} {
  let settle: (outcome: { ok: boolean; err?: Error }) => void = () => undefined;
  const finished = new Promise<void>((resolve, reject) => {
    settle = (outcome) => (outcome.ok ? resolve() : reject(outcome.err ?? new Error("stream failed")));
  });
  return {
    finished,
    stop: vi.fn(() => settle({ ok: true })),
    succeed: () => settle({ ok: true }),
    fail: (err) => settle({ ok: false, err }),
  };
}

let audio: AudioStub;

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  audio = stubAudio();
  readFile.mockResolvedValue(BYTES);
  settingsState.mockReturnValue({ settings: { audio: {} } });
  obsSoundRoutingEnabled.mockReturnValue(false);
});

describe("Betriebsfall 1 — OBS ist nicht eingerichtet", () => {
  it("spielt im Webview, wartet auf ended und fasst die OBS-Quelle nicht an", async () => {
    let resolved = false;
    const playback = soundboardService.play(SOUND).then(() => { resolved = true; });
    await vi.waitFor(() => expect(audio.elements).toHaveLength(1));
    const element = audio.elements[0];
    expect(element?.play).toHaveBeenCalledOnce();
    expect(element?.volume).toBe(0.5); // Sound-Lautstärke gilt im Webview
    expect(playSoundOnObsSource).not.toHaveBeenCalled();
    expect(warnStreamFallback).not.toHaveBeenCalled();

    await Promise.resolve();
    expect(resolved).toBe(false); // vor dem echten ended-Ereignis nicht fertig
    audio.ended();
    await playback;
    expect(resolved).toBe(true);
  });
});

describe("Betriebsfall 2 — OBS-Routing ist an", () => {
  it("gehen die Bytes nur auf die OBS-Quelle: kein Webview-Element, kein Doppelton", async () => {
    obsSoundRoutingEnabled.mockReturnValue(true);
    const stream = streamPlayback();
    playSoundOnObsSource.mockReturnValue(stream);
    const onPlaying = vi.fn();

    let resolved = false;
    const playback = soundboardService.play(SOUND, onPlaying).then(() => { resolved = true; });
    await vi.waitFor(() => expect(playSoundOnObsSource).toHaveBeenCalledOnce());

    expect(playSoundOnObsSource.mock.calls[0]?.[0]).toMatchObject({
      name: "Lolwut",
      mime: "audio/mpeg",
      bytes: BYTES,
    });
    expect(audio.elements).toHaveLength(0); // kein zweiter Ton im Webview
    expect(resolved).toBe(false);

    stream.succeed();
    await playback;
    expect(resolved).toBe(true);
    expect(warnStreamFallback).not.toHaveBeenCalled();
  });

  it("verzichtet bei einer bezahlten Prämie auf die lokale Ersatzausgabe", async () => {
    obsSoundRoutingEnabled.mockReturnValue(true);
    const stream = streamPlayback();
    playSoundOnObsSource.mockReturnValue(stream);
    const playback = soundboardService.play(SOUND, undefined, { allowLocalFallback: false });
    stream.fail(new Error("OBS offline"));
    await expect(playback).rejects.toThrow("OBS offline");
    expect(audio.elements).toHaveLength(0);
  });

  it("scheitert der Streamweg: sichtbare Meldung UND lokale Wiedergabe, kein Wurf", async () => {
    obsSoundRoutingEnabled.mockReturnValue(true);
    const stream = streamPlayback();
    playSoundOnObsSource.mockReturnValue(stream);
    stream.fail(new Error("OBS is not connected — the audio source would not play"));

    const playback = soundboardService.play(SOUND);
    await vi.waitFor(() =>
      expect(warnStreamFallback).toHaveBeenCalledWith(
        "Lolwut",
        expect.objectContaining({ message: expect.stringMatching(/OBS is not connected/) }),
      ),
    );
    await vi.waitFor(() => expect(audio.elements).toHaveLength(1)); // lokal trotzdem hörbar
    audio.ended();
    await playback; // play() wirft wegen eines Streamfehlers nicht
  });

  it("fehlende Datei wirft weiterhin — die Seite darf sie als missing zeigen", async () => {
    obsSoundRoutingEnabled.mockReturnValue(true);
    readFile.mockRejectedValue(new Error("os error 2"));

    await expect(soundboardService.play(SOUND)).rejects.toThrow(/sound file not readable/);
    expect(playSoundOnObsSource).not.toHaveBeenCalled();
    expect(warnStreamFallback).not.toHaveBeenCalled();
    expect(audio.elements).toHaveLength(0);
  });
});

describe("stopAll erwischt beide Ausgabewege", () => {
  it("stoppt die OBS-Wiedergabe über deren Job", async () => {
    obsSoundRoutingEnabled.mockReturnValue(true);
    const stream = streamPlayback();
    playSoundOnObsSource.mockReturnValue(stream);

    const playback = soundboardService.play(SOUND);
    await vi.waitFor(() => expect(playSoundOnObsSource).toHaveBeenCalledOnce());
    soundboardService.stopAll();
    expect(stream.stop).toHaveBeenCalledOnce();
    await expect(playback).resolves.toBeUndefined(); // Stopp ist kein Fehler
    expect(audio.elements).toHaveLength(0); // und startet keine lokale Wiedergabe mehr
  });

  it("stoppt ein laufendes Webview-Element", async () => {
    const playback = soundboardService.play(SOUND);
    await vi.waitFor(() => expect(audio.elements).toHaveLength(1));
    soundboardService.stopAll();
    await expect(playback).resolves.toBeUndefined();
    expect(audio.elements[0]?.pause).toHaveBeenCalledOnce();
  });
});

describe("Simultane Wiedergabe-Obergrenze (§16)", () => {
  it("lehnt den 9. gleichzeitig laufenden Sound ab und gibt Slots nach stopAll wieder frei", async () => {
    const running = Array.from({ length: 8 }, () => soundboardService.play(SOUND));
    await vi.waitFor(() => expect(audio.elements).toHaveLength(8));

    await expect(soundboardService.play(SOUND)).rejects.toThrow(/too many concurrent sounds \(max 8\)/);

    soundboardService.stopAll();
    await Promise.all(running);

    const next = soundboardService.play(SOUND);
    await vi.waitFor(() => expect(audio.elements).toHaveLength(9));
    audio.ended();
    await next;
  });
});

describe("Gesamtlautstärke (soundboard.volume)", () => {
  it("speichert den Wert begrenzt auf 0–1 und multipliziert ihn mit der Sound-Lautstärke", async () => {
    await soundboardService.setMasterVolume(1.7);
    expect(settingsRepo.setMany).toHaveBeenLastCalledWith([["soundboard.volume", 1]]);
    await soundboardService.setMasterVolume(0.5);
    expect(settingsRepo.setMany).toHaveBeenLastCalledWith([["soundboard.volume", 0.5]]);
    expect(await soundboardService.getMasterVolume()).toBe(0.5);

    const playback = soundboardService.play(SOUND);
    await vi.waitFor(() => expect(audio.elements).toHaveLength(1));
    expect(audio.elements[0]?.volume).toBe(0.25);
    audio.ended();
    await playback;
    await soundboardService.setMasterVolume(1);
  });
});
