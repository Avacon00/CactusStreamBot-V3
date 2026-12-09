/**
 * SQLite-Client (§4.6): Fachdaten laufen über `@tauri-apps/plugin-sql`
 * (`sqlite:cactus.db`), NICHT über eigene IPC-Commands. Migrationen führt
 * Rust beim Start aus; dieses Modul setzt das Schema aus
 * `src-tauri/migrations/001_initial.sql` voraus.
 *
 * Konventionen (Schema-Kommentare):
 * - Boolesche Werte als INTEGER 0/1 → `sqlBool`/`fromSqlBool`.
 * - IDs als TEXT (UUID v4) → `newId()`.
 * - Zeitstempel als Epoch-Millisekunden (INTEGER).
 * - Zusammengesetzte Werte als JSON-TEXT → `parseJsonColumn` (wirft bei
 *   defektem JSON — Lesefehler nie stillschweigend als leer behandeln, §06).
 *
 * Transaktionen: `runTransaction()` schickt die Statements an den nativen IPC
 * `db_transaction`, der sie auf EINER gepinnten Verbindung ausführt
 * (`src-tauri/src/dbtx.rs`). Der frühere BEGIN/COMMIT-Fallback über plugin-sql
 * war NICHT atomar (keine Connection-Affinität) und ist entfernt — der
 * openPoint aus der ersten Ausbaustufe ist damit erledigt (Befund 11.11.).
 */

import type { TxResult, TxStatement } from "@cactus/contracts";
import Database from "@tauri-apps/plugin-sql";
import { ipc } from "@/services/ipc";

const DB_URL = "sqlite:cactus.db";

/** Erlaubte Bind-Werte (boolesch/JSON werden VOR dem Binden konvertiert). */
export type SqlBind = string | number | null;

let dbPromise: Promise<Database> | null = null;

/**
 * Gleichzeitige, identische Lesezugriffe teilen sich EINEN IPC-Aufruf in die SQLite-Verbindung.
 * Beim Öffnen des Dashboards fragten ~15 Widgets und Hooks dieselben Tabellen unabhängig
 * voneinander ab (Einstellungen, Song-Warteschlange, Recap) — jeder Aufruf lief einzeln durch
 * die Verbindung. Es wird NICHTS zwischengespeichert: ein Eintrag lebt nur, solange seine
 * Abfrage läuft, und jeder Schreibvorgang (execute/Transaktion) leert alle Einträge vor und
 * nach sich, damit kein Lesezugriff Werte aus der Zeit vor einem Schreibvorgang bekommt.
 * Jeder Aufrufer erhält eine eigene Kopie der Zeilen.
 */
const inflightReads = new Map<string, Promise<unknown>>();

function coalesceReads(db: Database): Database {
  const select = db.select.bind(db) as <T>(query: string, bindValues?: unknown[]) => Promise<T>;
  const execute = db.execute.bind(db);
  db.select = (<T>(query: string, bindValues?: unknown[]): Promise<T> => {
    const key = `${query}\u0000${JSON.stringify(bindValues ?? [])}`;
    let shared = inflightReads.get(key) as Promise<T> | undefined;
    if (!shared) {
      const started: Promise<T> = select<T>(query, bindValues).finally(() => {
        if (inflightReads.get(key) === started) inflightReads.delete(key);
      });
      inflightReads.set(key, started);
      shared = started;
    }
    return shared.then((rows) => structuredClone(rows));
  }) as Database["select"];
  db.execute = (async (query: string, bindValues?: unknown[]) => {
    inflightReads.clear();
    try {
      return await execute(query, bindValues);
    } finally {
      inflightReads.clear();
    }
  }) as Database["execute"];
  return db;
}

/** Lädt (einmal) die Datenbank-Verbindung; fehlgeschlagene Loads werden nicht gecacht. */
export function getDb(): Promise<Database> {
  if (!dbPromise) {
    dbPromise = Database.load(DB_URL).then(coalesceReads).catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

/** Schließt die Verbindung (z. B. vor App-Beendigung/Tests). */
export async function closeDb(): Promise<void> {
  if (!dbPromise) return;
  const db = await dbPromise;
  dbPromise = null;
  await db.close();
}

/**
 * Führt Statements ATOMAR aus — eine Verbindung, alles oder nichts.
 *
 * Ersetzt den früheren BEGIN/COMMIT-Fallback (Befund 11.11.): plugin-sql 2.6.0
 * hat keine Transaktions-API, und als Einzel-Statements konnten BEGIN, die
 * inneren Writes und COMMIT auf VERSCHIEDENEN Pool-Connections landen —
 * Teilcommits, wirkungsloses ROLLBACK und eine Connection mit offener
 * Schreib-Transaction im Pool (WAL-Lock → SQLITE_BUSY). `db_transaction` läuft
 * nativ auf demselben Pool mit `pool.begin()` (src-tauri/src/dbtx.rs).
 *
 * Read-Modify-Write: VOR der Transaktion lesen und entscheiden, dann die
 * Statements als Liste übergeben. Guards, die von der DB-Realität abhängen,
 * gehen über `expectRowsAffected` (Abweichung → Rollback + Fehler) statt über
 * Verzweigung — auf Zwischenergebnisse kann der Aufrufer nicht reagieren, die
 * Liste wird als Ganzes ausgeführt.
 */
export async function runTransaction(statements: readonly TxStatement[]): Promise<TxResult[]> {
  if (statements.length === 0) {
    throw new Error("transaction needs at least one statement");
  }
  // Die DB muss im Frontend geladen sein: der Rust-Command bedient sich am
  // plugin-sql-Pool und antwortet sonst ehrlich mit not-found.
  await getDb();
  inflightReads.clear();
  try {
    return await ipc<TxResult[]>("db_transaction", { statements });
  } finally {
    inflightReads.clear();
  }
}

// --------------------------------------------------------------- Mapping-Helfer

export function sqlBool(value: boolean): number {
  return value ? 1 : 0;
}

/** SQLite-INTEGER/BOOLEAN → boolean (alles außer 1/true ist false). */
export function fromSqlBool(value: unknown): boolean {
  return value === 1 || value === true;
}

/** NULL-sichere Zahl (z. B. cooldown_seconds) → number | undefined. */
export function fromSqlOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** NULL-sichere Zahl → number | null (z. B. timer_last_run_at). */
export function fromSqlNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * JSON-TEXT-Spalte → Wert. NULL/leer → undefined; defektes JSON → Wurf
 * (ehrlicher Lesefehler statt stiller Default, §06).
 */
export function parseJsonColumn<T>(raw: unknown, columnName: string): T | undefined {
  if (raw == null) return undefined;
  if (typeof raw !== "string") {
    throw new Error(`column "${columnName}": expected JSON text or NULL`);
  }
  if (raw.trim() === "") return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new Error(
      `column "${columnName}": invalid JSON (${err instanceof Error ? err.message : String(err)})`,
    );
  }
}

/** Neue UUID v4 (TEXT-Primärschlüssel im Schema). */
export function newId(): string {
  return crypto.randomUUID();
}
