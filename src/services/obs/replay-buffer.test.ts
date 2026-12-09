import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { request, isConnected, saveReplayBuffer, getAll } = vi.hoisted(() => ({
  request: vi.fn(), isConnected: vi.fn(), saveReplayBuffer: vi.fn(), getAll: vi.fn(),
}));
vi.mock("./client", () => ({ obsClient: { request, isConnected, saveReplayBuffer } }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll } }));

import { REPLAY_CHAT_INTERVAL_MS, REPLAY_MIN_FREE_DISK_MB, autoStartReplayBufferIfEnabled, resetReplayGuard, saveLocalClipIfEnabled, saveReplayGuarded, ObsNotConnected } from "./replay-buffer";

/** OBS-Antworten: Pufferzustand und freier Platz auf dem Aufnahmevolume (`GetStats`, MB). */
function bufferRunning(running: boolean, availableDiskSpace: unknown = 500_000): void {
  request.mockImplementation(async (type: string) => {
    if (type === "GetReplayBufferStatus") return { outputActive: running };
    if (type === "GetStats") return { availableDiskSpace };
    return {};
  });
}

describe("saveLocalClipIfEnabled", () => {
  beforeEach(() => {
    resetReplayGuard();
    request.mockReset();
    saveReplayBuffer.mockReset().mockResolvedValue(undefined);
    isConnected.mockReset().mockReturnValue(true);
    getAll.mockReset().mockResolvedValue({ "obs.saveReplayOnClip": true });
  });

  it("does nothing and does not touch OBS while the switch is off", async () => {
    getAll.mockResolvedValue({});
    expect(await saveLocalClipIfEnabled(["moderator"])).toEqual({ kind: "off" });
    expect(request).not.toHaveBeenCalled();
  });

  it("saves the replay when the buffer is running", async () => {
    bufferRunning(true);
    expect(await saveLocalClipIfEnabled(["moderator"])).toEqual({ kind: "saved" });
    expect(saveReplayBuffer).toHaveBeenCalledTimes(1);
  });

  it("starts a stopped buffer when auto-start is on and says the clip was NOT saved", async () => {
    getAll.mockResolvedValue({ "obs.saveReplayOnClip": true, "obs.autoStartReplayBuffer": true });
    bufferRunning(false);
    expect(await saveLocalClipIfEnabled(["moderator"])).toEqual({ kind: "started" });
    expect(request).toHaveBeenCalledWith("StartReplayBuffer");
    expect(saveReplayBuffer).not.toHaveBeenCalled();
  });

  it("fails loudly when the buffer is stopped and auto-start is off", async () => {
    bufferRunning(false);
    resetReplayGuard();
    await expect(saveLocalClipIfEnabled(["moderator"])).rejects.toThrow("not running");
    expect(request).not.toHaveBeenCalledWith("StartReplayBuffer");
  });

  it("fails loudly when OBS is not connected and passes OBS errors through", async () => {
    isConnected.mockReturnValue(false);
    resetReplayGuard();
    await expect(saveLocalClipIfEnabled(["moderator"])).rejects.toThrow(ObsNotConnected);
    resetReplayGuard();
    isConnected.mockReturnValue(true);
    request.mockRejectedValue(new Error("replay buffer is not enabled in OBS"));
    resetReplayGuard();
    await expect(saveLocalClipIfEnabled(["moderator"])).rejects.toThrow("not enabled in OBS");
  });
});

