/**
 * OBS-Statistik (§3.8a): gelesene Werte zeigen, nichts erfinden, alte Werte
 * bei Trennung verwerfen. Der Request heißt `GetStats` — `GetStreamStats`
 * existiert in obs-websocket 5.x nicht (Beleg: Header von stats.ts).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { obsClient } = vi.hoisted(() => ({
  obsClient: {
    request: vi.fn<(type: string, data?: Record<string, unknown>) => Promise<Record<string, unknown>>>(),
    isConnected: vi.fn<() => boolean>(() => true),
  },
}));

vi.mock("./client", () => ({ obsClient }));

type StatsModule = typeof import("@/services/obs/stats");
let stats: StatsModule;

/** Die 11 Felder, die obs-websocket 5.0.0 und master unter GetStats listen. */
const FULL_ANSWER: Record<string, unknown> = {
  cpuUsage: 4.5,
  memoryUsage: 512.25,
  availableDiskSpace: 40960,
  activeFps: 59.94,
  averageFrameRenderTime: 6.4,
  renderSkippedFrames: 3,
  renderTotalFrames: 100,
  outputSkippedFrames: 1,
  outputTotalFrames: 60,
  webSocketSessionIncomingMessages: 12,
  webSocketSessionOutgoingMessages: 9,
};

beforeEach(async () => {
  vi.resetModules();
  vi.useRealTimers();
  obsClient.request.mockReset();
  obsClient.isConnected.mockReset();
  obsClient.isConnected.mockImplementation(() => true);
  stats = await import("@/services/obs/stats");
});

describe("parseObsStats — nur was OBS liefert", () => {
  it("mappt die GetStats-Felder vollständig", () => {
    expect(stats.parseObsStats(FULL_ANSWER)).toEqual({
      cpuUsagePercent: 4.5,
      memoryUsageMb: 512.25,
      availableDiskSpaceMb: 40960,
      activeFps: 59.94,
      averageFrameRenderTimeMs: 6.4,
      renderSkippedFrames: 3,
      renderTotalFrames: 100,
      outputSkippedFrames: 1,
      outputTotalFrames: 60,
      sessionIncomingMessages: 12,
      sessionOutgoingMessages: 9,
    });
  });

  it("lässt fehlende und nicht-numerische Felder null — eine 0 wäre eine Aussage", () => {
    const parsed = stats.parseObsStats({ activeFps: "60", memoryUsage: null, outputSkippedFrames: Number.NaN });
    expect(parsed.activeFps).toBeNull();
    expect(parsed.memoryUsageMb).toBeNull();
    expect(parsed.outputSkippedFrames).toBeNull();
    expect(parsed.cpuUsagePercent).toBeNull();
  });

  it("skippedRatio: ohne total > 0 gibt es keinen Anteil", () => {
    expect(stats.skippedRatio(0, 0)).toBeNull();
    expect(stats.skippedRatio(5, null)).toBeNull();
    expect(stats.skippedRatio(5, 100)?.ratio).toBeCloseTo(0.05);
    expect(stats.skippedRatio(150, 100)?.ratio).toBe(1);
  });
});

describe("obsStatsService.readOnce", () => {
  it("fragt GetStats — nicht den erdachten Namen GetStreamStats", async () => {
    obsClient.request.mockResolvedValue(FULL_ANSWER);
    const snap = await stats.obsStatsService.readOnce();
    expect(obsClient.request.mock.calls).toEqual([["GetStats"]]);
    expect(snap.state).toBe("available");
    expect(snap.stats?.activeFps).toBe(59.94);
  });

  it("OBS lehnt ab: state failed mit OBS-Meldung, kein alter Wert", async () => {
    obsClient.request.mockResolvedValueOnce(FULL_ANSWER);
    await stats.obsStatsService.readOnce();
    obsClient.request.mockRejectedValueOnce(
      new Error("OBS request failed (GetStats, code 204): Unknown request type"),
    );
    const snap = await stats.obsStatsService.readOnce();
    expect(snap.state).toBe("failed");
    expect(snap.stats).toBeNull();
    expect(snap.detail).toContain("Unknown request type");
  });

  it("Verbindung weg: Statistik verschwindet sauber statt alte Werte zu halten", async () => {
    obsClient.request.mockResolvedValue(FULL_ANSWER);
    await stats.obsStatsService.readOnce();
    expect(stats.getObsStatsSnapshot().stats).not.toBeNull();

    obsClient.isConnected.mockReturnValue(false);
    const snap = await stats.obsStatsService.readOnce();
    expect(snap.state).toBe("unknown");
    expect(snap.stats).toBeNull();
    expect(snap.detail).toMatch(/not connected/i);
    expect(obsClient.request).toHaveBeenCalledTimes(1); // kein Request ins Leere
  });

  it("überlappende Aufrufe senden genau EINEN Request", async () => {
    let release: (value: Record<string, unknown>) => void = () => undefined;
    obsClient.request.mockImplementationOnce(
      () => new Promise<Record<string, unknown>>((resolve) => { release = resolve; }),
    );
    const first = stats.obsStatsService.readOnce();
    const second = await stats.obsStatsService.readOnce();
    expect(second.state).toBe("reading");
    expect(obsClient.request).toHaveBeenCalledTimes(1);
    release(FULL_ANSWER);
    expect((await first).state).toBe("available");
  });
});

describe("obsStatsService.start/stop", () => {
  it("start ist idempotent: ein Intervall, nicht zwei pro Re-Start", async () => {
    vi.useFakeTimers();
    obsClient.request.mockResolvedValue(FULL_ANSWER);
    stats.obsStatsService.start();
    stats.obsStatsService.start();
    await vi.advanceTimersByTimeAsync(stats.OBS_STATS_POLL_INTERVAL_MS * 3);
    // 1 Sofortlese + 3 Ticks; ein zweites laufendes Intervall würde doppelt zählen.
    expect(obsClient.request).toHaveBeenCalledTimes(4);
    stats.obsStatsService.stop();
    await vi.advanceTimersByTimeAsync(stats.OBS_STATS_POLL_INTERVAL_MS * 3);
    expect(obsClient.request).toHaveBeenCalledTimes(4);
    // stop() verwirft die Lesewerte, statt alte Zahlen stehen zu lassen.
    expect(stats.getObsStatsSnapshot().state).toBe("unknown");
    expect(stats.getObsStatsSnapshot().stats).toBeNull();
  });
});
