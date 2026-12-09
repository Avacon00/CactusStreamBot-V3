/**
 * countersRepo: benannte Zähler für Aktionen (`{counter:name}`).
 * Änderungen laufen als EINE SQL-Anweisung (kein Lesen-dann-Schreiben), damit zwei gleichzeitige Läufe
 * keinen Wert verlieren. Ein nie benutzter Zähler hat den Wert 0.
 */

import { COUNTER_NAME_PATTERN, type CounterOp } from "@cactus/contracts";
import { getDb } from "../client";

export interface Counter {
  name: string;
  value: number;
  updatedAtMs: number;
}

interface CounterRow {
  name: string;
  value: number;
  updated_at_ms: number;
}

function validName(name: string): string {
  const clean = name.trim().toLowerCase();
  if (!COUNTER_NAME_PATTERN.test(clean)) throw new Error(`invalid counter name "${name}"`);
  return clean;
}

/** Sichere Ganzzahl; alles andere bricht ab statt einen kaputten Wert zu speichern. */
function wholeNumber(value: number): number {
  if (!Number.isSafeInteger(value)) throw new Error("counter value must be a whole number");
  return value;
}

export const countersRepo = {
  async list(): Promise<Counter[]> {
    const db = await getDb();
    const rows = await db.select<CounterRow[]>("SELECT * FROM counters ORDER BY name");
    return rows.map((r) => ({ name: r.name, value: r.value, updatedAtMs: r.updated_at_ms }));
  },

  /** Werte der genannten Zähler; unbenutzte fehlen im Ergebnis (gelten als 0). */
  async getMany(names: readonly string[]): Promise<Record<string, number>> {
    if (names.length === 0) return {};
    const clean = names.map(validName);
    const db = await getDb();
    const rows = await db.select<CounterRow[]>(
      `SELECT * FROM counters WHERE name IN (${clean.map(() => "?").join(", ")})`,
      clean,
    );
    return Object.fromEntries(rows.map((r) => [r.name, r.value]));
  },

  /** Zähler ändern und den neuen Wert zurückgeben. */
  async apply(name: string, op: CounterOp, value: number, nowMs: number = Date.now()): Promise<number> {
    const key = validName(name);
    const db = await getDb();
    if (op === "reset" || op === "set") {
      const next = op === "reset" ? 0 : wholeNumber(value);
      await db.execute(
        "INSERT INTO counters (name, value, updated_at_ms) VALUES (?, ?, ?) " +
          "ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms",
        [key, next, nowMs],
      );
      return next;
    }
    const delta = op === "add" ? wholeNumber(value) : -wholeNumber(value);
    await db.execute(
      "INSERT INTO counters (name, value, updated_at_ms) VALUES (?, ?, ?) " +
        "ON CONFLICT(name) DO UPDATE SET value = value + excluded.value, updated_at_ms = excluded.updated_at_ms",
      [key, delta, nowMs],
    );
    const rows = await db.select<CounterRow[]>("SELECT * FROM counters WHERE name = ?", [key]);
    return rows[0]?.value ?? delta;
  },

  async remove(name: string): Promise<boolean> {
    const db = await getDb();
    const result = await db.execute("DELETE FROM counters WHERE name = ?", [validName(name)]);
    return (result.rowsAffected ?? 0) > 0;
  },
};
