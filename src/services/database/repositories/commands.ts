/**
 * commandsRepo (§12): Befehle inkl. Timer-Felder + Aliase.
 * - `count` zählt NUR commitierte Versendungen; Retries dürfen nie doppelt
 *   erhöhen — das Repo schreibt `count` nur explizit (Timer-/Chat-Commit via
 *   `commitTimer` und `incrementCount`), nie als Seiteneffekt von `update`.
 * - `timer_last_run_at` ist der Epoch-ms des letzten COMMITTIERTEN Laufs.
 * - Aliase erben die Policy des Hauptbefehls; `alias` wird OHNE führendes "!"
 *   gespeichert (defensiv bereinigt).
 * - Import: Namens-Kollisionen werden übersprungen (nie still überschreiben),
 *   Aliase mit globaler Kollision ebenfalls; `origin` wird zu "imported"
 *   (Ausnahme "builtin" bleibt, damit Integrierte erkennbar bleiben).
 */

import type { CommandAlias, CommandImportExport, CommandWithTimer, TxStatement, UserLevel } from "@cactus/contracts";
import { MAX_COMMAND_COOLDOWN_SECONDS, ROLE_HIERARCHY } from "@cactus/contracts";
import { currentRuntimeLang, runtimeStringsFor, type RuntimeLang } from "@/hooks/runtime-strings";
import {
  fromSqlBool,
  fromSqlNullableNumber,
  fromSqlOptionalNumber,
  getDb,
  newId,
  runTransaction,
  sqlBool,
  type SqlBind,
} from "../client";
import { settingsRepo } from "./settings";

interface CommandRow {
  id: string;
  name: string;
  response: string;
  count: number;
  enabled: number;
  user_level: string;
  cooldown_seconds: number | null;
  origin: string;
  created_at_ms: number | null;
  updated_at_ms: number | null;
  timer_enabled: number;
  timer_interval_minutes: number;
  timer_initial_delay_minutes: number;
  timer_min_chat_messages: number;
  timer_only_when_live: number;
  timer_random_delay_minutes: number;
  timer_last_run_at: number | null;
}

interface AliasRow {
  id: string;
  alias: string;
  command_id: string;
}

function isUserLevel(value: unknown): value is UserLevel {
  return typeof value === "string" && value in ROLE_HIERARCHY;
}

function toCommand(row: CommandRow): CommandWithTimer {
  return {
    id: row.id,
    name: row.name,
    response: row.response,
    count: typeof row.count === "number" ? row.count : 0,
    enabled: fromSqlBool(row.enabled),
    userLevel: isUserLevel(row.user_level) ? row.user_level : "everyone",
    cooldownSeconds: fromSqlOptionalNumber(row.cooldown_seconds),
    origin: row.origin === "builtin" || row.origin === "imported" ? row.origin : "custom",
    createdAtMs: fromSqlOptionalNumber(row.created_at_ms),
    updatedAtMs: fromSqlOptionalNumber(row.updated_at_ms),
    timerEnabled: fromSqlBool(row.timer_enabled),
    timerIntervalMinutes: row.timer_interval_minutes ?? 30,
    timerInitialDelayMinutes: row.timer_initial_delay_minutes ?? 0,
    timerMinChatMessages: row.timer_min_chat_messages ?? 0,
    timerOnlyWhenLive: fromSqlBool(row.timer_only_when_live),
    timerRandomDelayMinutes: row.timer_random_delay_minutes ?? 0,
    timerLastRunAt: fromSqlNullableNumber(row.timer_last_run_at),
  };
}

