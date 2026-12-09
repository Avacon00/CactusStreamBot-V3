/**
 * soundsRepo (§13/§16): Soundboard-Einträge.
 * - `path` ist ein absoluter Pfad im kontrollierten Medienverzeichnis; ob die
 *   Datei EXISTIERT, prüft der Soundboard-Service vor der Wiedergabe — ein
 *   fehlender Pfad darf nie als erfolgreiche Wiedergabe erscheinen (§16).
 * - `remove` löscht zugehörige Reward-Mappings (kind='sound') MIT — der
 *   Sounds-Store erwartet das (Referenzintegrität sichtbar halten); das
 *   Schema-`ON DELETE SET NULL` bleibt als Sicherheitsnetz.
 */

import type { RewardMapping, Sound } from "@cactus/contracts";
import { fromSqlBool, getDb, newId, runTransaction, sqlBool, type SqlBind } from "../client";
import { rewardInsertStatement } from "./rewards";

type SoundDraft = Omit<Sound, "id" | "createdAtMs">;
export type SoundRewardDraft = Omit<RewardMapping, "id" | "createdAtMs" | "soundId" | "kind">;

interface SoundRow {
  id: string;
  name: string;
  path: string;
  volume: number;
  category: string | null;
  duration_ms: number | null;
  enabled: number;
  created_at_ms: number;
}

function toSound(row: SoundRow): Sound {
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    volume: typeof row.volume === "number" && Number.isFinite(row.volume) ? row.volume : 1,
    category: row.category ?? undefined,
    ...(typeof row.duration_ms === "number" && row.duration_ms > 0 ? { durationMs: row.duration_ms } : {}),
    enabled: fromSqlBool(row.enabled),
    createdAtMs: row.created_at_ms,
  };
}

const INSERT_SQL = "INSERT INTO sounds (id, name, path, volume, enabled, created_at_ms, category, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)";

export const soundsRepo = {
  async list(): Promise<Sound[]> {
    const db = await getDb();
    const rows = await db.select<SoundRow[]>("SELECT * FROM sounds ORDER BY name");
    return rows.map(toSound);
  },

  async get(id: string): Promise<Sound | null> {
    const db = await getDb();
    const rows = await db.select<SoundRow[]>("SELECT * FROM sounds WHERE id = ?", [id]);
    const row = rows[0];
    return row ? toSound(row) : null;
  },

  async create(draft: SoundDraft): Promise<Sound> {
    const db = await getDb();
    const sound: Sound = { ...draft, id: newId(), createdAtMs: Date.now() };
    await db.execute(INSERT_SQL, soundBinds(sound));
    return sound;
  },

  async createWithReward(draft: SoundDraft, reward: SoundRewardDraft): Promise<{ sound: Sound; rewardMapping: RewardMapping }> {
    const sound: Sound = { ...draft, id: newId(), createdAtMs: Date.now() };
    const rewardMapping: RewardMapping = {
      ...reward,
      id: newId(),
      kind: "sound",
      soundId: sound.id,
      createdAtMs: sound.createdAtMs,
    };
    await runTransaction([
      { sql: INSERT_SQL, binds: soundBinds(sound) },
      rewardInsertStatement(rewardMapping),
    ]);
    return { sound, rewardMapping };
  },

  async update(sound: Sound): Promise<Sound> {
    const db = await getDb();
    const result = await db.execute(
      "UPDATE sounds SET name = ?, path = ?, volume = ?, enabled = ?, category = ?, duration_ms = ? WHERE id = ?",
      [sound.name, sound.path, sound.volume, sqlBool(sound.enabled), sound.category ?? null, sound.durationMs ?? null, sound.id],
    );
    if (result.rowsAffected === 0) {
      throw new Error(`sound not found: ${sound.id}`);
    }
    return sound;
  },

  /** Löscht den Sound UND seine Reward-Zuordnungen (eine Transaktion). */
  async remove(id: string): Promise<void> {
    await runTransaction([
      { sql: "DELETE FROM reward_mappings WHERE kind = 'sound' AND sound_id = ?", binds: [id] },
      { sql: "DELETE FROM sounds WHERE id = ?", binds: [id] },
    ]);
  },
};

function soundBinds(sound: Sound): SqlBind[] {
  return [
    sound.id,
    sound.name,
    sound.path,
    sound.volume,
    sqlBool(sound.enabled),
    sound.createdAtMs,
    sound.category ?? null,
    sound.durationMs ?? null,
  ];
}
