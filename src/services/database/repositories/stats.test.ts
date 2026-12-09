import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/test/sqlite-db";

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../client")>();
  return { ...actual, getDb: async () => holder.db };
});

import { eventsRepo } from "./events";
import { statsRepo, VIEWER_SAMPLE_SPACING_MS } from "./stats";

const H = 3_600_000;

beforeEach(() => {
  holder.db = createTestDb();
});

async function stream(id: string, startedAtMs: number, endedAtMs: number | null) {
  await eventsRepo.startSession(id, startedAtMs);
  if (endedAtMs !== null) await eventsRepo.endSession(id, endedAtMs);
}

describe("statsRepo (echtes SQL)", () => {
  it("fasst einen Stream aus echten Ereignissen zusammen", async () => {
    await stream("s1", 1 * H, 3 * H);
    await eventsRepo.append({ kind: "follow", userId: "u1", displayName: "A", atMs: 1 * H + 1 }, "s1");
    await eventsRepo.append({ kind: "follow", userId: "u2", displayName: "B", atMs: 1 * H + 2 }, "s1");
    await eventsRepo.append({ kind: "sub", userId: "u3", displayName: "C", atMs: 1 * H + 3 }, "s1");
    await eventsRepo.append({ kind: "giftsub", userId: "u4", displayName: "D", count: 5, atMs: 1 * H + 4 }, "s1");
    await eventsRepo.append({ kind: "bits", userId: "u5", displayName: "E", amount: 300, atMs: 1 * H + 5 }, "s1");
    await eventsRepo.append({ kind: "bits", userId: "u6", displayName: "F", amount: 200, atMs: 1 * H + 6 }, "s1");
    await eventsRepo.append({ kind: "raid", userId: "u7", displayName: "G", viewers: 25, atMs: 1 * H + 7 }, "s1");
    await eventsRepo.append({ kind: "command-run", commandId: "c", commandName: "!so", atMs: 1 * H + 8 }, "s1");
    const [s] = await statsRepo.listStreams(null, 4 * H);
    expect(s).toMatchObject({ sessionId: "s1", durationMs: 2 * H, follows: 2, subs: 6, bits: 500, raids: 1, raidViewers: 25, commands: 1, viewers: null, running: false });
  });

  it("filtert nach Beginn und sortiert neueste zuerst; leer ist leer", async () => {
    expect(await statsRepo.listStreams(null)).toEqual([]);
    await stream("alt", 1 * H, 2 * H);
    await stream("neu", 50 * H, 51 * H);
    expect((await statsRepo.listStreams(null)).map((s) => s.sessionId)).toEqual(["neu", "alt"]);
    expect((await statsRepo.listStreams(10 * H)).map((s) => s.sessionId)).toEqual(["neu"]);
  });

  it("Stichproben: nur bei laufender Sitzung, höchstens eine je Minute", async () => {
    expect(await statsRepo.recordViewerSample(10, 1 * H)).toBe(false); // keine Sitzung
    await stream("s1", 1 * H, null);
    expect(await statsRepo.recordViewerSample(10, 1 * H + 1000)).toBe(true);
    expect(await statsRepo.recordViewerSample(12, 1 * H + 1000 + 15_000)).toBe(false); // zu früh
    expect(await statsRepo.recordViewerSample(40, 1 * H + 1000 + VIEWER_SAMPLE_SPACING_MS + 1)).toBe(true);
    const detail = await statsRepo.getStream("s1", 2 * H);
    expect(detail?.curve).toEqual([
      { atMs: 1 * H + 1000, viewers: 10 },
      { atMs: 1 * H + 1000 + VIEWER_SAMPLE_SPACING_MS + 1, viewers: 40 },
    ]);
    expect(detail?.summary.viewers).toEqual({ peak: 40, average: 25, samples: 2 });
    expect(detail?.summary.running).toBe(true);
  });

  it("gleichzeitige Aufrufe schreiben nur eine Stichprobe", async () => {
    await stream("s1", 1 * H, null);
    const results = await Promise.all(Array.from({ length: 10 }, () => statsRepo.recordViewerSample(7, 1 * H + 5000)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("lehnt ungültige Zuschauerzahlen ab", async () => {
    await stream("s1", 1 * H, null);
    await expect(statsRepo.recordViewerSample(-1)).rejects.toThrow();
    await expect(statsRepo.recordViewerSample(1.5)).rejects.toThrow();
  });

  it("getStream liefert null für eine unbekannte Sitzung und die Ereignisse für eine bekannte", async () => {
    expect(await statsRepo.getStream("gibt-es-nicht")).toBeNull();
    await stream("s1", 1 * H, 2 * H);
    await eventsRepo.append({ kind: "command-run", commandId: "c", commandName: "!so", atMs: 1 * H + 1 }, "s1");
    const detail = await statsRepo.getStream("s1", 3 * H);
    expect(detail?.events).toHaveLength(1);
    expect(detail?.curve).toEqual([]);
  });

  it("Top-Zuschauer nach verdienten Punkten, ohne Konten ohne Punkte", async () => {
    const db = holder.db as { execute: (sql: string, binds?: unknown[]) => Promise<unknown> };
    await db.execute("INSERT INTO loyalty_accounts (user_id, display_name, points, earned_total, redeemed_total, updated_at_ms) VALUES ('a','Anna',10,500,0,1),('b','Ben',5,900,0,1),('c','Cleo',0,0,0,1)");
    expect((await statsRepo.topEarners(10)).map((e) => e.displayName)).toEqual(["Ben", "Anna"]);
    expect(await statsRepo.topEarners(1)).toHaveLength(1);
  });

  it("Aufbewahrung löscht Stichproben beendeter, alter Sitzungen mit", async () => {
    await stream("alt", 1 * H, 2 * H);
    await stream("neu", 100 * H, null);
    const db = holder.db as { execute: (sql: string, binds?: unknown[]) => Promise<unknown>; select: <T>(sql: string) => Promise<T> };
    await db.execute("INSERT INTO viewer_samples (session_id, at_ms, viewers) VALUES ('alt', ?, 5), ('neu', ?, 6)", [1 * H + 5, 100 * H + 5]);
    const { pruneExpiredDatabaseRows } = await import("../retention");
    await pruneExpiredDatabaseRows(100 * H + 10, 1); // Frist 1 Tag
    const left = await db.select<Array<{ session_id: string }>>("SELECT session_id FROM viewer_samples");
    expect(left.map((r) => r.session_id)).toEqual(["neu"]);
  });
});
