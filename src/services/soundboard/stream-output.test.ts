/**
 * Soundboard → Stream-Signalweg (§13/§14/§16, Gateway-Route "audio"):
 * Der Erfolg ist an den Gateway-Status "done" gebunden, jeder andere Ausgang
 * wirft. Ein Format, das audio.html nicht kennt, und ein OBS ohne Verbindung
 * werden abgewiesen, BEVOR publiziert wird — sonst hinge der Job 15 s im
 * Claim-Timeout und der Streamer hört nichts.
 *
 * Der Gateway-Status nennt immer die JOB-ID der aktuell hinterlegten Zustellung
 * (Rust `AudioDelivery::status`), deshalb spiegelt das statuses()-Mock die
 * publizierte Job-ID zurück; nur die Verdrängungs-Prüfung nutzt eine fremde.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { publish, audioStatus, isConnected, settingsState } = vi.hoisted(() => ({
  publish: vi.fn<(route: string, data: unknown) => Promise<void>>(),
  audioStatus: vi.fn<() => Promise<{ jobId?: string; state: string; reason?: string }>>(),
  isConnected: vi.fn<() => boolean>(() => true),
  settingsState: vi.fn(),
}));

vi.mock("@/services/gateway", () => ({ gatewayService: { publish, audioStatus } }));
vi.mock("@/services/obs/client", () => ({ obsClient: { isConnected } }));
vi.mock("@/stores/useSettingsStore", () => ({ useSettingsStore: { getState: settingsState } }));

import {
  obsSoundRoutingEnabled,
  obsSupportsMime,
  playSoundOnObsSource,
  type ObsSoundRequest,
} from "./stream-output";

const BYTES = new Uint8Array([1, 2, 3, 4]);

/**Publizierte Job-ID — das Status-Mock muss sie zurückspielen, sonst "verdrängt". */
let publishedJobId = "";
/** Gestartete Wiedergaben: afterEach stoppt sie, damit kein Poll in den nächsten Test läuft. */
const started: Array<{ stop: () => void }> = [];

function request(patch: Partial<ObsSoundRequest> = {}): ObsSoundRequest {
  return { name: "Lolwut", mime: "audio/mpeg", bytes: BYTES, ...patch };
}

function start(patch: Partial<ObsSoundRequest> = {}): ObsSoundPlaybackLike {
  const playback = playSoundOnObsSource(request(patch));
  started.push(playback);
  return playback;
}

type ObsSoundPlaybackLike = { finished: Promise<void>; stop(): void };

