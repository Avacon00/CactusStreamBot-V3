/**
 * communityRepo (§16): Giveaways (+Einträge), Polls (+Optionen/Stimmen),
 * Predictions (+Ausgänge).
 * - Zusammengesetzte Verträge (Giveaway.entries, PollOption.votes,
 *   PredictionOutcome.points/backers) werden aus den normalisierten Tabellen
 *   zusammengesetzt; Lesefehler werden geworfen, nie als leerer Bestand
 *   zurückgegeben (§06).
 * - Unbekannte Statuswerte in der DB sind harte Fehler (Schema-Drift darf
 *   nicht stillschweigend durchgehen).
 * - Statuswechsel schreiben die zugehörigen Felder VOLLSTÄNDIG (z. B.
 *   winner_* beim Ziehen) — keine stale Gewinner aus früheren Zuständen.
 */

import type {
  Giveaway,
  GiveawayEntry,
  GiveawayEvidenceInput,
  GiveawayStatus,
  Poll,
  PollOption,
  PollStatus,
  Prediction,
  PredictionOutcome,
  PredictionStatus,
} from "@cactus/contracts";
import { fromSqlBool, getDb, newId, runTransaction, sqlBool } from "../client";

/* ── Rows ───────────────────────────────────────────────────────────── */

interface GiveawayRow {
  id: string;
  title: string;
  status: string;
  keyword: string;
  winner_id: string | null;
  winner_display_name: string | null;
  created_at_ms: number;
  ended_at_ms: number | null;
  entry_closes_at_ms: number | null;
  subscribers_only: number;
  response_window_minutes: number | null;
  response_deadline_at_ms: number | null;
  winner_responded_at_ms: number | null;
  prize_received: number | null;
  evidence_reason: string | null;
  evidence_moderator_note: string | null;
  evidence_saved_at_ms: number | null;
}

interface GiveawayEntryRow {
  giveaway_id: string;
  user_id: string;
  display_name: string;
  entered_at_ms: number;
}

interface PollRow {
  id: string;
  question: string;
  status: string;
  created_at_ms: number;
  ends_at_ms: number | null;
  twitch_id: string | null;
}

interface PollOptionRow {
  poll_id: string;
  idx: number;
  label: string;
  twitch_votes: number | null;
}

interface VoteCountRow {
  poll_id: string;
  option_index: number;
  votes: number;
}

interface PredictionRow {
  id: string;
  title: string;
  status: string;
  winner_outcome_id: string | null;
  created_at_ms: number;
  twitch_id: string | null;
}

interface PredictionOutcomeRow {
  id: string;
  prediction_id: string;
  title: string;
  points: number;
  backers: number;
}

/* ── Status-Validierung ─────────────────────────────────────────────── */

const GIVEAWAY_STATUSES: readonly GiveawayStatus[] = ["draft", "running", "drawing", "ended", "cancelled"];
const POLL_STATUSES: readonly PollStatus[] = ["draft", "running", "closed", "cancelled"];
const PREDICTION_STATUSES: readonly PredictionStatus[] = ["open", "locked", "resolved", "cancelled"];

function parseStatus<T extends string>(value: string, allowed: readonly T[], table: string, id: string): T {
  const found = allowed.find((s) => s === value);
  if (!found) {
    throw new Error(`${table} row "${id}": unknown status "${value}"`);
  }
  return found;
}

/* ── Mapper ─────────────────────────────────────────────────────────── */

