import { beforeEach, describe, expect, it, vi } from "vitest";

const { executeMock, selectMock, getDbMock } = vi.hoisted(() => {
  const executeMock = vi.fn();
  const selectMock = vi.fn();
  const getDbMock = vi.fn(async () => ({ execute: executeMock, select: selectMock }));
  return { executeMock, selectMock, getDbMock };
});

vi.mock("./client", () => ({
  getDb: getDbMock,
  closeDb: vi.fn(),
  runTransaction: vi.fn(),
  newId: vi.fn(),
  DB_URL: "sqlite:cactus.db",
}));

import { createTestDb } from "@/test/sqlite-db";
import { pruneExpiredDatabaseRows, readHistoryRetentionDays, RETENTION_MS } from "./retention";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("pruneExpiredDatabaseRows", () => {
  it("löscht abgelaufene Zeilen mit korrekten Zeitfenstern und summiert Betroffene", async () => {
    executeMock
      .mockResolvedValueOnce({ rowsAffected: 12 })
      .mockResolvedValueOnce({ rowsAffected: 4 })
      .mockResolvedValueOnce({ rowsAffected: 3 })
      .mockResolvedValueOnce({ rowsAffected: 7 })
      .mockResolvedValueOnce({ rowsAffected: 19 }) // events
      .mockResolvedValueOnce({ rowsAffected: 8 }) // viewer_samples
      .mockResolvedValueOnce({ rowsAffected: 21 })
      .mockResolvedValueOnce({ rowsAffected: 5 }) // poll_votes
      .mockResolvedValueOnce({ rowsAffected: 2 }) // poll_options
      .mockResolvedValueOnce({ rowsAffected: 1 }) // polls
      .mockResolvedValueOnce({ rowsAffected: 6 }) // prediction_outcomes
      .mockResolvedValueOnce({ rowsAffected: 2 }); // predictions

    const nowMs = 2_000_000_000_000;
    const report = await pruneExpiredDatabaseRows(nowMs);

    expect(report).toEqual({
      eventsubSeen: 12,
      ttsHistory: 4,
      songrequests: 3,
      modLog: 7,
      sessionEvents: 27,
      loyaltyLedger: 21,
      polls: 8,
      predictions: 8,
    });

    expect(executeMock).toHaveBeenCalledTimes(12);
    expect(executeMock).toHaveBeenNthCalledWith(1, expect.stringContaining("eventsub_seen"), [
      nowMs - RETENTION_MS.eventsubSeen,
    ]);
    expect(executeMock).toHaveBeenNthCalledWith(2, expect.stringContaining("tts_history"), [
      nowMs - RETENTION_MS.ttsHistory,
    ]);
    // Abgebrochene Aufträge sind ein Endzustand und werden mitgelöscht (Audit 02).
    expect(executeMock.mock.calls[1]?.[0]).toContain("'aborted'");
    expect(executeMock).toHaveBeenNthCalledWith(3, expect.stringContaining("songrequests"), [
      nowMs - RETENTION_MS.songrequests,
    ]);
    expect(executeMock.mock.calls[2]?.[0]).toContain("'rejected'");
    expect(executeMock).toHaveBeenNthCalledWith(4, expect.stringContaining("mod_log"), [
      nowMs - RETENTION_MS.modLog,
    ]);
    expect(executeMock).toHaveBeenNthCalledWith(5, expect.stringContaining("DELETE FROM events"), [
      nowMs - RETENTION_MS.sessionEvents,
    ]);
    expect(executeMock).toHaveBeenNthCalledWith(6, expect.stringContaining("DELETE FROM viewer_samples"), [
      nowMs - RETENTION_MS.sessionEvents,
    ]);
    expect(executeMock).toHaveBeenNthCalledWith(7, expect.stringContaining("loyalty_ledger"), [
      nowMs - RETENTION_MS.loyaltyLedger,
    ]);
    // Kinder vor Eltern: Stimmen und Optionen werden vor der Umfrage gelöscht, nur beendete Umfragen.
    expect(executeMock.mock.calls[7]?.[0]).toContain("poll_votes");
    expect(executeMock.mock.calls[9]?.[0]).toMatch(/DELETE FROM polls WHERE status IN \('closed', 'cancelled'\)/);
    expect(executeMock.mock.calls[10]?.[0]).toContain("prediction_outcomes");
    expect(executeMock.mock.calls[11]?.[0]).toMatch(/DELETE FROM predictions WHERE status IN \('resolved', 'cancelled'\)/);
  });
});