const INSERT_SQL = `INSERT INTO commands (
  id, name, response, count, enabled, user_level, cooldown_seconds, origin,
  created_at_ms, updated_at_ms,
  timer_enabled, timer_interval_minutes, timer_initial_delay_minutes,
  timer_min_chat_messages, timer_only_when_live, timer_random_delay_minutes,
  timer_last_run_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

function insertBinds(c: CommandWithTimer): SqlBind[] {
  return [
    c.id,
    c.name,
    c.response,
    c.count,
    sqlBool(c.enabled),
    c.userLevel,
    c.cooldownSeconds ?? null,
    c.origin,
    c.createdAtMs ?? null,
    c.updatedAtMs ?? null,
    sqlBool(c.timerEnabled),
    c.timerIntervalMinutes,
    c.timerInitialDelayMinutes,
    c.timerMinChatMessages,
    sqlBool(c.timerOnlyWhenLive),
    c.timerRandomDelayMinutes,
    c.timerLastRunAt,
  ];
}

/** Alias-Namen bereinigen: trimmen, führende "!" entfernen, Duplikate raus. */
function normalizeAliasNames(names: readonly string[]): string[] {
  const cleaned = names
    .map((n) => (typeof n === "string" ? n.trim().replace(/^!+/, "") : ""))
    .filter((n) => n.length > 0);
  return Array.from(new Set(cleaned));
}

/** Klemme Cooldown-Werte auf 0..MAX_COMMAND_COOLDOWN_SECONDS (V2-Parität §12). */
export function clampCooldown(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.min(MAX_COMMAND_COOLDOWN_SECONDS, Math.max(0, Math.trunc(value)));
}

/** Built-in-Befehle (§12 / STANDBERICHT §5.1), idempotent beim Erststart geseedet. */
interface BuiltinCommandSeed {
  /** Charge, in der der Befehl eingeführt wurde; bestehende Installationen bekommen nur neuere Chargen. */
  batch: number;
  name: string;
  aliases: readonly string[];
  cooldownSeconds: number;
  response: (lang: RuntimeLang) => string;
}

const BUILTIN_SEED_VERSION = 2;

const BUILTIN_SEEDS: readonly BuiltinCommandSeed[] = [
  {
    batch: 1,
    name: "points",
    aliases: ["punkte"],
    cooldownSeconds: 5,
    response: (lang) => runtimeStringsFor(lang).builtinPointsResponse(),
  },
  {
    batch: 1,
    name: "top",
    aliases: [],
    cooldownSeconds: 10,
    response: (lang) => runtimeStringsFor(lang).builtinTopResult("{top}"),
  },
  {
    batch: 1,
    name: "game",
    aliases: ["spiel"],
    cooldownSeconds: 5,
    response: (lang) => runtimeStringsFor(lang).builtinGameResponse(),
  },
  {
    batch: 1,
    name: "coinflip",
    aliases: ["cf"],
    cooldownSeconds: 5,
    response: (lang) => runtimeStringsFor(lang).builtinCoinflipResponse("{coinflip}"),
  },
  {
    batch: 2,
    name: "uptime",
    aliases: [],
    cooldownSeconds: 10,
    response: (lang) => runtimeStringsFor(lang).builtinUptimeResponse(),
  },
  {
    batch: 2,
    name: "followage",
    aliases: ["followzeit"],
    cooldownSeconds: 10,
    response: (lang) => runtimeStringsFor(lang).builtinFollowageResponse(),
  },
  {
    batch: 2,
    name: "lurk",
    aliases: [],
    cooldownSeconds: 30,
    response: (lang) => runtimeStringsFor(lang).builtinLurkResponse(),
  },
];

export const commandsRepo = {
  async list(): Promise<CommandWithTimer[]> {
    const db = await getDb();
    const rows = await db.select<CommandRow[]>("SELECT * FROM commands ORDER BY name");
    return rows.map(toCommand);
  },

  async listAliases(): Promise<CommandAlias[]> {
    const db = await getDb();
    const rows = await db.select<AliasRow[]>(
      "SELECT id, alias, command_id FROM command_aliases ORDER BY alias",
    );
    return rows.map((row) => ({ id: row.id, alias: row.alias, commandId: row.command_id }));
  },

  async get(id: string): Promise<CommandWithTimer | null> {
    const db = await getDb();
    const rows = await db.select<CommandRow[]>("SELECT * FROM commands WHERE id = ?", [id]);
    const row = rows[0];
    return row ? toCommand(row) : null;
  },

  async create(draft: Omit<CommandWithTimer, "id" | "count">): Promise<CommandWithTimer> {
    const db = await getDb();
    const now = Date.now();
    const command: CommandWithTimer = {
      ...draft,
      cooldownSeconds: clampCooldown(draft.cooldownSeconds),
      id: newId(),
      count: 0,
      createdAtMs: draft.createdAtMs ?? now,
      updatedAtMs: now,
    };
    await db.execute(INSERT_SQL, insertBinds(command));
    return command;
  },

  /** Der Editor schreibt keine Laufzeitwerte aus einem älteren Entwurf zurück. */
  async update(command: CommandWithTimer): Promise<CommandWithTimer> {
    const db = await getDb();
    const updated: CommandWithTimer = {
      ...command,
      cooldownSeconds: clampCooldown(command.cooldownSeconds),
      updatedAtMs: Date.now(),
    };
    const result = await db.execute(
      `UPDATE commands SET
         name = ?, response = ?, enabled = ?, user_level = ?,
         cooldown_seconds = ?, origin = ?, updated_at_ms = ?,
         timer_enabled = ?, timer_interval_minutes = ?, timer_initial_delay_minutes = ?,
         timer_min_chat_messages = ?, timer_only_when_live = ?, timer_random_delay_minutes = ?
       WHERE id = ?`,
      [
        updated.name,
        updated.response,
        sqlBool(updated.enabled),
        updated.userLevel,
        updated.cooldownSeconds ?? null,
        updated.origin,
        updated.updatedAtMs ?? null,
        sqlBool(updated.timerEnabled),
        updated.timerIntervalMinutes,
        updated.timerInitialDelayMinutes,
        updated.timerMinChatMessages,
        sqlBool(updated.timerOnlyWhenLive),
        updated.timerRandomDelayMinutes,
        updated.id,
      ],
    );
    if (result.rowsAffected === 0) {
      throw new Error(`command not found: ${command.id}`);
    }
    return updated;
  },

  /**
   * Zähl-Commit (§12): +1 NACH bestätigtem Versand. Idempotent über die
   * Aufrufstelle (core-Timer-Commit-Semantik), hier bewusst simplen Increment.
   */
  async incrementCount(id: string, by = 1): Promise<void> {
    const db = await getDb();
    const result = await db.execute("UPDATE commands SET count = count + ? WHERE id = ?", [by, id]);
    if (result.rowsAffected === 0) throw new Error(`command not found: ${id}`);
  },

  /** Timer und Zähler in einem Schreibvorgang, ohne Editor-Felder zu ersetzen. */
  async commitTimer(id: string, at: number): Promise<void> {
    const db = await getDb();
    const result = await db.execute(
      "UPDATE commands SET count = count + 1, timer_last_run_at = ? WHERE id = ?",
      [at, id],
    );
    if (result.rowsAffected === 0) throw new Error(`command not found: ${id}`);
  },

  /** Alias-Liste eines Befehls ersetzen (DELETE + INSERT, eine Transaktion). */
  async setAliases(commandId: string, names: readonly string[]): Promise<CommandAlias[]> {
    const cleaned = normalizeAliasNames(names);
    // Existenzprüfung VOR der Transaktion (Befund 11.11.): in einer
    // Statement-Liste kann nicht mehr verzweigt werden. Wäre der Befehl
    // inzwischen gelöscht, schlägt der Alias-Insert an der FK fehl und die
    // ganze Transaktion wird zurückgerollt — ebenfalls ein ehrlicher Fehler.
    const db = await getDb();
    const existing = await db.select<{ id: string }[]>(
      "SELECT id FROM commands WHERE id = ?",
      [commandId],
    );
    if (existing.length === 0) {
      throw new Error(`command not found: ${commandId}`);
    }
    const created: CommandAlias[] = cleaned.map((alias) => ({
      id: newId(),
      alias,
      commandId,
    }));
    const statements: TxStatement[] = [
      { sql: "DELETE FROM command_aliases WHERE command_id = ?", binds: [commandId] },
    ];
    if (created.length > 0) {
      const placeholders = created.map(() => "(?, ?, ?)").join(", ");
      const binds: Array<string | number | null> = [];
      for (const entry of created) {
        binds.push(entry.id, entry.alias, commandId);
      }
      statements.push({
        sql: `INSERT INTO command_aliases (id, alias, command_id) VALUES ${placeholders}`,
        binds,
        expectRowsAffected: created.length,
      });
    }
    await runTransaction(statements);
    return created;
  },

  /** Aliase eines Befehls laden. */
  async aliasesFor(commandId: string): Promise<CommandAlias[]> {
    const db = await getDb();
    const rows = await db.select<AliasRow[]>(
      "SELECT id, alias, command_id FROM command_aliases WHERE command_id = ? ORDER BY alias",
      [commandId],
    );
    return rows.map((row) => ({ id: row.id, alias: row.alias, commandId: row.command_id }));
  },

  /** Löscht den Befehl (Aliase folgen via ON DELETE CASCADE). Idempotent. */
  async remove(id: string): Promise<void> {
    const db = await getDb();
    await db.execute("DELETE FROM commands WHERE id = ?", [id]);
  },

  /**
   * Import (§12): neue Befehle via name-Matching — existente Namen werden
   * ÜBERSPRUNGEN (kein stilles Überschreiben), Aliase ebenfalls bei globaler
   * Kollision. Gibt ehrliche Zählung {imported, skipped} zurück.
   */
  async importCommands(payload: CommandImportExport): Promise<{ imported: number; skipped: number }> {
    if (!payload || payload.version !== 1 || !Array.isArray(payload.commands)) {
      throw new Error("unsupported import format (expected version 1 with commands[])");
    }
    const db = await getDb();
    // Kollisionen VOR der Transaktion in je EINER Abfrage klären (Befund 11.11.):
    // in einer Statement-Liste kann nicht mehr verzweigt werden, und pro Zeile
    // zu lesen war ohnehin ein Read-Sturm. Doppelte innerhalb desselben Imports
    // werden über die mitwachsenden Sets abgewiesen.
    const knownNames = new Set(
      (await db.select<Array<{ name: string }>>("SELECT name FROM commands")).map((r) => r.name),
    );
    const knownAliases = new Set(
      (await db.select<Array<{ alias: string }>>("SELECT alias FROM command_aliases")).map(
        (r) => r.alias,
      ),
    );

    let imported = 0;
    let skipped = 0;
    const idMap = new Map<string, string>();
    const statements: TxStatement[] = [];

    for (const source of payload.commands) {
      // Leerer Name oder mehrere Wörter: Ein solcher Befehl könnte nie auslösen.
      if (!source || typeof source.name !== "string" || source.name.trim() === "" || /\s/.test(source.name.trim())) {
        skipped += 1;
        continue;
      }
      const name = source.name.trim();
      if (knownNames.has(name)) {
        skipped += 1;
        continue;
      }
      const command = normalizeImported(source);
      knownNames.add(command.name);
      if (typeof source.id === "string" && source.id) {
        idMap.set(source.id, command.id);
      }
      statements.push({ sql: INSERT_SQL, binds: insertBinds(command), expectRowsAffected: 1 });
      imported += 1;
    }

    const aliases = Array.isArray(payload.aliases) ? payload.aliases : [];
    for (const alias of aliases) {
      const targetId =
        alias && typeof alias.commandId === "string" ? idMap.get(alias.commandId) : undefined;
      if (!targetId) continue; // Befehl wurde nicht importiert (Kollision/defekt)
      const cleaned = normalizeAliasNames([String(alias.alias ?? "")]);
      const name = cleaned[0];
      if (name === undefined || knownAliases.has(name)) continue; // global belegt
      knownAliases.add(name);
      statements.push({
        sql: "INSERT INTO command_aliases (id, alias, command_id) VALUES (?, ?, ?)",
        binds: [newId(), name, targetId],
        expectRowsAffected: 1,
      });
    }

    // Alles oder nichts PRO BLOCK. Der Server begrenzt eine Transaktion auf
    // MAX_STATEMENTS (5000, src-tauri/src/dbtx.rs); ein Import erzeugt ein
    // Statement pro Befehl UND pro Alias — eine große Datei hätte die Grenze
    // überschritten und wäre dann GAR nicht eingespielt worden (Befund 11.11.).
    // Blöcke behalten die Atomarität pro Block; schlägt einer fehl, bleiben die
    // vorherigen bestehen und die Meldung benennt den Block ehrlich.
    const IMPORT_BLOCK_SIZE = 1000;
    for (let offset = 0; offset < statements.length; offset += IMPORT_BLOCK_SIZE) {
      const block = statements.slice(offset, offset + IMPORT_BLOCK_SIZE);
      try {
        await runTransaction(block);
      } catch (err) {
        const blockNumber = Math.floor(offset / IMPORT_BLOCK_SIZE) + 1;
        throw new Error(
          `import aborted in block ${blockNumber} (${block.length} statements): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    return { imported, skipped };
  },

  /**
   * Seeded die V2-Paritäts-Built-ins (`points`/`punkte`, `top`, `game`/`spiel`,
   * `coinflip`/`cf`) genau einmal (über Setting `commands.builtinsSeeded`
   * markiert). Bereits vorhandene Namen/Aliase werden respektiert und nicht
   * überschrieben (Kollisionsschutz).
   */
  async seedBuiltinsIfNeeded(lang?: RuntimeLang): Promise<number> {
    const settings = await settingsRepo.getAll();
    const storedVersion =
      typeof settings["commands.builtinsSeedVersion"] === "number"
        ? settings["commands.builtinsSeedVersion"]
        : settings["commands.builtinsSeeded"] === true
          ? 1
          : 0;
    if (storedVersion >= BUILTIN_SEED_VERSION) {
      return 0;
    }

    const db = await getDb();
    const knownNames = new Set(
      (await db.select<Array<{ name: string }>>("SELECT name FROM commands")).map((r) =>
        r.name.trim().toLowerCase(),
      ),
    );
    const knownAliases = new Set(
      (await db.select<Array<{ alias: string }>>("SELECT alias FROM command_aliases")).map((r) =>
        r.alias.trim().toLowerCase(),
      ),
    );

    const resolvedLang = lang ?? currentRuntimeLang();
    const now = Date.now();
    const statements: TxStatement[] = [];
    let seeded = 0;

    for (const seed of BUILTIN_SEEDS.filter((entry) => entry.batch > storedVersion)) {
      const lowerName = seed.name.toLowerCase();
      if (knownNames.has(lowerName) || knownAliases.has(lowerName)) {
        continue;
      }
      const command: CommandWithTimer = {
        id: newId(),
        name: seed.name,
        response: seed.response(resolvedLang),
        count: 0,
        enabled: true,
        userLevel: "everyone",
        cooldownSeconds: clampCooldown(seed.cooldownSeconds),
        origin: "builtin",
        createdAtMs: now,
        updatedAtMs: now,
        timerEnabled: false,
        timerIntervalMinutes: 30,
        timerInitialDelayMinutes: 0,
        timerMinChatMessages: 0,
        timerOnlyWhenLive: false,
        timerRandomDelayMinutes: 0,
        timerLastRunAt: null,
      };
      statements.push({
        sql: INSERT_SQL,
        binds: insertBinds(command),
        expectRowsAffected: 1,
      });
      knownNames.add(lowerName);
      seeded += 1;

      for (const alias of seed.aliases) {
        const lowerAlias = alias.toLowerCase();
        if (knownAliases.has(lowerAlias) || knownNames.has(lowerAlias)) {
          continue;
        }
        statements.push({
          sql: "INSERT INTO command_aliases (id, alias, command_id) VALUES (?, ?, ?)",
          binds: [newId(), alias, command.id],
          expectRowsAffected: 1,
        });
        knownAliases.add(lowerAlias);
      }
    }

    if (statements.length > 0) {
      await runTransaction(statements);
    }
    await settingsRepo.setMany([
      ["commands.builtinsSeeded", true],
      ["commands.builtinsSeedVersion", BUILTIN_SEED_VERSION],
    ]);
    return seeded;
  },
};

