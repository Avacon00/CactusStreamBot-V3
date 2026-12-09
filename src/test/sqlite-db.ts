/**
 * Echte SQLite-Datenbank (node:sqlite) mit den echten Migrationen — für Repository-Tests, die das SQL selbst
 * prüfen sollen (Upsert, Zähler), nicht nur die Aufrufe. Gibt ein Objekt mit der `execute`/`select`-Form des
 * Datenbank-Clients zurück.
 */

import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const MIGRATIONS = path.resolve(import.meta.dirname, "../../src-tauri/migrations");

export function createTestDb(): { execute: (sql: string, binds?: unknown[]) => Promise<{ rowsAffected: number; lastInsertId: number }>; select: <T>(sql: string, binds?: unknown[]) => Promise<T> } {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(path.join(MIGRATIONS, file), "utf8"));
  }
  return {
    async execute(sql, binds = []) {
      const result = db.prepare(sql).run(...(binds as Array<string | number | null>));
      return { rowsAffected: Number(result.changes), lastInsertId: Number(result.lastInsertRowid) };
    },
    async select<T>(sql: string, binds: unknown[] = []) {
      return db.prepare(sql).all(...(binds as Array<string | number | null>)) as unknown as T;
    },
  };
}
