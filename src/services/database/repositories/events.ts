/**
 * eventsRepo (§16): Sitzungsgrenzen (session_recap) + typisierte Recap-Events.
 * - `payload` ist das JSON des GESAMTEN SessionRecapEvent (Migration 001);
 *   `kind`/`at_ms` stehen zusätzlich als Spalten für Index/Abfragen.
 * - `append` ohne laufende Sitzung gibt ehrlich `false` zurück — es wird KEINE
 *   Phantomsitzung angelegt und kein Ereignis stillschweigend verworfen.
 * - Read-Validierung: unbekanntes `kind`, Payload-/Feld-Diskrepanzen werden
 *   geworfen (§06: Lesefehler nie als leerer Recap ausgegeben).
 */

import type { SessionRecap, SessionRecapEvent } from "@cactus/contracts";
import { getDb, newId, parseJsonColumn } from "../client";

interface SessionRow {
  session_id: string;
  started_at_ms: number;
  ended_at_ms: number | null;
}

interface EventRow {
  id: number;
  session_id: string | null;
  kind: string;
  payload: string;
  at_ms: number;
}

export interface RecentActivity {
  id: number;
  event: SessionRecapEvent;
}

const ACTIVITY_KINDS = new Set<SessionRecapEvent["kind"]>([
  "follow", "sub", "resub", "giftsub", "raid", "bits", "reward-redemption",
  "song-played", "poll-created", "giveaway-drawn",
]);
const activityListeners = new Set<() => void>();

type FieldType = "string" | "number" | "boolean";

/** Pflichtfelder je Ereignisart (Vertrag: SessionRecapEvent-Union). */
const RECAP_EVENT_FIELDS: Record<string, ReadonlyArray<readonly [string, FieldType]>> = {
  follow: [["userId", "string"], ["displayName", "string"]],
  sub: [["userId", "string"], ["displayName", "string"]],
  resub: [["userId", "string"], ["displayName", "string"]],
  giftsub: [["userId", "string"], ["displayName", "string"], ["count", "number"]],
  raid: [["userId", "string"], ["displayName", "string"], ["viewers", "number"]],
  bits: [["userId", "string"], ["displayName", "string"], ["amount", "number"]],
  "reward-redemption": [["rewardId", "string"], ["rewardTitle", "string"], ["userId", "string"]],
  "command-run": [["commandId", "string"], ["commandName", "string"]],
  "tts-spoken": [["textLength", "number"], ["providerId", "string"]],
  "song-played": [["videoId", "string"], ["title", "string"]],
  "poll-created": [["pollId", "string"]],
  "giveaway-drawn": [["giveawayId", "string"], ["winnerId", "string"]],
  "mod-action": [["action", "string"], ["targetUserId", "string"], ["success", "boolean"]],
};

function hasValidType(value: unknown, type: FieldType): boolean {
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === type;
}

/** Payload-Row → typisiertes Ereignis; jede Abweichung ist ein harter Fehler. */
function toEvent(row: EventRow): SessionRecapEvent {
  const payload = parseJsonColumn<Record<string, unknown>>(row.payload, "payload");
  if (!payload || typeof payload !== "object") {
    throw new Error(`events row ${row.id}: payload missing or not an object`);
  }
  const kind = payload.kind;
  const spec = typeof kind === "string" ? RECAP_EVENT_FIELDS[kind] : undefined;
  if (typeof kind !== "string" || !spec) {
    throw new Error(`events row ${row.id}: unknown event kind "${String(kind)}"`);
  }
  if (row.kind !== kind) {
    throw new Error(`events row ${row.id}: kind column "${row.kind}" disagrees with payload "${kind}"`);
  }
  for (const [field, type] of spec) {
    if (!hasValidType(payload[field], type)) {
      throw new Error(`events row ${row.id} (${kind}): field "${field}" missing or not ${type}`);
    }
  }
  const atMs = typeof payload.atMs === "number" && Number.isFinite(payload.atMs) ? payload.atMs : row.at_ms;
  return { ...payload, kind, atMs } as SessionRecapEvent;
}

function toRecap(row: SessionRow, events: SessionRecapEvent[]): SessionRecap {
  const endedAtMs = row.ended_at_ms;
  return {
    sessionId: row.session_id,
    startedAtMs: row.started_at_ms,
    ...(endedAtMs != null ? { endedAtMs } : {}),
    events,
  };
}