function toGiveaway(row: GiveawayRow, entries: GiveawayEntry[]): Giveaway {
  const status = parseStatus(row.status, GIVEAWAY_STATUSES, "giveaways", row.id);
  const endedAtMs = row.ended_at_ms;
  const winnerId = row.winner_id;
  const winnerDisplayName = row.winner_display_name;
  return {
    id: row.id,
    title: row.title,
    status,
    keyword: row.keyword,
    entries,
    ...(winnerId != null ? { winnerId } : {}),
    ...(winnerDisplayName != null ? { winnerDisplayName } : {}),
    createdAtMs: row.created_at_ms,
    ...(endedAtMs != null ? { endedAtMs } : {}),
    ...(row.entry_closes_at_ms != null ? { entryClosesAtMs: row.entry_closes_at_ms } : {}),
    ...(fromSqlBool(row.subscribers_only) ? { subscribersOnly: true } : {}),
    ...(row.response_window_minutes != null ? { responseWindowMinutes: row.response_window_minutes } : {}),
    ...(row.response_deadline_at_ms != null ? { responseDeadlineAtMs: row.response_deadline_at_ms } : {}),
    ...(row.winner_responded_at_ms != null ? { winnerRespondedAtMs: row.winner_responded_at_ms } : {}),
    ...(row.prize_received != null && row.evidence_saved_at_ms != null ? {
      evidence: {
        prizeReceived: fromSqlBool(row.prize_received),
        reason: row.evidence_reason ?? "",
        moderatorNote: row.evidence_moderator_note ?? "",
        savedAtMs: row.evidence_saved_at_ms,
      },
    } : {}),
  };
}

function toPoll(row: PollRow, options: PollOption[]): Poll {
  const status = parseStatus(row.status, POLL_STATUSES, "polls", row.id);
  const endsAtMs = row.ends_at_ms;
  return {
    id: row.id,
    question: row.question,
    options,
    status,
    createdAtMs: row.created_at_ms,
    ...(endsAtMs != null ? { endsAtMs } : {}),
    ...(row.twitch_id ? { twitchId: row.twitch_id } : {}),
  };
}

function toPrediction(row: PredictionRow, outcomes: PredictionOutcome[]): Prediction {
  const status = parseStatus(row.status, PREDICTION_STATUSES, "predictions", row.id);
  const winnerOutcomeId = row.winner_outcome_id;
  return {
    id: row.id,
    title: row.title,
    outcomes,
    status,
    ...(winnerOutcomeId != null ? { winnerOutcomeId } : {}),
    createdAtMs: row.created_at_ms,
    ...(row.twitch_id ? { twitchId: row.twitch_id } : {}),
  };
}

/* ── Geteilte Lese-Helfer ───────────────────────────────────────────── */

async function loadEntriesFor(db: Awaited<ReturnType<typeof getDb>>, giveawayIds: readonly string[]): Promise<Map<string, GiveawayEntry[]>> {
  const groups = new Map<string, GiveawayEntry[]>();
  if (giveawayIds.length === 0) return groups;
  // WHERE … IN statt Full-Table-Read + `includes()`-Filter (Befund 11.11.):
  // das war O(n·m) und las bei jeder Giveaway-Liste ALLE Einträge aller
  // Giveaways in den Speicher.
  const placeholders = giveawayIds.map(() => "?").join(", ");
  const rows = await db.select<GiveawayEntryRow[]>(
    `SELECT * FROM giveaway_entries WHERE giveaway_id IN (${placeholders}) ORDER BY entered_at_ms`,
    [...giveawayIds],
  );
  for (const row of rows) {
    const list = groups.get(row.giveaway_id);
    const entry: GiveawayEntry = {
      userId: row.user_id,
      displayName: row.display_name,
      enteredAtMs: row.entered_at_ms,
    };
    if (list) list.push(entry);
    else groups.set(row.giveaway_id, [entry]);
  }
  return groups;
}

async function loadPollOptions(db: Awaited<ReturnType<typeof getDb>>): Promise<Map<string, PollOption[]>> {
  const optionRows = await db.select<PollOptionRow[]>("SELECT * FROM poll_options ORDER BY idx");
  const voteRows = await db.select<VoteCountRow[]>(
    "SELECT poll_id, option_index, COUNT(*) AS votes FROM poll_votes GROUP BY poll_id, option_index",
  );
  const votesByOption = new Map<string, number>();
  for (const v of voteRows) {
    votesByOption.set(`${v.poll_id}#${v.option_index}`, v.votes);
  }
  const groups = new Map<string, PollOption[]>();
  for (const row of optionRows) {
    const list = groups.get(row.poll_id);
    const option: PollOption = {
      index: row.idx,
      label: row.label,
      // Official polls carry the totals Twitch reports; local polls count chat votes.
      votes: row.twitch_votes ?? votesByOption.get(`${row.poll_id}#${row.idx}`) ?? 0,
    };
    if (list) list.push(option);
    else groups.set(row.poll_id, [option]);
  }
  return groups;
}