describe("selectable history retention", () => {
  const DAY = 24 * 60 * 60 * 1000;

  it("applies the chosen days to history tables only and leaves eventsub_seen technical", async () => {
    executeMock.mockResolvedValue({ rowsAffected: 0 });
    const nowMs = 2_000_000_000_000;
    await pruneExpiredDatabaseRows(nowMs, 180);
    const cutoffs = executeMock.mock.calls.map((call) => call[1][0]);
    expect(cutoffs).toEqual([
      nowMs - RETENTION_MS.eventsubSeen,
      ...Array.from({ length: 11 }, () => nowMs - 180 * DAY),
    ]);
  });

  it("keeps the previous fixed periods when nothing is chosen", async () => {
    executeMock.mockResolvedValue({ rowsAffected: 0 });
    const nowMs = 2_000_000_000_000;
    await pruneExpiredDatabaseRows(nowMs, null);
    expect(executeMock.mock.calls.map((call) => call[1][0])).toEqual([
      nowMs - RETENTION_MS.eventsubSeen,
      nowMs - RETENTION_MS.ttsHistory,
      nowMs - RETENTION_MS.songrequests,
      nowMs - RETENTION_MS.modLog,
      nowMs - RETENTION_MS.sessionEvents,
      nowMs - RETENTION_MS.sessionEvents, // viewer_samples
      nowMs - RETENTION_MS.loyaltyLedger,
      ...Array.from({ length: 3 }, () => nowMs - RETENTION_MS.polls),
      ...Array.from({ length: 2 }, () => nowMs - RETENTION_MS.predictions),
    ]);
  });

  it("reads only 30, 90 or 180 and falls back to fixed periods for anything else, including read errors", async () => {
    selectMock.mockResolvedValueOnce([{ value: "90" }]);
    expect(await readHistoryRetentionDays()).toBe(90);
    selectMock.mockResolvedValueOnce([{ value: "7" }]);
    expect(await readHistoryRetentionDays()).toBeNull();
    selectMock.mockResolvedValueOnce([]);
    expect(await readHistoryRetentionDays()).toBeNull();
    selectMock.mockRejectedValueOnce(new Error("db locked"));
    expect(await readHistoryRetentionDays()).toBeNull();
  });
});

describe("retention against a real database", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const nowMs = 2_000_000_000_000;
  const old = nowMs - 40 * DAY;
  const recent = nowMs - 2 * DAY;

  const ttsRow = (db: ReturnType<typeof createTestDb>, id: string, state: string, queuedAt: number) =>
    db.execute(
      "INSERT INTO tts_history (job_id, text, state, source, route, provider_id, queued_at_ms) VALUES (?, 'Hallo', ?, 'command', 'local-preview', 'system', ?)",
      [id, state, queuedAt],
    );
  const songRow = (db: ReturnType<typeof createTestDb>, id: string, state: string, queuedAt: number) =>
    db.execute(
      "INSERT INTO songrequests (id, video_id, requested_by, state, queued_at_ms) VALUES (?, 'abc', '{\"userId\":\"u\",\"displayName\":\"U\"}', ?, ?)",
      [id, state, queuedAt],
    );

  it("deletes old finished tts jobs including aborted ones and keeps running and recent ones", async () => {
    const db = createTestDb();
    for (const state of ["done", "aborted", "failed", "queued"]) await ttsRow(db, `old-${state}`, state, old);
    await ttsRow(db, "recent-aborted", "aborted", recent);
    getDbMock.mockResolvedValueOnce(db as never);

    const report = await pruneExpiredDatabaseRows(nowMs);

    const left = await db.select<Array<{ job_id: string }>>("SELECT job_id FROM tts_history ORDER BY job_id");
    expect(left.map((row) => row.job_id)).toEqual(["old-queued", "recent-aborted"]);
    expect(report.ttsHistory).toBe(3);
  });

  it("deletes old song requests in every final state and keeps open ones", async () => {
    const db = createTestDb();
    for (const state of ["played", "skipped", "failed", "removed", "rejected"]) await songRow(db, `old-${state}`, state, old);
    for (const state of ["queued", "awaiting_approval", "playing"]) await songRow(db, `old-${state}`, state, old);
    await songRow(db, "recent-failed", "failed", recent);
    getDbMock.mockResolvedValueOnce(db as never);

    const report = await pruneExpiredDatabaseRows(nowMs);

    const left = await db.select<Array<{ id: string }>>("SELECT id FROM songrequests ORDER BY id");
    expect(left.map((row) => row.id)).toEqual(["old-awaiting_approval", "old-playing", "old-queued", "recent-failed"]);
    expect(report.songrequests).toBe(5);
  });
});

