// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConnectionStore } from "./useConnectionStore";

const { twitchApi, recordViewerSample, reportStorageFailure } = vi.hoisted(() => ({
  twitchApi: {
    getStreamInfo: vi.fn(),
    getChannelInfo: vi.fn(),
  },
  recordViewerSample: vi.fn(),
  reportStorageFailure: vi.fn(),
}));

vi.mock("@/services/twitch/api", () => ({ twitchApi }));
vi.mock("@/services/database/repositories/stats", () => ({ statsRepo: { recordViewerSample } }));
vi.mock("@/services/database/storage-health", () => ({ reportStorageFailure }));

import { useLiveStreamStore, STREAM_POLL_INTERVAL_MS } from "./useLiveStreamStore";

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  twitchApi.getStreamInfo.mockReset();
  twitchApi.getChannelInfo.mockReset();
  recordViewerSample.mockReset();
  recordViewerSample.mockResolvedValue(true);
  reportStorageFailure.mockReset();
  useConnectionStore.setState((s) => ({
    ...s,
    twitch: {
      ...s.twitch,
      api: { state: "not-configured" },
    },
  }));
  useLiveStreamStore.getState().stopPolling();
  useLiveStreamStore.getState().reset();
});

const liveInfo = {
  live: true,
  streamId: "stream-123",
  startedAtMs: 1_700_000_000_000,
  title: "Live!",
  gameName: "Games",
  viewerCount: 42,
};

