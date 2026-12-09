/**
 * settingsRepo (§10): Schlüssel/Wert-Paare aus der `settings`-Tabelle.
 * - Werte sind JSON-kodiert (SettingsValue: string/number/boolean/null/Objekt/Array).
 * - Schreiben NUR für registrierte Schlüssel (`isRegisteredSettingsKey`) —
 *   unregistrierte Keys sind ein Programmierfehler und werden geworfen (§10).
 * - `setMany` ist EIN Multi-Row-Upsert → atomar ohne Transaktions-API (§06:
 *   Erfolg erst nach Persistenz; Teilwrites sind ausgeschlossen).
 * - Lesefehler (defektes JSON) werden geworfen, NIE als leerer Bestand
 *   interpretiert — der Settings-Store behält bei Fehlern die alten Daten.
 */

import { isRegisteredSettingsKey, type SettingsValue } from "@cactus/contracts";
import { getDb, type SqlBind } from "../client";

interface SettingsRow {
  key: string;
  value: string;
  updated_at_ms: number;
}

function parseValue(key: string, raw: string): SettingsValue {
  try {
    return JSON.parse(raw) as SettingsValue;
  } catch (err) {
    throw new Error(
      `settings key "${key}" holds invalid JSON (${err instanceof Error ? err.message : String(err)})`,
    );
  }
}

export const settingsRepo = {
  /** Alle gespeicherten Paare, Werte JSON-dekodiert. */
  async getAll(): Promise<Record<string, SettingsValue>> {
    const db = await getDb();
    const rows = await db.select<SettingsRow[]>("SELECT key, value FROM settings");
    const out: Record<string, SettingsValue> = {};
    for (const row of rows) {
      out[row.key] = parseValue(row.key, row.value);
    }
    return out;
  },

  /**
   * Schreibt ein einzelnes Paar (hochwertig: nur registrierte Keys).
   */
  async set(key: string, value: SettingsValue): Promise<void> {
    await settingsRepo.setMany([[key, value]]);
  },

  /** Atomarer Multi-Row-Upsert; wirft bei unregistrierten Schlüsseln. */
  async setMany(entries: ReadonlyArray<readonly [string, SettingsValue]>): Promise<void> {
    if (entries.length === 0) return;
    for (const [key] of entries) {
      if (!isRegisteredSettingsKey(key)) {
        throw new Error(`unregistered settings key: ${key}`);
      }
    }
    const db = await getDb();
    const now = Date.now();
    const placeholders = entries.map(() => "(?, ?, ?)").join(", ");
    const binds: SqlBind[] = [];
    for (const [key, value] of entries) {
      binds.push(key, JSON.stringify(value ?? null), now);
    }
    await db.execute(
      `INSERT INTO settings (key, value, updated_at_ms) VALUES ${placeholders}
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
      binds,
    );
  },
};
