/**
 * actionsRepo: Aktionen des Automations-Baukastens.
 * - Auslöser, Bedingungen und Schritte liegen als geprüfte JSON-Spalten; `parseActionDraft` läuft VOR jedem
 *   Schreiben und `parseAction` bei jedem Lesen. Ein defekter Eintrag wirft (nie als „leer“ lesen, §06).
 * - Laufzeit-Felder (`run_count`, `last_run_at_ms`) werden nur über `recordRun` verändert, nie durch `update`.
 */

import {
  ACTION_LIMITS,
  parseAction,
  parseActionDraft,
  type ActionDefinition,
  type ActionDraft,
} from "@cactus/contracts";
import { getDb, newId, parseJsonColumn, sqlBool } from "../client";

interface ActionRow {
  id: string;
  name: string;
  enabled: number;
  trigger_json: string;
  conditions_json: string;
  steps_json: string;
  run_count: number;
  last_run_at_ms: number | null;
  created_at_ms: number;
  updated_at_ms: number;
}

function toAction(row: ActionRow): ActionDefinition {
  return parseAction({
    id: row.id,
    name: row.name,
    enabled: row.enabled === 1,
    trigger: parseJsonColumn(row.trigger_json, "trigger_json"),
    conditions: parseJsonColumn(row.conditions_json, "conditions_json"),
    steps: parseJsonColumn(row.steps_json, "steps_json"),
    runCount: row.run_count,
    lastRunAtMs: row.last_run_at_ms,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  });
}

export const actionsRepo = {
  async list(): Promise<ActionDefinition[]> {
    const db = await getDb();
    const rows = await db.select<ActionRow[]>("SELECT * FROM actions ORDER BY name COLLATE NOCASE, created_at_ms");
    return rows.map(toAction);
  },

  async get(id: string): Promise<ActionDefinition | null> {
    const db = await getDb();
    const rows = await db.select<ActionRow[]>("SELECT * FROM actions WHERE id = ?", [id]);
    return rows[0] ? toAction(rows[0]) : null;
  },

  async create(input: unknown, nowMs: number = Date.now()): Promise<ActionDefinition> {
    const draft: ActionDraft = parseActionDraft(input);
    const db = await getDb();
    const count = await db.select<Array<{ n: number }>>("SELECT COUNT(*) AS n FROM actions");
    if ((count[0]?.n ?? 0) >= ACTION_LIMITS.maxActions) {
      throw new Error(`action limit reached (${ACTION_LIMITS.maxActions})`);
    }
    const id = newId();
    await db.execute(
      "INSERT INTO actions (id, name, enabled, trigger_json, conditions_json, steps_json, run_count, last_run_at_ms, created_at_ms, updated_at_ms) " +
        "VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)",
      [id, draft.name, sqlBool(draft.enabled), JSON.stringify(draft.trigger), JSON.stringify(draft.conditions), JSON.stringify(draft.steps), nowMs, nowMs],
    );
    return { ...draft, id, runCount: 0, lastRunAtMs: null, createdAtMs: nowMs, updatedAtMs: nowMs };
  },

  /** Aktion ändern; wirft, wenn es sie nicht (mehr) gibt. Lauf-Zähler bleiben unberührt. */
  async update(id: string, input: unknown, nowMs: number = Date.now()): Promise<ActionDefinition> {
    const draft = parseActionDraft(input);
    const db = await getDb();
    const result = await db.execute(
      "UPDATE actions SET name = ?, enabled = ?, trigger_json = ?, conditions_json = ?, steps_json = ?, updated_at_ms = ? WHERE id = ?",
      [draft.name, sqlBool(draft.enabled), JSON.stringify(draft.trigger), JSON.stringify(draft.conditions), JSON.stringify(draft.steps), nowMs, id],
    );
    if ((result.rowsAffected ?? 0) === 0) throw new Error(`action "${id}" does not exist`);
    const stored = await this.get(id);
    if (stored === null) throw new Error(`action "${id}" does not exist`);
    return stored;
  },

  async setEnabled(id: string, enabled: boolean, nowMs: number = Date.now()): Promise<void> {
    const db = await getDb();
    const result = await db.execute("UPDATE actions SET enabled = ?, updated_at_ms = ? WHERE id = ?", [sqlBool(enabled), nowMs, id]);
    if ((result.rowsAffected ?? 0) === 0) throw new Error(`action "${id}" does not exist`);
  },

  async remove(id: string): Promise<boolean> {
    const db = await getDb();
    const result = await db.execute("DELETE FROM actions WHERE id = ?", [id]);
    return (result.rowsAffected ?? 0) > 0;
  },

  /** Einen Lauf vermerken (Zähler +1, Zeitpunkt). Fehler hier dürfen den Lauf selbst nicht beeinflussen. */
  async recordRun(id: string, atMs: number = Date.now()): Promise<void> {
    const db = await getDb();
    await db.execute("UPDATE actions SET run_count = run_count + 1, last_run_at_ms = ? WHERE id = ?", [atMs, id]);
  },
};
