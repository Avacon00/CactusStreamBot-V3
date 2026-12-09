/** Rangliste für {top} direkt aus SQL: nur Konten mit Punkten, höchstens so viele wie verlangt (Audit M5). */
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("../client", async (importOriginal) => ({ ...await importOriginal<typeof import("../client")>(), getDb }));

import { loyaltyRepo } from "./loyalty";

let sqlite: DatabaseSync;
const statements: string[] = [];

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../../../../src-tauri/migrations/001_initial.sql", import.meta.url), "utf8"));
  statements.length = 0;
  getDb.mockResolvedValue({
    select: async (sql: string, params: SQLInputValue[] = []) => {
      statements.push(sql);
      return sqlite.prepare(sql).all(...params);
    },
  });
  const insert = sqlite.prepare(
    "INSERT INTO loyalty_accounts (user_id, display_name, points, earned_total, redeemed_total, updated_at_ms) VALUES (?, ?, ?, ?, 0, 1)",
  );
  for (const [name, points] of [["Null", 0], ["Berta", 30], ["Anton", 30], ["Cleo", 90], ["Dora", 10], ["Emil", 5], ["Fritz", 1]] as const) {
    insert.run(name.toLowerCase(), name, points, points);
  }
});

afterEach(() => sqlite.close());

it("liefert die besten fünf mit Punkten, bei Gleichstand nach Namen, und begrenzt schon in der Abfrage", async () => {
  const top = await loyaltyRepo.listTop(5);
  expect(top.map((account) => account.displayName)).toEqual(["Cleo", "Anton", "Berta", "Dora", "Emil"]);
  expect(statements).toHaveLength(1);
  expect(statements[0]).toMatch(/points > 0[\s\S]*LIMIT/);
});
