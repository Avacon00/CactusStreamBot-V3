/**
 * songrequestsRepo (§16): Song-Queue mit persistierten Zustandsübergängen.
 * - Der Store persistiert Zustände, BEVOR die UI sie als erledigt anzeigt
 *   (§06) — `updateState` liefert deshalb den frischen Datensatz zurück.
 * - `listPending` liefert queued + playing; nach einem App-Neustart kann
 *   nichts mehr spielen, deshalb werden stale `playing`-Rows ehrlich als
 *   `queued` zurückgegeben (kein Datenverlust, kein Fake-Zustand).
 * - `listAwaitingApproval` ist der Freigabepuffer (§3.5): eigener Zustand,
 *   keine boolescher Trick, der `queued` doppelt belegt.
 * - Fehler bleiben erklärbar: `errorReason` (z. B. "autoplay-blocked", oder der
 *   Grund einer Ablehnung) wird am Datensatz gehalten; ohne neuen Grund wird er
 *   beim Übergang geleert.
 * - Die Spalte `state` hat kein CHECK-Constraint (001_initial.sql:87), neue
 *   Zustände brauchen deshalb keine Migration — die Guard-Liste unten ist die
 *   einzige prüfende Stelle.
 */

import type { SongRequest, SongRequestState } from "@cactus/contracts";
import { fromSqlOptionalNumber, getDb, newId, parseJsonColumn } from "../client";

interface SongRequestRow {
  id: string;
  provider: string;
  video_id: string;
  title: string;
  channel_title: string;
  requested_by: string;
  duration_sec: number | null;
  state: string;
  error_reason: string | null;
  queued_at_ms: number;
}

/** Alle Zustände, die persistiert werden dürfen (Vertrag: SongRequestState). */
const VALID_STATES: readonly SongRequestState[] = [
  "queued",
  "awaiting_approval",
  "playing",
  "played",
  "skipped",
  "failed",
  "removed",
  "rejected",
];

/** Zustände, in die ein Wunsch NEU eingestellt werden darf. */
const ENTRY_STATES: readonly SongRequestState[] = ["queued", "awaiting_approval"];

function toSongRequest(row: SongRequestRow): SongRequest {
  const state = VALID_STATES.find((s) => s === row.state);
  if (!state) {
    throw new Error(`songrequests row "${row.id}": unknown state "${row.state}"`);
  }
  const requestedBy = parseJsonColumn<{ userId: string; displayName: string }>(
    row.requested_by,
    "requested_by",
  );
  if (!requestedBy || typeof requestedBy.userId !== "string" || typeof requestedBy.displayName !== "string") {
    throw new Error(`songrequests row "${row.id}": requested_by missing or invalid`);
  }
  const durationSec = fromSqlOptionalNumber(row.duration_sec);
  return {
    id: row.id,
    // Schema kennt aktuell nur YouTube (§16); provider bleibt typkonform.
    provider: "youtube",
    videoId: row.video_id,
    title: row.title,
    channelTitle: row.channel_title,
    requestedBy,
    ...(durationSec !== undefined ? { durationSec } : {}),
    state,
    ...(row.error_reason != null ? { errorReason: row.error_reason } : {}),
    queuedAtMs: row.queued_at_ms,
  };
}

/** ORDER-BY-Klausel je Zustandsliste (älteste zuerst für Abarbeitung, neueste für Historie). */
function selectByStates(states: readonly SongRequestState[], order: "asc" | "desc", limit?: number): {
  sql: string;
  binds: readonly (string | number)[];
} {
  if (states.length === 0) throw new Error("songrequestsRepo: leere Zustandsliste");
  const placeholders = states.map(() => "?").join(", ");
  const binds: (string | number)[] = [...states];
  let sql = `SELECT * FROM songrequests WHERE state IN (${placeholders}) ORDER BY queued_at_ms ${order === "asc" ? "ASC" : "DESC"}`;
  if (limit !== undefined) {
    sql += " LIMIT ?";
    binds.push(limit);
  }
  return { sql, binds };
}