describe("viewer history", () => {
  it("restores only the confirmed stream's samples and deduplicates a quick restart", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getStreamInfo.mockResolvedValue({ ...liveInfo, viewerCount: 0 });
    const firstAt = Date.now();

    await Promise.all([
      useLiveStreamStore.getState().refresh(),
      useLiveStreamStore.getState().refresh(),
    ]);
    expect(useLiveStreamStore.getState().viewerHistory).toEqual([
      { streamId: "stream-123", observedAtMs: firstAt, viewerCount: 0 },
    ]);

    useLiveStreamStore.getState().reset();
    await vi.advanceTimersByTimeAsync(1000);
    twitchApi.getStreamInfo.mockResolvedValue(liveInfo);
    await useLiveStreamStore.getState().refresh();
    expect(useLiveStreamStore.getState().viewerCount).toBe(42);
    expect(useLiveStreamStore.getState().viewerHistory.map((sample) => sample.viewerCount)).toEqual([0]);

    await vi.advanceTimersByTimeAsync(STREAM_POLL_INTERVAL_MS);
    await useLiveStreamStore.getState().refresh();
    expect(useLiveStreamStore.getState().viewerHistory.map((sample) => sample.viewerCount)).toEqual([0, 42]);

    await vi.advanceTimersByTimeAsync(STREAM_POLL_INTERVAL_MS);
    await useLiveStreamStore.getState().refresh();
    expect(useLiveStreamStore.getState().viewerHistory.map((sample) => sample.viewerCount)).toEqual([0, 42, 42]);

    twitchApi.getStreamInfo.mockResolvedValue({ ...liveInfo, streamId: "stream-456", viewerCount: 7 });
    await useLiveStreamStore.getState().refresh();
    expect(useLiveStreamStore.getState().viewerHistory.map((sample) => sample.viewerCount)).toEqual([7]);
  });

  it("does not sample EventSub transitions or Helix results without a stream identity", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    useLiveStreamStore.getState().setStreamStatus(true, liveInfo.startedAtMs);
    expect(useLiveStreamStore.getState().viewerCount).toBeNull();
    expect(useLiveStreamStore.getState().viewerHistory).toEqual([]);

    twitchApi.getStreamInfo.mockResolvedValue({ ...liveInfo, streamId: undefined });
    await useLiveStreamStore.getState().refresh();
    expect(useLiveStreamStore.getState().viewerHistory).toEqual([]);
    expect(localStorage.length).toBe(0);
  });

  it("leaves gaps for Helix errors and unconfirmed counts while clearing the current count", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    const firstAt = Date.now();
    twitchApi.getStreamInfo.mockResolvedValueOnce(liveInfo)
      .mockRejectedValueOnce(new Error("Helix unavailable"))
      .mockResolvedValueOnce({ ...liveInfo, viewerCount: null })
      .mockResolvedValueOnce({ ...liveInfo, viewerCount: -1 })
      .mockResolvedValueOnce({ ...liveInfo, viewerCount: 23 });
    await useLiveStreamStore.getState().refresh();

    for (let i = 0; i < 3; i += 1) {
      await vi.advanceTimersByTimeAsync(STREAM_POLL_INTERVAL_MS);
      await useLiveStreamStore.getState().refresh();
      expect(useLiveStreamStore.getState().viewerCount).toBeNull();
    }

    await vi.advanceTimersByTimeAsync(STREAM_POLL_INTERVAL_MS);
    await useLiveStreamStore.getState().refresh();
    expect(useLiveStreamStore.getState().viewerHistory).toEqual([
      { streamId: "stream-123", observedAtMs: firstAt, viewerCount: 42 },
      { streamId: "stream-123", observedAtMs: firstAt + 60_000, viewerCount: 23 },
    ]);
  });

  it("discards an outstanding response after disconnect and resumes from a fresh request", async () => {
    let resolveOld!: (info: typeof liveInfo) => void;
    twitchApi.getStreamInfo.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
    useConnectionStore.getState().setTwitch("api", "connected");
    useLiveStreamStore.getState().startPolling();
    const old = useLiveStreamStore.getState().refresh();
    useConnectionStore.getState().setTwitch("api", "disconnected");
    expect(useLiveStreamStore.getState().viewerHistory).toEqual([]);

    twitchApi.getStreamInfo.mockResolvedValueOnce({ ...liveInfo, viewerCount: 14 });
    useConnectionStore.getState().setTwitch("api", "connected");
    await useLiveStreamStore.getState().refresh();
    resolveOld(liveInfo);
    await old;
    expect(useLiveStreamStore.getState().viewerCount).toBe(14);
    expect(useLiveStreamStore.getState().viewerHistory.map((sample) => sample.viewerCount)).toEqual([14]);
  });

  it("drops an older live poll when EventSub reports the stream went offline", async () => {
    let resolve!: (info: typeof liveInfo) => void;
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getStreamInfo.mockReturnValueOnce(new Promise((complete) => { resolve = complete; }));
    const pending = useLiveStreamStore.getState().refresh();
    useLiveStreamStore.getState().setStreamStatus(false);
    resolve(liveInfo);
    await pending;
    expect(useLiveStreamStore.getState().live).toBe(false);
    expect(useLiveStreamStore.getState().viewerHistory).toEqual([]);
  });

  it("does not sample a reply from a request outstanding through a long suspension", async () => {
    let resolve!: (info: typeof liveInfo) => void;
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getStreamInfo.mockReturnValueOnce(new Promise((complete) => { resolve = complete; }));
    const pending = useLiveStreamStore.getState().refresh();
    await vi.advanceTimersByTimeAsync(120_000);
    resolve(liveInfo);

    await expect(pending).resolves.toBeNull();
    expect(useLiveStreamStore.getState().viewerCount).toBeNull();
    expect(useLiveStreamStore.getState().viewerHistory).toEqual([]);
  });

  it("keeps the last saved sample and reports a failed write until storage recovers", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getStreamInfo.mockResolvedValueOnce(liveInfo)
      .mockResolvedValueOnce({ ...liveInfo, viewerCount: 99 })
      .mockResolvedValueOnce({ ...liveInfo, viewerCount: 24 });
    await useLiveStreamStore.getState().refresh();
    await vi.advanceTimersByTimeAsync(STREAM_POLL_INTERVAL_MS);

    const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw new DOMException("Storage quota exceeded", "QuotaExceededError");
    });
    try {
      await useLiveStreamStore.getState().refresh();
      expect(useLiveStreamStore.getState().viewerHistoryError).toBe(true);
      expect(useLiveStreamStore.getState().viewerCount).toBe(99);
      expect(useLiveStreamStore.getState().viewerHistory.map((sample) => sample.viewerCount)).toEqual([42]);

      await vi.advanceTimersByTimeAsync(STREAM_POLL_INTERVAL_MS);
      await useLiveStreamStore.getState().refresh();
      expect(useLiveStreamStore.getState().viewerHistoryError).toBe(false);
      expect(useLiveStreamStore.getState().viewerHistory.map((sample) => sample.viewerCount)).toEqual([42, 24]);
    } finally {
      storage.mockRestore();
    }
  });
});

afterEach(() => {
  useLiveStreamStore.getState().stopPolling();
  useLiveStreamStore.getState().reset();
  vi.useRealTimers();
});

