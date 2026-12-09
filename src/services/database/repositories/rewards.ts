/**
 * rewardsRepo (§13): Kanalpunkte-Reward-Zuordnungen.
 * - Reward ≠ Chatrolle: getrennte Zugangswege; eine Moderatorgrenze für den
 *   Chatbefehl sperrt NICHT die zugeordnete Belohnung.
 * - `tts_overrides` ist JSON-TEXT ({providerId?, voiceId?, announceName?}) —
 *   defektes JSON wird geworfen, nicht stillschweigend verworfen (§06).
 * - `sound_id` ist NULL-fähig (ON DELETE SET NULL) → `soundId?` im Vertrag.
 */

import type { RewardMapping, RewardMappingKind } from "@cactus/contracts";
import { fromSqlBool, fromSqlOptionalNumber, getDb, newId, parseJsonColumn, sqlBool, type SqlBind } from "../client";

interface RewardRow {
  id: string;
  reward_id: string;
  reward_title: string;
  kind: string;
  sound_id: string | null;
  tts_overrides: string | null;
  video_path: string | null;
  show_alert: number | null;
  alert_text: string | null;
  cost: number | null;
  enabled: number;
  created_at_ms: number;
}

function toRewardKind(value: string): RewardMappingKind {
  if (value === "sound" || value === "tts" || value === "webm" || value === "song-request") return value;
  throw new Error(`reward_mappings: unknown kind "${value}"`);
}

function toMapping(row: RewardRow): RewardMapping {
  const kind = toRewardKind(row.kind);
  const mapping: RewardMapping = {
    id: row.id,
    rewardId: row.reward_id,
    rewardTitle: row.reward_title,
    kind,
    soundId: row.sound_id ?? undefined,
    videoPath: row.video_path ?? undefined,
    showAlert: row.show_alert == null ? undefined : fromSqlBool(row.show_alert),
    alertText: row.alert_text ?? undefined,
    cost: fromSqlOptionalNumber(row.cost),
    enabled: fromSqlBool(row.enabled),
    createdAtMs: row.created_at_ms,
  };
  const overrides = parseJsonColumn<RewardMapping["ttsOverrides"]>(row.tts_overrides, "tts_overrides");
  if (overrides !== undefined) {
    mapping.ttsOverrides = overrides;
  }
  return mapping;
}

function rewardBinds(m: Omit<RewardMapping, "id" | "createdAtMs">): SqlBind[] {
  return [
    m.rewardId,
    m.rewardTitle,
    m.kind,
    m.soundId ?? null,
    m.ttsOverrides !== undefined ? JSON.stringify(m.ttsOverrides) : null,
    sqlBool(m.enabled),
    m.videoPath ?? null,
    m.showAlert === undefined ? null : sqlBool(m.showAlert),
    m.alertText ?? null,
    m.cost ?? null,
  ];
}

export function rewardInsertStatement(mapping: RewardMapping) {
  return {
    sql: `INSERT INTO reward_mappings
      (id, reward_id, reward_title, kind, sound_id, tts_overrides, enabled, video_path, show_alert, alert_text, cost, created_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    binds: [mapping.id, ...rewardBinds(mapping), mapping.createdAtMs],
  };
}

export const rewardsRepo = {
  async list(): Promise<RewardMapping[]> {
    const db = await getDb();
    const rows = await db.select<RewardRow[]>("SELECT * FROM reward_mappings ORDER BY reward_title");
    return rows.map(toMapping);
  },

  async create(draft: Omit<RewardMapping, "id" | "createdAtMs">): Promise<RewardMapping> {
    const db = await getDb();
    const mapping: RewardMapping = { ...draft, id: newId(), createdAtMs: Date.now() };
    const { sql, binds } = rewardInsertStatement(mapping);
    await db.execute(sql, binds);
    return mapping;
  },

  async update(id: string, patch: Omit<RewardMapping, "id" | "createdAtMs">): Promise<RewardMapping> {
    const db = await getDb();
    const existing = await db.select<RewardRow[]>("SELECT * FROM reward_mappings WHERE id = ?", [id]);
    const row = existing[0];
    if (!row) {
      throw new Error(`reward mapping not found: ${id}`);
    }
    await db.execute(
      `UPDATE reward_mappings SET reward_id = ?, reward_title = ?, kind = ?, sound_id = ?, tts_overrides = ?, enabled = ?,
        video_path = ?, show_alert = ?, alert_text = ?, cost = ? WHERE id = ?`,
      [...rewardBinds(patch), id],
    );
    return { ...patch, id, createdAtMs: row.created_at_ms };
  },

  async remove(id: string): Promise<void> {
    const db = await getDb();
    await db.execute("DELETE FROM reward_mappings WHERE id = ?", [id]);
  },
};
