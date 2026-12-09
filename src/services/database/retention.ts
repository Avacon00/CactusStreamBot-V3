/**
 * SQLite-Datenbank-Wartung (Block D / Migration 2):
 * Begrenzt das Wachstum rein temporärer/hochfrequenter Protokoll-Tabellen
 * einmal pro App-Start nach verifizierter DB-Bereitschaft. Fehler werden über
 * `reportStorageFailure` sichtbar gemacht (§06), brechen den Start aber nie ab.
 */

import { isHistoryRetentionDays } from "@cactus/contracts";
import { getDb } from "./client";

const DAY_MS = 24 * 60 * 60 * 1000;

export const RETENTION_MS = {
  eventsubSeen: 1 * DAY_MS,
  ttsHistory: 30 * DAY_MS,
  songrequests: 30 * DAY_MS,
  modLog: 90 * DAY_MS,
  sessionEvents: 90 * DAY_MS,
  loyaltyLedger: 365 * DAY_MS,
  polls: 90 * DAY_MS,
  predictions: 90 * DAY_MS,
} as const;

export interface RetentionReport {
  eventsubSeen: number;
  ttsHistory: number;
  songrequests: number;
  modLog: number;
  sessionEvents: number;
  loyaltyLedger: number;
  polls: number;
  predictions: number;
}

const RETENTION_QUERIES: ReadonlyArray<{
  key: keyof RetentionReport;
  maxAgeMs: number;
  /** Alle Anweisungen bekommen denselben Stichtag; Kinder stehen vor ihren Eltern (kein Verlass auf ON DELETE CASCADE). */
  statements: readonly string[];
}> = [
  {
    key: "eventsubSeen",
    maxAgeMs: RETENTION_MS.eventsubSeen,
    statements: ["DELETE FROM eventsub_seen WHERE seen_at_ms < ?"],
  },
  {
    key: "ttsHistory",
    maxAgeMs: RETENTION_MS.ttsHistory,
    // Alle Endzustände der Warteschlange (done | aborted | failed); „cancelled“ schreibt der Code nicht mehr, steht aber in Altbeständen.
    statements: ["DELETE FROM tts_history WHERE queued_at_ms < ? AND state IN ('done', 'aborted', 'failed', 'cancelled')"],
  },
  {
    key: "songrequests",
    maxAgeMs: RETENTION_MS.songrequests,
    // Alle Endzustände aus SongRequestState; „error“ schreibt der Code nicht (mehr), steht aber evtl. in Altbeständen.
    statements: ["DELETE FROM songrequests WHERE queued_at_ms < ? AND state IN ('played', 'skipped', 'failed', 'removed', 'rejected', 'error')"],
  },
  {
    key: "modLog",
    maxAgeMs: RETENTION_MS.modLog,
    statements: ["DELETE FROM mod_log WHERE at_ms < ?"],
  },
  {
    key: "sessionEvents",
    maxAgeMs: RETENTION_MS.sessionEvents,
    statements: [
      "DELETE FROM events WHERE at_ms < ? AND session_id IN (SELECT session_id FROM session_recap WHERE ended_at_ms IS NOT NULL)",
      "DELETE FROM viewer_samples WHERE at_ms < ? AND session_id IN (SELECT session_id FROM session_recap WHERE ended_at_ms IS NOT NULL)",
    ],
  },
  {
    key: "loyaltyLedger",
    maxAgeMs: RETENTION_MS.loyaltyLedger,
    statements: ["DELETE FROM loyalty_ledger WHERE created_at_ms < ?"],
  },
  {
    key: "polls",
    maxAgeMs: RETENTION_MS.polls,
    statements: [
      "DELETE FROM poll_votes WHERE poll_id IN (SELECT id FROM polls WHERE status IN ('closed', 'cancelled') AND created_at_ms < ?)",
      "DELETE FROM poll_options WHERE poll_id IN (SELECT id FROM polls WHERE status IN ('closed', 'cancelled') AND created_at_ms < ?)",
      "DELETE FROM polls WHERE status IN ('closed', 'cancelled') AND created_at_ms < ?",
    ],
  },
  {
    key: "predictions",
    maxAgeMs: RETENTION_MS.predictions,
    statements: [
      "DELETE FROM prediction_outcomes WHERE prediction_id IN (SELECT id FROM predictions WHERE status IN ('resolved', 'cancelled') AND created_at_ms < ?)",
      "DELETE FROM predictions WHERE status IN ('resolved', 'cancelled') AND created_at_ms < ?",
    ],
  },
];

/** Verlaufstabellen, deren Frist der Nutzer wählen kann; eventsub_seen bleibt technisch fest bei einem Tag. */
const USER_CONTROLLED: ReadonlySet<keyof RetentionReport> = new Set(["ttsHistory", "songrequests", "modLog", "sessionEvents", "loyaltyLedger", "polls", "predictions"]);

/** Liest die gewählte Frist; alles außer 30/90/180 (auch ein Lesefehler) heißt: bisherige feste Fristen. */
export async function readHistoryRetentionDays(): Promise<number | null> {
  try {
    const db = await getDb();
    const rows = await db.select<Array<{ value: string }>>("SELECT value FROM settings WHERE key = ?", ["privacy.historyRetentionDays"]);
    const parsed: unknown = rows[0] ? JSON.parse(rows[0].value) : null;
    return isHistoryRetentionDays(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * @param historyDays gewählte Frist in Tagen für die Verlaufstabellen; null = bisherige feste Fristen.
 */
export async function pruneExpiredDatabaseRows(nowMs: number = Date.now(), historyDays: number | null = null): Promise<RetentionReport> {
  const db = await getDb();
  const report: RetentionReport = {
    eventsubSeen: 0,
    ttsHistory: 0,
    songrequests: 0,
    modLog: 0,
    sessionEvents: 0,
    loyaltyLedger: 0,
    polls: 0,
    predictions: 0,
  };

  for (const rule of RETENTION_QUERIES) {
    const maxAgeMs = historyDays !== null && USER_CONTROLLED.has(rule.key) ? historyDays * DAY_MS : rule.maxAgeMs;
    const cutoff = nowMs - maxAgeMs;
    let affected = 0;
    for (const statement of rule.statements) {
      const result = await db.execute(statement, [cutoff]);
      affected += typeof result.rowsAffected === "number" ? result.rowsAffected : 0;
    }
    report[rule.key] = affected;
  }

  return report;
}
