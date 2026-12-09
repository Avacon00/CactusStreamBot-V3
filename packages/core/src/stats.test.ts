import { describe, expect, it } from "vitest";
import type { SessionRecapEvent } from "@cactus/contracts";
import { buildStreamSummaries, countStreamEvents, downsampleCurve, sumRange, summarizeViewers } from "./stats";

const H = 3_600_000;
const row = (sessionId: string, kind: string, count: number, extra: Partial<{ amountSum: number; countSum: number; viewersSum: number }> = {}) => ({
  sessionId, kind, count, amountSum: 0, countSum: 0, viewersSum: 0, ...extra,
});

describe("buildStreamSummaries", () => {
  const sessions = [
    { sessionId: "a", startedAtMs: 1 * H, endedAtMs: 3 * H },
    { sessionId: "b", startedAtMs: 10 * H, endedAtMs: null },
  ];
  const events = [
    row("a", "follow", 4),
    row("a", "sub", 2),
    row("a", "resub", 1),
    row("a", "giftsub", 2, { countSum: 7 }),
    row("a", "bits", 3, { amountSum: 450 }),
    row("a", "raid", 1, { viewersSum: 31 }),
    row("a", "command-run", 12),
  ];

  it("zählt Follower, Abos (inkl. Geschenke), Bits und Raids je Stream, neueste zuerst", () => {
    const [newest, older] = buildStreamSummaries(sessions, events, [], 11 * H);
    expect(newest?.sessionId).toBe("b");
    expect(older).toMatchObject({ follows: 4, subs: 10, bits: 450, raids: 1, raidViewers: 31, commands: 12, durationMs: 2 * H, running: false });
  });

  it("ein laufender Stream rechnet bis jetzt und ist als laufend markiert", () => {
    const [running] = buildStreamSummaries(sessions, events, [], 11.5 * H);
    expect(running).toMatchObject({ running: true, durationMs: 1.5 * H, follows: 0, subs: 0 });
  });

  it("ohne Stichproben ist viewers null, nicht 0", () => {
    const [, a] = buildStreamSummaries(sessions, events, [], 11 * H);
    expect(a?.viewers).toBeNull();
    const withViewers = buildStreamSummaries(sessions, events, [{ sessionId: "a", peak: 80, average: 41.5, samples: 120 }], 11 * H);
    expect(withViewers[1]?.viewers).toEqual({ peak: 80, average: 41.5, samples: 120 });
  });

  it("Ende vor Start ergibt Dauer 0 statt negativ; kaputte Zahlen zählen als 0", () => {
    const [s] = buildStreamSummaries([{ sessionId: "x", startedAtMs: 5 * H, endedAtMs: 4 * H }], [row("x", "bits", 1, { amountSum: Number.NaN })], [], 6 * H);
    expect(s).toMatchObject({ durationMs: 0, bits: 0 });
  });
});

describe("sumRange", () => {
  const streams = buildStreamSummaries(
    [
      { sessionId: "old", startedAtMs: 1 * H, endedAtMs: 2 * H },
      { sessionId: "new", startedAtMs: 100 * H, endedAtMs: 103 * H },
    ],
    [row("old", "follow", 5), row("new", "follow", 2), row("new", "bits", 1, { amountSum: 100 })],
    [{ sessionId: "new", peak: 55, average: 30, samples: 10 }],
    200 * H,
  );

  it("summiert nur Streams ab dem Stichtag", () => {
    expect(sumRange(streams, 50 * H)).toEqual({ streams: 1, liveMs: 3 * H, follows: 2, subs: 0, bits: 100, raids: 0, peakViewers: 55 });
  });

  it("null = alles Gespeicherte; Spitze null, wenn nie gemessen", () => {
    expect(sumRange(streams, null)).toMatchObject({ streams: 2, follows: 7 });
    expect(sumRange(streams.filter((s) => s.sessionId === "old"), null).peakViewers).toBeNull();
    expect(sumRange([], null)).toEqual({ streams: 0, liveMs: 0, follows: 0, subs: 0, bits: 0, raids: 0, peakViewers: null });
  });
});

describe("Zuschauer-Kurve", () => {
  it("Spitze und Durchschnitt; leer ist null", () => {
    expect(summarizeViewers([])).toBeNull();
    expect(summarizeViewers([{ atMs: 1, viewers: 10 }, { atMs: 2, viewers: 30 }])).toEqual({ peak: 30, average: 20, samples: 2 });
  });

  it("verdichtet auf höchstens maxPoints und behält die Spitze", () => {
    const points = Array.from({ length: 1000 }, (_, i) => ({ atMs: i * 60_000, viewers: i === 437 ? 999 : 10 }));
    const out = downsampleCurve(points, 100);
    expect(out.length).toBeLessThanOrEqual(100);
    expect(Math.max(...out.map((p) => p.viewers))).toBe(999);
    expect(out.every((p, i) => i === 0 || p.atMs >= out[i - 1]!.atMs)).toBe(true);
  });

  it("wenige Punkte bleiben unverändert", () => {
    const points = [{ atMs: 1, viewers: 1 }, { atMs: 2, viewers: 2 }];
    expect(downsampleCurve(points, 100)).toEqual(points);
  });
});

describe("countStreamEvents", () => {
  const events: SessionRecapEvent[] = [
    { kind: "command-run", commandId: "1", commandName: "!so", atMs: 1 },
    { kind: "command-run", commandId: "2", commandName: "!lurk", atMs: 2 },
    { kind: "command-run", commandId: "1", commandName: "!so", atMs: 3 },
    { kind: "reward-redemption", rewardId: "r", rewardTitle: "Airhorn", userId: "u", atMs: 4 },
    { kind: "song-played", videoId: "v", title: "T", atMs: 5 },
  ];

  it("zählt je Art und nennt die häufigsten Befehle und Belohnungen", () => {
    const c = countStreamEvents(events);
    expect(c.byKind).toEqual({ "command-run": 3, "reward-redemption": 1, "song-played": 1 });
    expect(c.topCommands).toEqual([{ name: "!so", count: 2 }, { name: "!lurk", count: 1 }]);
    expect(c.topRewards).toEqual([{ name: "Airhorn", count: 1 }]);
    expect(c.songs).toBe(1);
  });
});