describe("autoStartReplayBufferIfEnabled", () => {
  beforeEach(() => {
    request.mockReset();
    isConnected.mockReset().mockReturnValue(true);
    getAll.mockReset().mockResolvedValue({ "obs.autoStartReplayBuffer": true });
  });

  it("starts a stopped buffer once", async () => {
    bufferRunning(false);
    expect(await autoStartReplayBufferIfEnabled()).toBe(true);
    expect(request).toHaveBeenCalledWith("StartReplayBuffer");
  });

  it("leaves a running buffer and a switched-off setting alone", async () => {
    bufferRunning(true);
    expect(await autoStartReplayBufferIfEnabled()).toBe(false);
    expect(request).not.toHaveBeenCalledWith("StartReplayBuffer");
    getAll.mockResolvedValue({});
    request.mockClear();
    expect(await autoStartReplayBufferIfEnabled()).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("Grenzen für lokale Replays (Audit H2)", () => {
  const OPEN_TO_ALL = { "obs.saveReplayOnClip": true, "obs.replayOnClipMinRole": "everyone" };

  beforeEach(() => {
    vi.useFakeTimers();
    resetReplayGuard();
    request.mockReset();
    saveReplayBuffer.mockReset().mockResolvedValue(undefined);
    isConnected.mockReset().mockReturnValue(true);
    getAll.mockReset().mockResolvedValue(OPEN_TO_ALL);
    bufferRunning(true);
  });

  afterEach(() => vi.useRealTimers());

  it("lässt bei gleichzeitigen Aufrufen vieler Zuschauer genau einen Save zu", async () => {
    const outcomes = await Promise.all(Array.from({ length: 25 }, () => saveLocalClipIfEnabled(["everyone"])));
    expect(saveReplayBuffer).toHaveBeenCalledTimes(1);
    expect(outcomes.filter((o) => o.kind === "saved")).toHaveLength(1);
    expect(outcomes.filter((o) => o.kind === "limited")).toHaveLength(24);
  });

  it("hält das gemeinsame Zeitfenster über Zuschauer und Befehle hinweg ein", async () => {
    await saveLocalClipIfEnabled(["everyone"]);
    await vi.advanceTimersByTimeAsync(REPLAY_CHAT_INTERVAL_MS - 1);
    expect(await saveLocalClipIfEnabled(["vip"])).toEqual({ kind: "limited" });
    await expect(saveReplayGuarded("chat")).rejects.toMatchObject({ reason: "cooldown" });
    expect(saveReplayBuffer).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(await saveLocalClipIfEnabled(["everyone"])).toEqual({ kind: "saved" });
    expect(saveReplayBuffer).toHaveBeenCalledTimes(2);
  });

  it("startet keinen zweiten Save, solange einer läuft, auch nicht vom Bedienfeld", async () => {
    let finish!: () => void;
    saveReplayBuffer.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    const running = saveReplayGuarded("operator");
    await vi.advanceTimersByTimeAsync(REPLAY_CHAT_INTERVAL_MS * 2);
    await expect(saveReplayGuarded("operator")).rejects.toMatchObject({ reason: "busy" });
    expect(await saveLocalClipIfEnabled(["everyone"])).toEqual({ kind: "limited" });
    expect(saveReplayBuffer).toHaveBeenCalledTimes(1);
    finish();
    await running;
    await saveReplayGuarded("operator");
    expect(saveReplayBuffer).toHaveBeenCalledTimes(2);
  });

  it("gibt den Platz nach einem gescheiterten Save wieder frei", async () => {
    saveReplayBuffer.mockRejectedValueOnce(new Error("OBS says no"));
    await expect(saveReplayGuarded("operator")).rejects.toThrow("OBS says no");
    await saveReplayGuarded("operator");
    expect(saveReplayBuffer).toHaveBeenCalledTimes(2);
  });

  it("startet bei knapper Platzreserve keinen Save, egal wer auslöst", async () => {
    bufferRunning(true, REPLAY_MIN_FREE_DISK_MB - 1);
    await expect(saveLocalClipIfEnabled(["everyone"])).rejects.toMatchObject({ reason: "low-disk" });
    await expect(saveReplayGuarded("operator")).rejects.toMatchObject({ reason: "low-disk" });
    expect(saveReplayBuffer).not.toHaveBeenCalled();

    bufferRunning(true, REPLAY_MIN_FREE_DISK_MB);
    await saveReplayGuarded("operator");
    expect(saveReplayBuffer).toHaveBeenCalledTimes(1);
  });

  it("speichert nicht, wenn OBS den freien Platz nicht nennt", async () => {
    bufferRunning(true, undefined);
    request.mockImplementation(async (type: string) => (type === "GetReplayBufferStatus" ? { outputActive: true } : {}));
    await expect(saveReplayGuarded("operator")).rejects.toMatchObject({ reason: "disk-unknown" });
    request.mockImplementation(async (type: string) => {
      if (type === "GetStats") throw new Error("request failed");
      return { outputActive: true };
    });
    await expect(saveReplayGuarded("operator")).rejects.toMatchObject({ reason: "disk-unknown" });
    expect(saveReplayBuffer).not.toHaveBeenCalled();
  });

  it("meldet ohne OBS-Verbindung die Verbindung, nicht den Speicherplatz", async () => {
    isConnected.mockReturnValue(false);
    await expect(saveReplayGuarded("operator")).rejects.toThrow(ObsNotConnected);
    expect(request).not.toHaveBeenCalled();
  });

  it("verlangt für den lokalen Save standardmäßig Moderationsrechte", async () => {
    getAll.mockResolvedValue({ "obs.saveReplayOnClip": true, "obs.autoStartReplayBuffer": true });
    for (const roles of [["everyone"], ["everyone", "subscriber"], ["everyone", "vip"]] as const) {
      expect(await saveLocalClipIfEnabled([...roles])).toEqual({ kind: "not-allowed" });
    }
    expect(request).not.toHaveBeenCalled();
    // Abgewiesene Zuschauer verbrauchen das Zeitfenster nicht.
    expect(await saveLocalClipIfEnabled(["everyone", "moderator"])).toEqual({ kind: "saved" });
  });

  it("behandelt einen unbekannten Rollenwert wie den Standard", async () => {
    getAll.mockResolvedValue({ "obs.saveReplayOnClip": true, "obs.replayOnClipMinRole": "viewer" });
    expect(await saveLocalClipIfEnabled(["everyone"])).toEqual({ kind: "not-allowed" });
  });
});