export const eventsRepo = {
  /** Neue Sitzung eröffnen; PK-Kollision (doppelte sessionId) bleibt harter Fehler. */
  async startSession(sessionId: string = newId(), startedAtMs: number = Date.now()): Promise<SessionRecap> {
    const db = await getDb();
    await db.execute(
      "INSERT INTO session_recap (session_id, started_at_ms, ended_at_ms) VALUES (?, ?, NULL)",
      [sessionId, startedAtMs],
    );
    return { sessionId, startedAtMs, events: [] };
  },

  /** ID der laufenden Sitzung (neueste mit ended_at_ms IS NULL) oder null. */
  async getCurrentSessionId(): Promise<string | null> {
    return (await this.getOpenSession())?.session_id ?? null;
  },

  async getOpenSession(): Promise<SessionRow | null> {
    const db = await getDb();
    const rows = await db.select<SessionRow[]>(
      "SELECT * FROM session_recap WHERE ended_at_ms IS NULL ORDER BY started_at_ms DESC LIMIT 1",
    );
    const row = rows[0];
    return row ?? null;
  },

  /** Laufende Sitzung beenden; nicht laufend/unbekannt → erklärbarer Fehler. */
  async endSession(sessionId: string, endedAtMs: number = Date.now()): Promise<void> {
    const db = await getDb();
    const result = await db.execute(
      "UPDATE session_recap SET ended_at_ms = ? WHERE session_id = ? AND ended_at_ms IS NULL",
      [endedAtMs, sessionId],
    );
    if (result.rowsAffected === 0) {
      throw new Error(`no running session with id "${sessionId}" (already ended or unknown)`);
    }
  },

  /**
   * Ereignis anhängen. Ohne `sessionId` wird die laufende Sitzung verwendet;
   * gibt es keine, wird NICHTS geschrieben und `false` zurückgegeben.
   */
  async append(event: SessionRecapEvent, sessionId?: string): Promise<boolean> {
    const sid = sessionId ?? (await this.getCurrentSessionId());
    if (sid === null) return false;
    const db = await getDb();
    await db.execute(
      "INSERT INTO events (session_id, kind, payload, at_ms) VALUES (?, ?, ?, ?)",
      [sid, event.kind, JSON.stringify(event), event.atMs],
    );
    if (ACTIVITY_KINDS.has(event.kind)) {
      for (const listener of activityListeners) {
        try {
          listener();
        } catch (error) {
          console.warn("[activity] dashboard listener failed", error);
        }
      }
    }
    return true;
  },

  async listRecentActivity(): Promise<RecentActivity[]> {
    const db = await getDb();
    const kinds = [...ACTIVITY_KINDS];
    const placeholders = kinds.map(() => "?").join(", ");
    const rows = await db.select<EventRow[]>(
      "SELECT * FROM events WHERE kind IN (" + placeholders + ") ORDER BY id DESC LIMIT 20",
      kinds,
    );
    return rows.map((row) => {
      const event = toEvent(row);
      if (Number.isNaN(new Date(event.atMs).getTime())) {
        throw new Error(`events row ${row.id}: timestamp out of range`);
      }
      return { id: row.id, event };
    });
  },

  subscribeRecentActivity(listener: () => void): () => void {
    activityListeners.add(listener);
    return () => { activityListeners.delete(listener); };
  },

  async listForSession(sessionId: string): Promise<SessionRecapEvent[]> {
    const db = await getDb();
    const rows = await db.select<EventRow[]>(
      "SELECT * FROM events WHERE session_id = ? ORDER BY at_ms, id",
      [sessionId],
    );
    return rows.map(toEvent);
  },

  /** Nur Ereignisse der genannten Arten (für Summen): spart, jedes Befehls-/TTS-Ereignis zu laden. */
  async listForSessionKinds(sessionId: string, kinds: readonly SessionRecapEvent["kind"][]): Promise<SessionRecapEvent[]> {
    if (kinds.length === 0) return [];
    const db = await getDb();
    const rows = await db.select<EventRow[]>(
      `SELECT * FROM events WHERE session_id = ? AND kind IN (${kinds.map(() => "?").join(", ")}) ORDER BY at_ms, id`,
      [sessionId, ...kinds],
    );
    return rows.map(toEvent);
  },

  async get(sessionId: string): Promise<SessionRecap | null> {
    const db = await getDb();
    const rows = await db.select<SessionRow[]>(
      "SELECT * FROM session_recap WHERE session_id = ?",
      [sessionId],
    );
    const row = rows[0];
    if (!row) return null;
    return toRecap(row, await this.listForSession(sessionId));
  },

  /**
   * Neueste Sitzung (laufend ODER beendet) inkl. Ereignissen — die UI zeigt
   * nach dem Finalisieren weiterhin den beendeten Recap (§16).
   */
  async getLatest(): Promise<SessionRecap | null> {
    const db = await getDb();
    const rows = await db.select<SessionRow[]>(
      "SELECT * FROM session_recap ORDER BY started_at_ms DESC LIMIT 1",
    );
    const row = rows[0];
    if (!row) return null;
    return toRecap(row, await this.listForSession(row.session_id));
  },
};
