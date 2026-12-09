/** Duell und Roulette gegen eine echte SQLite-Datenbank: Punktesumme und Ledger bleiben zusammen (Audit M4). */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TxStatement } from "@cactus/contracts";

const { getDb, runTransaction } = vi.hoisted(() => ({ getDb: vi.fn(), runTransaction: vi.fn() }));
vi.mock("../client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../client")>()), getDb, runTransaction }));

import { loyaltyRepo } from "./loyalty";

let sqlite: DatabaseSync;

/** Wie `db_transaction` (src-tauri/src/dbtx.rs): alles in einer Transaktion, falsche Zeilenzahl rollt zurück. */
async function transaction(statements: readonly TxStatement[]) {
  sqlite.exec("BEGIN");
  try {
    for (const [index, statement] of statements.entries()) {
      const changes = Number(sqlite.prepare(statement.sql).run(...((statement.binds ?? []) as SQLInputValue[])).changes);
      if (statement.expectRowsAffected !== undefined && changes !== statement.expectRowsAffected) {
        throw new Error(`statement #${index} affected ${changes} row(s), expected ${statement.expectRowsAffected} — rolled back`);
      }
    }
    sqlite.exec("COMMIT");
    return [];
  } catch (err) {
    sqlite.exec("ROLLBACK");
    throw err;
  }
}

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../../../../src-tauri/migrations/001_initial.sql", import.meta.url), "utf8"));
  getDb.mockResolvedValue({ select: async (sql: string, params: SQLInputValue[] = []) => sqlite.prepare(sql).all(...params) });
  runTransaction.mockReset().mockImplementation(transaction);
  const insert = sqlite.prepare("INSERT INTO loyalty_accounts (user_id, display_name, points, earned_total, redeemed_total, updated_at_ms) VALUES (?, ?, ?, ?, 0, 1)");
  insert.run("anna", "Anna", 100, 100);
  insert.run("ben", "Ben", 50, 50);
});
afterEach(() => sqlite.close());

const anna = { userId: "anna", displayName: "Anna" };
const ben = { userId: "ben", displayName: "Ben" };
const points = () => Object.fromEntries((sqlite.prepare("SELECT user_id, points FROM loyalty_accounts").all() as Array<{ user_id: string; points: number }>).map((row) => [row.user_id, row.points]));
const ledger = () => (sqlite.prepare("SELECT user_id, delta, reason FROM loyalty_ledger ORDER BY user_id").all() as Array<Record<string, unknown>>).map((row) => ({ ...row }));

describe("Duell abrechnen", () => {
  it("bucht beide Konten und beide Ledger-Zeilen in einer Transaktion", async () => {
    await expect(loyaltyRepo.settleDuel(anna, ben, 40)).resolves.toEqual({ ok: true });
    expect(runTransaction).toHaveBeenCalledTimes(1);
    expect(points()).toEqual({ anna: 140, ben: 10 });
    expect(ledger()).toEqual([{ user_id: "anna", delta: 40, reason: "duel-win" }, { user_id: "ben", delta: -40, reason: "duel-loss" }]);
    const totals = sqlite.prepare("SELECT user_id, earned_total, redeemed_total FROM loyalty_accounts ORDER BY user_id").all();
    expect(totals.map((row) => ({ ...row }))).toEqual([{ user_id: "anna", earned_total: 140, redeemed_total: 0 }, { user_id: "ben", earned_total: 50, redeemed_total: 40 }]);
  });

  it("bucht nichts, wenn eine Seite den Einsatz inzwischen ausgegeben hat – auch die Gewinnerseite", async () => {
    // Parallele Abbuchung zwischen Annahme und Abrechnung.
    await loyaltyRepo.adjust("ben", -30, "redeem:x");
    await expect(loyaltyRepo.settleDuel(anna, ben, 40)).resolves.toEqual({ ok: false, uncovered: ["ben"] });
    await expect(loyaltyRepo.settleDuel(ben, anna, 40)).resolves.toEqual({ ok: false, uncovered: ["ben"] });
    expect(points()).toEqual({ anna: 100, ben: 20 });
    expect(ledger()).toEqual([{ user_id: "ben", delta: -30, reason: "redeem:x" }]);
  });

  it("nimmt bei einem Fehler mitten in der Buchung alles zurück", async () => {
    sqlite.exec("CREATE TRIGGER lt_fail BEFORE INSERT ON loyalty_ledger WHEN NEW.reason = 'duel-win' BEGIN SELECT RAISE(ABORT, 'injected'); END");
    await expect(loyaltyRepo.settleDuel(anna, ben, 40)).rejects.toThrow(/injected/);
    expect(points()).toEqual({ anna: 100, ben: 50 });
    expect(ledger()).toEqual([]);
  });

  it("bucht kein Duell gegen sich selbst und keinen unsinnigen Einsatz", async () => {
    await expect(loyaltyRepo.settleDuel(anna, anna, 10)).rejects.toThrow(/itself/);
    for (const wager of [0, -5, 1.5, Number.NaN]) await expect(loyaltyRepo.settleDuel(anna, ben, wager)).rejects.toThrow(/whole positive/);
    expect(runTransaction).not.toHaveBeenCalled();
  });
});

describe("Gewinn nur mit gedecktem Einsatz", () => {
  it("schreibt nichts gut, wenn der Einsatz beim Buchen nicht mehr da ist", async () => {
    await loyaltyRepo.adjust("anna", -80, "redeem:x");
    await expect(loyaltyRepo.adjust("anna", 60, "roulette", "Anna", { atLeast: 60 })).rejects.toThrow(/insufficient points/);
    expect(points().anna).toBe(20);
    await expect(loyaltyRepo.adjust("anna", 20, "roulette", "Anna", { atLeast: 20 })).resolves.toMatchObject({ points: 40 });
  });

  it("hält die Deckung auch ein, wenn die Ausgabe erst nach dem Lesen passiert", async () => {
    runTransaction.mockImplementationOnce(async (statements: readonly TxStatement[]) => {
      sqlite.exec("UPDATE loyalty_accounts SET points = 5 WHERE user_id = 'anna'");
      return transaction(statements);
    });
    await expect(loyaltyRepo.adjust("anna", 60, "roulette", "Anna", { atLeast: 60 })).rejects.toThrow(/insufficient points/);
    expect(points().anna).toBe(5);
    expect(ledger()).toEqual([]);
  });
});