async function loadOutcomes(db: Awaited<ReturnType<typeof getDb>>): Promise<Map<string, PredictionOutcome[]>> {
  // ORDER BY ergänzt (Befund 11.11.): ohne Sortierung liefert SQLite keine
  // stabile Reihenfolge — nach Neustart/VACUUM konnte dieselbe Prediction ihre
  // Outcomes in anderer Reihenfolge anzeigen.
  const rows = await db.select<PredictionOutcomeRow[]>(
    "SELECT * FROM prediction_outcomes ORDER BY prediction_id, rowid",
  );
  const groups = new Map<string, PredictionOutcome[]>();
  for (const row of rows) {
    const list = groups.get(row.prediction_id);
    const outcome: PredictionOutcome = {
      id: row.id,
      title: row.title,
      points: row.points,
      backers: row.backers,
    };
    if (list) list.push(outcome);
    else groups.set(row.prediction_id, [outcome]);
  }
  return groups;
}

/* ── Repo ───────────────────────────────────────────────────────────── */

export const communityRepo = {
  /* Giveaways */

  async listGiveaways(): Promise<Giveaway[]> {
    const db = await getDb();
    const rows = await db.select<GiveawayRow[]>("SELECT * FROM giveaways ORDER BY created_at_ms DESC");
    const entries = await loadEntriesFor(db, rows.map((r) => r.id));
    return rows.map((row) => toGiveaway(row, entries.get(row.id) ?? []));
  },

  async getGiveaway(id: string): Promise<Giveaway | null> {
    const db = await getDb();
    const rows = await db.select<GiveawayRow[]>("SELECT * FROM giveaways WHERE id = ?", [id]);
    const row = rows[0];
    if (row === undefined) return null;
    const entries = await loadEntriesFor(db, [id]);
    return toGiveaway(row, entries.get(id) ?? []);
  },

  async createGiveaway(input: {
    title: string;
    keyword: string;
    status: GiveawayStatus;
    createdAtMs?: number;
    entryClosesAtMs?: number;
    subscribersOnly?: boolean;
    responseWindowMinutes?: number;
  }): Promise<Giveaway> {
    if (!GIVEAWAY_STATUSES.includes(input.status)) {
      throw new Error(`unknown giveaway status: ${input.status}`);
    }
    const db = await getDb();
    const giveaway: Giveaway = {
      id: newId(),
      title: input.title,
      status: input.status,
      keyword: input.keyword,
      entries: [],
      createdAtMs: input.createdAtMs ?? Date.now(),
      ...(input.entryClosesAtMs !== undefined ? { entryClosesAtMs: input.entryClosesAtMs } : {}),
      ...(input.subscribersOnly ? { subscribersOnly: true } : {}),
      ...(input.responseWindowMinutes !== undefined ? { responseWindowMinutes: input.responseWindowMinutes } : {}),
    };
    await db.execute(
      `INSERT INTO giveaways (id, title, status, keyword, created_at_ms, entry_closes_at_ms,
                              subscribers_only, response_window_minutes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [giveaway.id, giveaway.title, giveaway.status, giveaway.keyword, giveaway.createdAtMs,
        giveaway.entryClosesAtMs ?? null, sqlBool(giveaway.subscribersOnly === true),
        giveaway.responseWindowMinutes ?? null],
    );
    return giveaway;
  },

  /**
   * Teilnahme (Chat-Pfad "!keyword"): PK (giveaway_id, user_id) verhindert
   * Doppeleinträge — `INSERT OR IGNORE`, returns ob NEU eingetragen wurde.
   */
  async addGiveawayEntry(
    giveawayId: string,
    userId: string,
    displayName: string,
    enteredAtMs: number = Date.now(),
    isSubscriber = false,
  ): Promise<boolean> {
    const db = await getDb();
    const result = await db.execute(
      `INSERT OR IGNORE INTO giveaway_entries (giveaway_id, user_id, display_name, entered_at_ms)
       SELECT id, ?, ?, ? FROM giveaways
       WHERE id = ? AND status = 'running'
         AND (entry_closes_at_ms IS NULL OR ? < entry_closes_at_ms)
         AND (subscribers_only = 0 OR ? = 1)`,
      [userId, displayName, enteredAtMs, giveawayId, enteredAtMs, sqlBool(isSubscriber)],
    );
    return result.rowsAffected > 0;
  },

  async listRunningGiveawayKeywords(): Promise<Array<{ id: string; keyword: string }>> {
    const db = await getDb();
    return db.select(
      `SELECT id, keyword FROM giveaways WHERE status = 'running'
         AND (entry_closes_at_ms IS NULL OR ? < entry_closes_at_ms)
       ORDER BY created_at_ms DESC, id`,
      [Date.now()],
    );
  },

  /**
   * A draw must account for every entry committed before the status change.
   * Also guard against a concurrent close, redraw, response or evidence save.
   */
  async setGiveawayStatus(
    previous: Giveaway,
    status: GiveawayStatus,
    patch: {
      winnerId?: string;
      winnerDisplayName?: string;
      endedAtMs: number;
      responseDeadlineAtMs?: number;
      expectedEntryCount?: number;
    },
  ): Promise<Giveaway> {
    if (!GIVEAWAY_STATUSES.includes(status)) {
      throw new Error(`unknown giveaway status: ${status}`);
    }
    const db = await getDb();
    const entryCount = patch.expectedEntryCount ?? null;
    const result = await db.execute(
      `UPDATE giveaways SET status = ?, winner_id = ?, winner_display_name = ?, ended_at_ms = ?,
                            response_deadline_at_ms = ?, winner_responded_at_ms = NULL
       WHERE id = ? AND status = ? AND winner_id IS ? AND ended_at_ms IS ?
         AND winner_responded_at_ms IS NULL AND evidence_saved_at_ms IS NULL
         AND (? IS NULL OR ? = (SELECT COUNT(*) FROM giveaway_entries WHERE giveaway_id = giveaways.id))`,
      [status, patch.winnerId ?? null, patch.winnerDisplayName ?? null, patch.endedAtMs,
        patch.responseDeadlineAtMs ?? null, previous.id, previous.status,
        previous.winnerId ?? null, previous.endedAtMs ?? null, entryCount, entryCount],
    );
    if (result.rowsAffected === 0) {
      throw new Error("giveaway changed before the update");
    }
    const fresh = await this.getGiveaway(previous.id);
    if (fresh === null) {
      throw new Error(`giveaway vanished after update: ${previous.id}`);
    }
    return fresh;
  },

  async recordGiveawayResponse(userId: string, atMs: number): Promise<void> {
    const db = await getDb();
    await db.execute(
      `UPDATE giveaways SET winner_responded_at_ms = ?
       WHERE winner_id = ? AND status = 'ended' AND winner_responded_at_ms IS NULL
         AND response_deadline_at_ms IS NOT NULL AND ended_at_ms <= ? AND ? < response_deadline_at_ms`,
      [atMs, userId, atMs, atMs],
    );
  },

  async saveGiveawayEvidence(
    id: string,
    winnerId: string,
    drawnAtMs: number | undefined,
    evidence: GiveawayEvidenceInput,
  ): Promise<Giveaway> {
    const db = await getDb();
    const result = await db.execute(
      `UPDATE giveaways SET prize_received = ?, evidence_reason = ?, evidence_moderator_note = ?, evidence_saved_at_ms = ?
       WHERE id = ? AND status = 'ended' AND winner_id = ? AND ended_at_ms IS ?`,
      [sqlBool(evidence.prizeReceived), evidence.reason, evidence.moderatorNote, Date.now(),
        id, winnerId, drawnAtMs ?? null],
    );
    if (result.rowsAffected === 0) {
      throw new Error("giveaway winner changed or does not exist");
    }
    const fresh = await this.getGiveaway(id);
    if (fresh === null) {
      throw new Error(`giveaway vanished after saving evidence: ${id}`);
    }
    return fresh;
  },

  /** Löscht das Giveaway; Einträge folgen via ON DELETE CASCADE. */
  async removeGiveaway(id: string): Promise<void> {
    const db = await getDb();
    await db.execute("DELETE FROM giveaways WHERE id = ?", [id]);
  },

  /* Polls */

  async listPolls(): Promise<Poll[]> {
    const db = await getDb();
    const rows = await db.select<PollRow[]>("SELECT * FROM polls ORDER BY created_at_ms DESC");
    const options = await loadPollOptions(db);
    return rows.map((row) => toPoll(row, options.get(row.id) ?? []));
  },

  async getPoll(id: string): Promise<Poll | null> {
    const db = await getDb();
    const rows = await db.select<PollRow[]>("SELECT * FROM polls WHERE id = ?", [id]);
    const row = rows[0];
    if (!row) return null;
    const options = await loadPollOptions(db);
    return toPoll(row, options.get(id) ?? []);
  },

  async createPoll(input: {
    question: string;
    options: readonly string[];
    status: PollStatus;
    endsAtMs?: number;
    twitchId?: string;
  }): Promise<Poll> {
    if (!POLL_STATUSES.includes(input.status)) {
      throw new Error(`unknown poll status: ${input.status}`);
    }
    if (input.options.length === 0) {
      throw new Error("poll needs at least one option");
    }
    const poll: Poll = {
      id: newId(),
      question: input.question,
      status: input.status,
      createdAtMs: Date.now(),
      options: input.options.map((label, index) => ({ index, label, votes: 0 })),
      ...(input.endsAtMs != null ? { endsAtMs: input.endsAtMs } : {}),
      ...(input.twitchId ? { twitchId: input.twitchId } : {}),
    };
    // Poll + Optionen in EINER echten Transaktion (Befund 11.11.): ein
    // Abbruch zwischen den Writes hinterließ früher einen Poll ohne Optionen.
    await runTransaction([
      {
        sql: "INSERT INTO polls (id, question, status, created_at_ms, ends_at_ms, twitch_id) VALUES (?, ?, ?, ?, ?, ?)",
        binds: [poll.id, poll.question, poll.status, poll.createdAtMs, input.endsAtMs ?? null, input.twitchId ?? null],
        expectRowsAffected: 1,
      },
      ...poll.options.map((option) => ({
        sql: "INSERT INTO poll_options (poll_id, idx, label, twitch_votes) VALUES (?, ?, ?, ?)",
        binds: [poll.id, option.index, option.label, input.twitchId ? 0 : null] as Array<string | number | null>,
        expectRowsAffected: 1,
      })),
    ]);
    return poll;
  },

  /**
   * Stimme abgeben/ändern (eine Stimme pro Nutzer — Umstimmen = UPDATE).
   * Nur bei Status "running"; unbekannte Option → erklärbarer Fehler.
   */
  async votePoll(pollId: string, userId: string, optionIndex: number, votedAtMs: number = Date.now()): Promise<Poll> {
    const db = await getDb();
    const pollRows = await db.select<PollRow[]>("SELECT * FROM polls WHERE id = ?", [pollId]);
    const pollRow = pollRows[0];
    if (!pollRow) {
      throw new Error(`poll not found: ${pollId}`);
    }
    const status = parseStatus(pollRow.status, POLL_STATUSES, "polls", pollId);
    if (status !== "running") {
      throw new Error(`poll "${pollId}" is not running (status: ${status})`);
    }
    const optionRows = await db.select<PollOptionRow[]>(
      "SELECT * FROM poll_options WHERE poll_id = ? AND idx = ?",
      [pollId, optionIndex],
    );
    if (optionRows.length === 0) {
      throw new Error(`poll option ${optionIndex} not found in poll "${pollId}"`);
    }
    // Statusprüfung UND Schreibvorgang in EINEM Statement (Befund 11.11.):
    // Prüfen und INSERT lagen vorher in getrennten Roundtrips, eine Stimme
    // konnte also noch auf einen gerade geschlossenen Poll fallen (TOCTOU).
    // Die Quelle der SELECT ist `polls` selbst — liefert sie keine Zeile, ist
    // der Poll nicht mehr running und es wird nichts geschrieben.
    const vote = await db.execute(
      `INSERT INTO poll_votes (poll_id, user_id, option_index, voted_at_ms)
       SELECT ?, ?, ?, ? FROM polls WHERE id = ? AND status = 'running'
       ON CONFLICT(poll_id, user_id) DO UPDATE SET option_index = excluded.option_index, voted_at_ms = excluded.voted_at_ms`,
      [pollId, userId, optionIndex, votedAtMs, pollId],
    );
    if (vote.rowsAffected === 0) {
      throw new Error(`poll "${pollId}" is no longer running — vote was not counted`);
    }
    const fresh = await this.getPoll(pollId);
    if (fresh === null) {
      throw new Error(`poll vanished after vote: ${pollId}`);
    }
    return fresh;
  },

  async setPollStatus(id: string, status: PollStatus): Promise<Poll> {
    if (!POLL_STATUSES.includes(status)) {
      throw new Error(`unknown poll status: ${status}`);
    }
    const db = await getDb();
    const result = await db.execute("UPDATE polls SET status = ? WHERE id = ?", [status, id]);
    if (result.rowsAffected === 0) {
      throw new Error(`poll not found: ${id}`);
    }
    const fresh = await this.getPoll(id);
    if (fresh === null) {
      throw new Error(`poll vanished after update: ${id}`);
    }
    return fresh;
  },

  /** Stand einer offiziellen Umfrage von Twitch übernehmen: Status plus Stimmen je Option (Reihenfolge der Optionen). */
  async applyOfficialPoll(id: string, status: PollStatus, votes: readonly number[]): Promise<Poll> {
    if (!POLL_STATUSES.includes(status)) {
      throw new Error(`unknown poll status: ${status}`);
    }
    const statements = [
      {
        sql: "UPDATE polls SET status = ? WHERE id = ? AND twitch_id IS NOT NULL",
        binds: [status, id] as Array<string | number | null>,
        expectRowsAffected: 1,
      },
      ...votes.map((count, index) => ({
        sql: "UPDATE poll_options SET twitch_votes = ? WHERE poll_id = ? AND idx = ?",
        binds: [Math.max(0, Math.trunc(count)), id, index] as Array<string | number | null>,
      })),
    ];
    await runTransaction(statements);
    const fresh = await this.getPoll(id);
    if (fresh === null) {
      throw new Error(`poll vanished after update: ${id}`);
    }
    return fresh;
  },

  async removePoll(id: string): Promise<void> {
    const db = await getDb();
    await db.execute("DELETE FROM polls WHERE id = ?", [id]);
  },

  /* Predictions */

  async listPredictions(): Promise<Prediction[]> {
    const db = await getDb();
    const rows = await db.select<PredictionRow[]>("SELECT * FROM predictions ORDER BY created_at_ms DESC");
    const outcomes = await loadOutcomes(db);
    return rows.map((row) => toPrediction(row, outcomes.get(row.id) ?? []));
  },

  async getPrediction(id: string): Promise<Prediction | null> {
    const db = await getDb();
    const rows = await db.select<PredictionRow[]>("SELECT * FROM predictions WHERE id = ?", [id]);
    const row = rows[0];
    if (!row) return null;
    const outcomeRows = await db.select<PredictionOutcomeRow[]>(
      "SELECT * FROM prediction_outcomes WHERE prediction_id = ?",
      [id],
    );
    return toPrediction(
      row,
      outcomeRows.map((row) => ({
        id: row.id,
        title: row.title,
        points: row.points,
        backers: row.backers,
      })),
    );
  },

  async createPrediction(input: {
    title: string;
    outcomes: readonly string[];
    status: PredictionStatus;
    createdAtMs?: number;
    /** Official Twitch prediction: its id and Twitch's outcome ids (same order as `outcomes`). */
    twitch?: { id: string; outcomeIds: readonly string[] };
  }): Promise<Prediction> {
    if (!PREDICTION_STATUSES.includes(input.status)) {
      throw new Error(`unknown prediction status: ${input.status}`);
    }
    if (input.outcomes.length === 0) {
      throw new Error("prediction needs at least one outcome");
    }
    if (input.twitch && input.twitch.outcomeIds.length !== input.outcomes.length) {
      throw new Error("Twitch outcome ids do not match the outcomes");
    }
    const prediction: Prediction = {
      id: newId(),
      title: input.title,
      status: input.status,
      createdAtMs: input.createdAtMs ?? Date.now(),
      outcomes: input.outcomes.map((title, index) => ({
        id: input.twitch?.outcomeIds[index] ?? newId(),
        title,
        points: 0,
        backers: 0,
      })),
      ...(input.twitch ? { twitchId: input.twitch.id } : {}),
    };
    // Prediction + Outcomes in EINER echten Transaktion (Befund 11.11.).
    await runTransaction([
      {
        sql: "INSERT INTO predictions (id, title, status, winner_outcome_id, created_at_ms, twitch_id) VALUES (?, ?, ?, NULL, ?, ?)",
        binds: [prediction.id, prediction.title, prediction.status, prediction.createdAtMs, input.twitch?.id ?? null],
        expectRowsAffected: 1,
      },
      ...prediction.outcomes.map((outcome) => ({
        sql: "INSERT INTO prediction_outcomes (id, prediction_id, title, points, backers) VALUES (?, ?, ?, 0, 0)",
        binds: [outcome.id, prediction.id, outcome.title] as Array<string>,
        expectRowsAffected: 1,
      })),
    ]);
    return prediction;
  },

  /**
   * Statuswechsel; `winnerOutcomeId` muss (wenn angegeben) zur Prediction
   * gehören. Nicht übergeben → winner_outcome_id wird NULL (kein stale Wert).
   */
  async setPredictionStatus(id: string, status: PredictionStatus, winnerOutcomeId?: string): Promise<Prediction> {
    if (!PREDICTION_STATUSES.includes(status)) {
      throw new Error(`unknown prediction status: ${status}`);
    }
    const db = await getDb();
    if (winnerOutcomeId != null) {
      const owned = await db.select<{ id: string }[]>(
        "SELECT id FROM prediction_outcomes WHERE id = ? AND prediction_id = ?",
        [winnerOutcomeId, id],
      );
      if (owned.length === 0) {
        throw new Error(`outcome "${winnerOutcomeId}" does not belong to prediction "${id}"`);
      }
    }
    const result = await db.execute(
      "UPDATE predictions SET status = ?, winner_outcome_id = ? WHERE id = ?",
      [status, winnerOutcomeId ?? null, id],
    );
    if (result.rowsAffected === 0) {
      throw new Error(`prediction not found: ${id}`);
    }
    const fresh = await this.getPrediction(id);
    if (fresh === null) {
      throw new Error(`prediction vanished after update: ${id}`);
    }
    return fresh;
  },

  /**
   * Einsatz auf einen Ausgang buchen (Chat-Pfad). Punkte/Backers werden
   * addiert; das Schema kennt KEIN Backer-Ledger — openPoint für die
   * Server-Edition (ausführliche Auditierung).
   */
  async addBacking(outcomeId: string, pointsDelta: number, backersDelta: number): Promise<void> {
    if (!Number.isInteger(pointsDelta) || !Number.isInteger(backersDelta)) {
      throw new Error(`backing deltas must be whole numbers (points: ${pointsDelta}, backers: ${backersDelta})`);
    }
    const db = await getDb();
    const result = await db.execute(
      "UPDATE prediction_outcomes SET points = points + ?, backers = backers + ? WHERE id = ?",
      [pointsDelta, backersDelta, outcomeId],
    );
    if (result.rowsAffected === 0) {
      throw new Error(`prediction outcome not found: ${outcomeId}`);
    }
  },

  /** Punkte- und Teilnehmerstand einer offiziellen Vorhersage von Twitch übernehmen. */
  async applyOfficialOutcomeTotals(
    predictionId: string,
    totals: ReadonlyArray<{ id: string; points: number; backers: number }>,
  ): Promise<void> {
    await runTransaction(
      totals.map((total) => ({
        sql: "UPDATE prediction_outcomes SET points = ?, backers = ? WHERE id = ? AND prediction_id = ?",
        binds: [Math.max(0, Math.trunc(total.points)), Math.max(0, Math.trunc(total.backers)), total.id, predictionId] as Array<string | number>,
      })),
    );
  },

  async removePrediction(id: string): Promise<void> {
    const db = await getDb();
    await db.execute("DELETE FROM predictions WHERE id = ?", [id]);
  },
};
