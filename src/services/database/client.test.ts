import { beforeEach, describe, expect, it, vi } from "vitest";

const { select, execute, load } = vi.hoisted(() => {
  const select = vi.fn();
  const execute = vi.fn();
  return { select, execute, load: vi.fn(async () => ({ select, execute, close: vi.fn() })) };
});
vi.mock("@tauri-apps/plugin-sql", () => ({ default: { load } }));
const ipc = vi.hoisted(() => vi.fn());
vi.mock("@/services/ipc", () => ({ ipc }));

import { closeDb, getDb, runTransaction } from "./client";

const SQL = "SELECT key, value FROM settings";

describe("database client read sharing", () => {
  beforeEach(async () => {
    await closeDb();
    select.mockReset().mockResolvedValue([{ key: "a", value: "1" }]);
    execute.mockReset().mockResolvedValue({ rowsAffected: 1 });
    ipc.mockReset().mockResolvedValue([]);
  });

  it("sends identical simultaneous reads once and gives every caller its own rows", async () => {
    const db = await getDb();
    const [one, two, three] = await Promise.all([db.select<unknown[]>(SQL), db.select<unknown[]>(SQL), db.select<unknown[]>(SQL)]);
    expect(select).toHaveBeenCalledTimes(1);
    (one as Array<{ value: string }>)[0]!.value = "changed";
    expect(two).toEqual([{ key: "a", value: "1" }]);
    expect(three).not.toBe(two);
  });

  it("keeps different queries and different binds apart", async () => {
    const db = await getDb();
    await Promise.all([db.select("SELECT 1 WHERE ? = 1", [1]), db.select("SELECT 1 WHERE ? = 1", [2]), db.select("SELECT 2")]);
    expect(select).toHaveBeenCalledTimes(3);
  });

  it("does not cache: a read after the previous one finished queries again", async () => {
    const db = await getDb();
    await db.select(SQL);
    await db.select(SQL);
    expect(select).toHaveBeenCalledTimes(2);
  });

  it("never lets a read after a write join a read from before it", async () => {
    const db = await getDb();
    let finishOld: (rows: unknown[]) => void = () => undefined;
    select.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }));
    const before = db.select<Array<{ value: string }>>(SQL);
    await db.execute("UPDATE settings SET value = '2'");
    select.mockResolvedValueOnce([{ key: "a", value: "2" }]);
    expect(await db.select(SQL)).toEqual([{ key: "a", value: "2" }]);
    finishOld([{ key: "a", value: "1" }]);
    expect(await before).toEqual([{ key: "a", value: "1" }]);
    expect(select).toHaveBeenCalledTimes(2);
  });

  it("treats a native transaction as a write too", async () => {
    const db = await getDb();
    let finishOld: (rows: unknown[]) => void = () => undefined;
    select.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }));
    const before = db.select(SQL);
    await runTransaction([{ sql: "UPDATE settings SET value = '2'", binds: [] } as never]);
    select.mockResolvedValueOnce([{ key: "a", value: "2" }]);
    expect(await db.select(SQL)).toEqual([{ key: "a", value: "2" }]);
    finishOld([]);
    await before;
    expect(select).toHaveBeenCalledTimes(2);
  });

  it("passes read errors to every waiting caller and recovers afterwards", async () => {
    const db = await getDb();
    select.mockRejectedValueOnce(new Error("db locked"));
    const results = await Promise.allSettled([db.select(SQL), db.select(SQL)]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(select).toHaveBeenCalledTimes(1);
    expect(await db.select(SQL)).toEqual([{ key: "a", value: "1" }]);
  });
});