describe("useLiveStreamStore", () => {
  it("lädt Live-Telemetrie und übernimmt Titel, Spiel, Startzeit und Zuschauer", async () => {
    twitchApi.getStreamInfo.mockResolvedValue({
      live: true,
      startedAtMs: 1_700_000_000_000,
      title: "Code & Coffee",
      gameName: "Software and Game Development",
      viewerCount: 128,
    });

    await useLiveStreamStore.getState().refresh();

    const state = useLiveStreamStore.getState();
    expect(state.live).toBe(true);
    expect(state.startedAtMs).toBe(1_700_000_000_000);
    expect(state.title).toBe("Code & Coffee");
    expect(state.gameName).toBe("Software and Game Development");
    expect(state.viewerCount).toBe(128);
    expect(state.error).toBeNull();
    expect(twitchApi.getChannelInfo).not.toHaveBeenCalled();
  });

  it("zieht bei Offline-Stream die Kanalinfo nach, damit Titel & Spiel vor Go-Live sichtbar bleiben", async () => {
    twitchApi.getStreamInfo.mockResolvedValue({
      live: false,
      startedAtMs: null,
      title: "",
      gameName: "",
      viewerCount: null,
    });
    twitchApi.getChannelInfo.mockResolvedValue({
      title: "Geplanter Titel",
      gameId: "123",
      gameName: "Just Chatting",
    });

    await useLiveStreamStore.getState().refresh();

    const state = useLiveStreamStore.getState();
    expect(state.live).toBe(false);
    expect(state.startedAtMs).toBeNull();
    expect(state.viewerCount).toBeNull();
    expect(state.title).toBe("Geplanter Titel");
    expect(state.gameName).toBe("Just Chatting");
  });

  it("dedupliziert parallele refresh()-Aufrufe auf genau einen Helix-Request", async () => {
    let resolveInfo!: (v: unknown) => void;
    twitchApi.getStreamInfo.mockReturnValue(
      new Promise((resolve) => {
        resolveInfo = resolve;
      }),
    );

    const p1 = useLiveStreamStore.getState().refresh();
    const p2 = useLiveStreamStore.getState().refresh();
    expect(twitchApi.getStreamInfo).toHaveBeenCalledTimes(1);

    resolveInfo({
      live: true,
      startedAtMs: 1000,
      title: "Live!",
      gameName: "Games",
      viewerCount: 42,
    });
    await Promise.all([p1, p2]);
    expect(useLiveStreamStore.getState().live).toBe(true);
  });

  it("pollt nur bei verbundener Twitch-API und setzt bei Trennung zurück (§06)", async () => {
    twitchApi.getStreamInfo.mockResolvedValue({
      live: true,
      startedAtMs: 5000,
      title: "Polling Live",
      gameName: "Retro",
      viewerCount: 19,
    });

    useLiveStreamStore.getState().startPolling();
    expect(twitchApi.getStreamInfo).not.toHaveBeenCalled();

    useConnectionStore.setState((s) => ({
      ...s,
      twitch: { ...s.twitch, api: { state: "connected" } },
    }));
    await vi.advanceTimersByTimeAsync(0);
    expect(twitchApi.getStreamInfo).toHaveBeenCalledTimes(1);
    expect(useLiveStreamStore.getState().live).toBe(true);

    await vi.advanceTimersByTimeAsync(STREAM_POLL_INTERVAL_MS);
    expect(twitchApi.getStreamInfo).toHaveBeenCalledTimes(2);

    useConnectionStore.setState((s) => ({
      ...s,
      twitch: { ...s.twitch, api: { state: "disconnected" } },
    }));
    expect(useLiveStreamStore.getState().live).toBe(false);
    expect(useLiveStreamStore.getState().title).toBe("");

    await vi.advanceTimersByTimeAsync(STREAM_POLL_INTERVAL_MS);
    expect(twitchApi.getStreamInfo).toHaveBeenCalledTimes(2);
  });

  it("speichert Helix-Fehler ehrlich ohne vorherige Meta-Daten wegzuwerfen", async () => {
    useLiveStreamStore.getState().setChannelMeta({ title: "Vorher", gameName: "Just Chatting" });
    twitchApi.getStreamInfo.mockRejectedValue(new Error("Helix 503"));

    await useLiveStreamStore.getState().refresh();

    const state = useLiveStreamStore.getState();
    expect(state.loading).toBe(false);
    expect(state.error).toBe("Helix 503");
    expect(state.title).toBe("Vorher");
  });
});

describe("Zuschauer-Stichproben für die Statistik", () => {
  it("gibt die gemessene Zahl an das Repository weiter, solange der Stream live ist", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getStreamInfo.mockResolvedValue(liveInfo);
    await useLiveStreamStore.getState().refresh();
    expect(recordViewerSample).toHaveBeenCalledTimes(1);
    expect(recordViewerSample).toHaveBeenCalledWith(42, expect.any(Number));
  });

  it("schreibt nichts, wenn der Stream offline ist oder keine Zahl kam", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getStreamInfo.mockResolvedValue({ live: false, startedAtMs: null, title: "", gameName: "", viewerCount: null });
    await useLiveStreamStore.getState().refresh();
    twitchApi.getStreamInfo.mockResolvedValue({ ...liveInfo, viewerCount: null });
    await useLiveStreamStore.getState().refresh();
    expect(recordViewerSample).not.toHaveBeenCalled();
  });

  it("ein Schreibfehler wird gemeldet und stört den Poll nicht", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    recordViewerSample.mockRejectedValue(new Error("disk full"));
    twitchApi.getStreamInfo.mockResolvedValue(liveInfo);
    await useLiveStreamStore.getState().refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(reportStorageFailure).toHaveBeenCalledWith("viewer_samples.insert", expect.any(Error));
    expect(useLiveStreamStore.getState().viewerCount).toBe(42);
    expect(useLiveStreamStore.getState().error).toBeNull();
  });
});