/** Statusfolgen; das letzte Glied wiederholt sich. `jobId` ggf. explizit fremd. */
function statuses(list: Array<{ state: string; jobId?: string; reason?: string }>): void {
  let index = 0;
  audioStatus.mockImplementation(async () => {
    const entry = list[Math.min(index, list.length - 1)] ?? { state: "idle" };
    index += 1;
    return { jobId: publishedJobId, ...entry };
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.useRealTimers();
  publishedJobId = "";
  started.length = 0;
  publish.mockReset().mockImplementation(async (_route: string, data: unknown) => {
    const action = (data as { action?: string }).action;
    if (action === "play") publishedJobId = String((data as { jobId?: string }).jobId ?? "");
  });
  audioStatus.mockReset();
  isConnected.mockReset().mockReturnValue(true);
  settingsState.mockReset().mockReturnValue({ settings: { audio: { obsRoutingEnabled: true } } });
});

afterEach(() => {
  for (const playback of started) playback.stop();
  started.length = 0;
  vi.useRealTimers();
});

describe("Vorprüfungen ohne Gateway-Last", () => {
  it("obsSupportsMime kennt nur die Typen aus audio.html", () => {
    expect(obsSupportsMime("audio/mpeg")).toBe(true);
    expect(obsSupportsMime("audio/flac")).toBe(true);
    expect(obsSupportsMime("")).toBe(false);
    expect(obsSupportsMime("audio/3gpp")).toBe(false);
  });

  it("obsSoundRoutingEnabled liest genau das eine Flag", () => {
    expect(obsSoundRoutingEnabled()).toBe(true);
    settingsState.mockReturnValue({ settings: { audio: { obsRoutingEnabled: false } } });
    expect(obsSoundRoutingEnabled()).toBe(false);
    settingsState.mockReturnValue({ settings: null });
    expect(obsSoundRoutingEnabled()).toBe(false);
  });

  it("unbekanntes Format: Wurf, bevor irgendetwas publiziert wird", async () => {
    await expect(start({ mime: "" }).finished).rejects.toThrow(/does not know this sound format/);
    expect(publish).not.toHaveBeenCalled();
  });

  it("OBS nicht verbunden: Wurf, kein Publish (die Quelle würde nie claimen)", async () => {
    isConnected.mockReturnValue(false);
    await expect(start().finished).rejects.toThrow(/OBS is not connected/);
    expect(publish).not.toHaveBeenCalled();
  });

  it("leere Datei: Wurf", async () => {
    await expect(start({ bytes: new Uint8Array(0) }).finished).rejects.toThrow(/empty/);
    expect(publish).not.toHaveBeenCalled();
  });

  it("Sound über der Payload-Grenze: Wurf statt Gateway-Ablehnung", async () => {
    await expect(start({ bytes: new Uint8Array(12_000_001) }).finished).rejects.toThrow(/too large/);
    expect(publish).not.toHaveBeenCalled();
  });
});

describe("Wiedergabe über die Browserquelle", () => {
  it("bestätigt kurze Sounds, wenn schon die erste Abfrage done meldet", async () => {
    statuses([{ state: "idle" }, { state: "done" }]);
    const onPlaying = vi.fn();
    await start({ onPlaying }).finished;
    expect(onPlaying).toHaveBeenCalledOnce();
  });

  it("löst erst bei Gateway-Status done — onPlaying bei playing", async () => {
    vi.useFakeTimers();
    statuses([{ state: "idle" }, { state: "claimed" }, { state: "playing" }, { state: "done" }]);
    const onPlaying = vi.fn();
    const playback = start({ onPlaying });
    let done = false;
    void playback.finished.then(() => { done = true; });

    await vi.advanceTimersByTimeAsync(0); // Publish + erste beiden Polls anstößen
    expect(publish).toHaveBeenCalledTimes(1);
    expect(done).toBe(false);
    expect(onPlaying).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(250);
    expect(onPlaying).toHaveBeenCalledOnce();
    expect(done).toBe(false);

    await vi.advanceTimersByTimeAsync(250);
    expect(done).toBe(true);

    const payload = publish.mock.calls[0]?.[1];
    expect(payload).toEqual(
      expect.objectContaining({
        action: "play",
        // Der Gateway verlangt eine Job-ID (audio.rs: "audio requires a job ID").
        jobId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-/),
        label: "",
        mime: "audio/mpeg",
        wavBase64: "AQIDBA==",
      }),
    );
  });

  it("Gateway meldet failed: Wurf mit dem Grund des Overlays", async () => {
    statuses([
      { state: "idle" },
      { state: "failed", reason: "OBS browser source could not play the audio" },
    ]);
    await expect(start().finished).rejects.toThrow(/could not play the audio/);
  });

  it("Job wird von einer anderen Quelle verdrängt: Wurf plus stop am Gateway", async () => {
    statuses([{ state: "idle" }, { state: "playing", jobId: "someone-else" }]);
    await expect(start().finished).rejects.toThrow(/replaced by another source/);
    const playJobId = (publish.mock.calls[0]?.[1] as { jobId: string }).jobId;
    expect(playJobId).toMatch(/^[0-9a-f-]{36}$/);
    // Aufgeräumt wird die EIGENE Job-ID — nicht die des Verdrängers.
    expect(publish).toHaveBeenLastCalledWith("audio", { action: "stop", jobId: playJobId });
  });

  it("freier Slot erst, wenn der TTS-Job durch ist: gewartet, dann publiziert", async () => {
    vi.useFakeTimers();
    statuses([
      { state: "playing", jobId: "tts-1" },
      { state: "playing", jobId: "tts-1" },
      { state: "done", jobId: "tts-1" },
      { state: "claimed" },
      { state: "playing" },
      { state: "done" },
    ]);
    const playback = start();
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).not.toHaveBeenCalled(); // Slot noch belegt
    await vi.advanceTimersByTimeAsync(500);
    expect(publish).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_000);
    await playback.finished;
  });

  it("Slot bleibt belegt: nach der Wartezeit wirft es, statt stumm zu enden", async () => {
    vi.useFakeTimers();
    audioStatus.mockResolvedValue({ jobId: "tts-1", state: "playing" });
    const playback = start();
    let outcome = "pending";
    void playback.finished.then(
      () => { outcome = "resolved"; },
      () => { outcome = "rejected"; },
    );
    await vi.advanceTimersByTimeAsync(2_000);
    expect(outcome).toBe("rejected");
    expect(publish).not.toHaveBeenCalled();
    await expect(playback.finished).rejects.toThrow(/still playing another job/);
  });

  it("stop() meldet den Job am Gateway ab und erfüllt finished ohne Fehler", async () => {
    vi.useFakeTimers();
    statuses([{ state: "idle" }, { state: "claimed" }]);
    const playback = start();
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenCalledOnce();
    const jobId = publishedJobId;
    playback.stop();
    await playback.finished; // kein Wurf: ein Nutzerstopp ist kein Fehler
    expect(publish).toHaveBeenLastCalledWith("audio", { action: "stop", jobId });
  });

  it("Stoppend, während auf den freien Slot gewartet wird: kein Publish, kein Pollen mehr", async () => {
    vi.useFakeTimers();
    audioStatus.mockResolvedValue({ jobId: "tts-1", state: "playing" });
    const playback = start();
    await vi.advanceTimersByTimeAsync(500);
    expect(publish).not.toHaveBeenCalled();

    playback.stop();
    const callsAtStop = audioStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2_000);

    await expect(playback.finished).resolves.toBeUndefined();
    expect(publish).not.toHaveBeenCalled();
    // Nach dem Abbruch wird der Gateway nicht weiter abgefragt.
    expect(audioStatus.mock.calls).toHaveLength(callsAtStop);
  });
});
