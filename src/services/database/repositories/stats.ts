/**
 * statsRepo: Lesen für die Statistik-Seite und Schreiben der Zuschauer-Stichproben.
 * - Zusammenfassungen laufen als SQL (`GROUP BY` über `events`); einzelne Ereignisse werden nur für EINEN Stream geladen.
 * - Jede Zahl aus der Datenbank wird geprüft; ein kaputter Wert ist ein Fehler, nie eine stille 0 (§06).
 * - Stichproben: höchstens eine je Minute und nur bei laufender Sitzung (eine Anweisung, damit zwei gleichzeitige
 *   Aufrufe nicht doppelt schreiben).
 */

import {
  buildStreamSummaries,
  type EventAggregateRow,
  type StreamSessionRow,
  type StreamSummary,
  type ViewerAggregateRow,
  type ViewerPoint,
} from "@cactus/core";
import type { SessionRecapEvent } from "@cactus/contracts";
import { getDb } from "../client";
import { eventsRepo } from "./events";

/** Mindestabstand zwischen zwei gespeicherten Stichproben. */
export const VIEWER_SAMPLE_SPACING_MS = 60_000;

function whole(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`stats: ${what} is not a number`);
  return value;
}

export interface StreamDetail {
  summary: StreamSummary;
  events: SessionRecapEvent[];
  curve: ViewerPoint[];
}

export interface TopEarner {
  userId: string;
  displayName: string;
  earnedTotal: number;
}

export const statsRepo = {
  /** Streams (neueste zuerst), die ab `sinceMs` begonnen haben; `null` = alles Gespeicherte. */
  async listStreams(sinceMs: number | null, nowMs: number = Date.now()): Promise<StreamSummary[]> {
    const db = await getDb();
    const since = sinceMs ?? 0;
    const sessionRows = await db.select<Array<{ session_id: string; started_at_ms: number; ended_at_ms: number | null }>>(
      "SELECT session_id, started_at_ms, ended_at_ms FROM session_recap WHERE started_at_ms >= ? ORDER BY started_at_ms DESC",
      [since],
    );
    const sessions: StreamSessionRow[] = sessionRows.map((r) => ({
      sessionId: r.session_id,
      startedAtMs: whole(r.started_at_ms, "started_at_ms"),
      endedAtMs: r.ended_at_ms === null ? null : whole(r.ended_at_ms, "ended_at_ms"),
    }));
    if (sessions.length === 0) return [];

    const eventRows = await db.select<Array<{ session_id: string; kind: string; n: number; amount: number | null; cnt: number | null; viewers: number | null }>>(
      `SELECT e.session_id AS session_id, e.kind AS kind, COUNT(*) AS n,
              SUM(json_extract(e.payload, '$.amount')) AS amount,
              SUM(json_extract(e.payload, '$.count')) AS cnt,
              SUM(json_extract(e.payload, '$.viewers')) AS viewers
         FROM events e JOIN session_recap s ON s.session_id = e.session_id
        WHERE s.started_at_ms >= ? AND e.kind IN ('follow', 'sub', 'resub', 'giftsub', 'bits', 'raid', 'command-run')
        GROUP BY e.session_id, e.kind`,
      [since],
    );
    const events: EventAggregateRow[] = eventRows.map((r) => ({
      sessionId: r.session_id,
      kind: r.kind,
      count: whole(r.n, "event count"),
      amountSum: r.amount === null ? 0 : whole(r.amount, "bits amount"),
      countSum: r.cnt === null ? 0 : whole(r.cnt, "gift count"),
      viewersSum: r.viewers === null ? 0 : whole(r.viewers, "raid viewers"),
    }));

    const viewerRows = await db.select<Array<{ session_id: string; peak: number; average: number; samples: number }>>(
      `SELECT v.session_id AS session_id, MAX(v.viewers) AS peak, AVG(v.viewers) AS average, COUNT(*) AS samples
         FROM viewer_samples v JOIN session_recap s ON s.session_id = v.session_id
        WHERE s.started_at_ms >= ?
        GROUP BY v.session_id`,
      [since],
    );
    const viewers: ViewerAggregateRow[] = viewerRows.map((r) => ({
      sessionId: r.session_id,
      peak: whole(r.peak, "viewer peak"),
      average: whole(r.average, "viewer average"),
      samples: whole(r.samples, "viewer samples"),
    }));

    return buildStreamSummaries(sessions, events, viewers, nowMs);
  },

  /** Ein Stream mit allen Ereignissen und der Zuschauer-Kurve; null, wenn es ihn nicht (mehr) gibt. */
  async getStream(sessionId: string, nowMs: number = Date.now()): Promise<StreamDetail | null> {
    const db = await getDb();
    const rows = await db.select<Array<{ started_at_ms: number }>>("SELECT started_at_ms FROM session_recap WHERE session_id = ?", [sessionId]);
    const first = rows[0];
    if (!first) return null;
    const summary = (await this.listStreams(whole(first.started_at_ms, "started_at_ms"), nowMs)).find((s) => s.sessionId === sessionId);
    if (!summary) return null;
    const events = await eventsRepo.listForSession(sessionId);
    const sampleRows = await db.select<Array<{ at_ms: number; viewers: number }>>(
      "SELECT at_ms, viewers FROM viewer_samples WHERE session_id = ? ORDER BY at_ms, id",
      [sessionId],
    );
    const curve = sampleRows.map((r) => ({ atMs: whole(r.at_ms, "sample time"), viewers: whole(r.viewers, "sample viewers") }));
    return { summary, events, curve };
  },

  /**
   * Zuschauerzahl der laufenden Sitzung merken (höchstens eine je Minute). Ohne laufende Sitzung wird nichts
   * geschrieben. Gibt zurück, ob wirklich eine Zeile geschrieben wurde.
   */
  async recordViewerSample(viewers: number, atMs: number = Date.now()): Promise<boolean> {
    if (!Number.isSafeInteger(viewers) || viewers < 0) throw new Error("stats: invalid viewer count");
    const open = await eventsRepo.getOpenSession();
    if (open === null) return false;
    const db = await getDb();
    const result = await db.execute(
      `INSERT INTO viewer_samples (session_id, at_ms, viewers)
       SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM viewer_samples WHERE session_id = ? AND at_ms > ?)`,
      [open.session_id, atMs, viewers, open.session_id, atMs - VIEWER_SAMPLE_SPACING_MS],
    );
    return result.rowsAffected > 0;
  },

  /** Zuschauer mit den meisten verdienten Punkten (nicht: Chatnachrichten, die werden nicht gezählt). */
  async topEarners(limit = 10): Promise<TopEarner[]> {
    const db = await getDb();
    const rows = await db.select<Array<{ user_id: string; display_name: string; earned_total: number }>>(
      "SELECT user_id, display_name, earned_total FROM loyalty_accounts WHERE earned_total > 0 ORDER BY earned_total DESC, display_name LIMIT ?",
      [limit],
    );
    return rows.map((r) => ({ userId: r.user_id, displayName: r.display_name, earnedTotal: whole(r.earned_total, "earned_total") }));
  },
};