/**
 * Importierte Rohdaten defensiv normalisieren: fehlende/defekte Felder
 * erhalten Schema-Defaults, `origin` wird "imported" (builtin bleibt).
 */
function normalizeImported(source: Partial<CommandWithTimer> & { name: string }): CommandWithTimer {
  const now = Date.now();
  const name = source.name.trim();
  return {
    id: newId(),
    name,
    response: typeof source.response === "string" ? source.response : "",
    count: typeof source.count === "number" && Number.isFinite(source.count) ? Math.max(0, source.count) : 0,
    enabled: source.enabled !== false,
    userLevel: isUserLevel(source.userLevel) ? source.userLevel : "everyone",
    cooldownSeconds: clampCooldown(fromSqlOptionalNumber(source.cooldownSeconds)),
    origin: source.origin === "builtin" ? "builtin" : "imported",
    createdAtMs: fromSqlOptionalNumber(source.createdAtMs) ?? now,
    updatedAtMs: now,
    timerEnabled: source.timerEnabled === true,
    timerIntervalMinutes: finiteOr(source.timerIntervalMinutes, 30),
    timerInitialDelayMinutes: finiteOr(source.timerInitialDelayMinutes, 0),
    timerMinChatMessages: finiteOr(source.timerMinChatMessages, 0),
    timerOnlyWhenLive: source.timerOnlyWhenLive === true,
    timerRandomDelayMinutes: finiteOr(source.timerRandomDelayMinutes, 0),
    timerLastRunAt: fromSqlNullableNumber(source.timerLastRunAt),
  };
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