export const songrequestsRepo = {
  /** Offene Abspiel-Queue (queued + stale playing → queued), älteste zuerst. */
  async listPending(): Promise<SongRequest[]> {
    const db = await getDb();
    const rows = await db.select<SongRequestRow[]>(
      "SELECT * FROM songrequests WHERE state IN ('queued', 'playing') ORDER BY queued_at_ms",
    );
    return rows.map((row) => {
      const mapped = toSongRequest(row);
      // Nach Neustart spielt nichts — Zustand ehrlich zurückstufen.
      return mapped.state === "playing" ? { ...mapped, state: "queued" as const } : mapped;
    });
  },

  /** Freigabepuffer (awaiting_approval), älteste zuerst. */
  async listAwaitingApproval(): Promise<SongRequest[]> {
    const db = await getDb();
    const { sql, binds } = selectByStates(["awaiting_approval"], "asc");
    const rows = await db.select<SongRequestRow[]>(sql, [...binds]);
    return rows.map(toSongRequest);
  },

  /** Historie eines Zustands (z. B. played/failed/rejected), neueste zuerst. */
  async listByState(state: SongRequestState, limit = 100): Promise<SongRequest[]> {
    if (!VALID_STATES.includes(state)) {
      throw new Error(`unknown song request state: ${state}`);
    }
    const db = await getDb();
    const { sql, binds } = selectByStates([state], "desc", limit);
    const rows = await db.select<SongRequestRow[]>(sql, [...binds]);
    return rows.map(toSongRequest);
  },

  /**
   * Neuen Wunsch einstellen. Zielzustand ist wählbar zwischen Queue und
   * Freigabepuffer — der Store entscheidet das anhand von
   * `songrequests.approvalRequired`; alles andere wirft (kein stiller Default).
   */
  async insert(
    draft: Omit<SongRequest, "id" | "state" | "queuedAtMs">,
    state: SongRequestState = "queued",
  ): Promise<SongRequest> {
    if (!ENTRY_STATES.includes(state)) {
      throw new Error(`song request cannot be inserted in state: ${state}`);
    }
    const db = await getDb();
    const request: SongRequest = { ...draft, id: newId(), state, queuedAtMs: Date.now() };
    await db.execute(
      `INSERT INTO songrequests (id, provider, video_id, title, channel_title, requested_by, duration_sec, state, error_reason, queued_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        request.id,
        request.provider,
        request.videoId,
        request.title,
        request.channelTitle,
        JSON.stringify(request.requestedBy),
        request.durationSec ?? null,
        request.state,
        request.errorReason ?? null,
        request.queuedAtMs,
      ],
    );
    return request;
  },

  /**
   * Zustandsübergang persistieren; liefert den frischen Datensatz.
   * `errorReason` wird gesetzt ODER geleert (keine stale Fehlergründe).
   */
  async updateState(id: string, state: SongRequestState, errorReason?: string): Promise<SongRequest> {
    if (!VALID_STATES.includes(state)) {
      throw new Error(`unknown song request state: ${state}`);
    }
    const db = await getDb();
    const reason = errorReason != null && errorReason !== "" ? errorReason : null;
    const result = await db.execute("UPDATE songrequests SET state = ?, error_reason = ? WHERE id = ?", [
      state,
      reason,
      id,
    ]);
    if (result.rowsAffected === 0) {
      throw new Error(`song request not found: ${id}`);
    }
    const rows = await db.select<SongRequestRow[]>("SELECT * FROM songrequests WHERE id = ?", [id]);
    const row = rows[0];
    if (!row) {
      throw new Error(`song request vanished after update: ${id}`);
    }
    return toSongRequest(row);
  },

  /**
   * Mehrere Wünsche auf einmal in einen Endzustand überführen (Queue leeren).
   * EIN UPDATE mit IN-Liste ⇒ atomar ohne Transaktions-API (§06). Die ids
   * kommen aus dem Store-Snapshot: frisch nachgereihte Wünsche stehen nicht
   * darin und bleiben deshalb unberührt (kein Überschreiben hinter dem Rücken
   * des Chat-Pfads).
   * Rückgabe = tatsächlich betroffene Zeilen (keine Erfolgsmeldung für Zeilen,
   * die es nicht (mehr) gibt).
   */
  async markStates(ids: readonly string[], state: SongRequestState, errorReason?: string): Promise<number> {
    if (ids.length === 0) return 0;
    if (!VALID_STATES.includes(state)) {
      throw new Error(`unknown song request state: ${state}`);
    }
    const db = await getDb();
    const placeholders = ids.map(() => "?").join(", ");
    const reason = errorReason != null && errorReason !== "" ? errorReason : null;
    const result = await db.execute(
      `UPDATE songrequests SET state = ?, error_reason = ? WHERE id IN (${placeholders})`,
      [state, reason, ...ids],
    );
    return result.rowsAffected;
  },

  /**
   * Echte Videolänge nachtragen (§16 Datenwahrheit): kommt aus dem Player
   * (`getDuration()`), nicht aus einer Schätzung.
   */
  async setDuration(id: string, durationSec: number): Promise<void> {
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      throw new Error(`song request ${id}: invalid duration ${durationSec}`);
    }
    const db = await getDb();
    const result = await db.execute("UPDATE songrequests SET duration_sec = ? WHERE id = ?", [
      Math.round(durationSec),
      id,
    ]);
    if (result.rowsAffected === 0) {
      throw new Error(`song request not found: ${id}`);
    }
  },
};
