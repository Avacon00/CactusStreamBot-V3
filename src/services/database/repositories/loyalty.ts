/**
 * loyaltyRepo (§11/§16): Punktekonten + revisionssicheres Ledger.
 * - Jede Änderung schreibt Konto UND Ledger-Eintrag in EINER Transaktion —
 *   Ledger-Summe und Kontostand dürfen nie auseinanderlaufen. Ein Duell bucht
 *   beide Konten in derselben Transaktion (`settleDuel`).
 * - Punkte gehen nie ins Minus: reicht der Stand nicht, wird mit erklärbarer
 *   Meldung geworfen (statt still zu klemmen) — Chat-Einlösungen prüfen den
 *   Stand zusätzlich VORHER im Service.
 * - `earned_total` zählt nur positive, `redeemed_total` nur negative Deltas.
 */

import type { LoyaltyAccount, LoyaltyLedgerEntry, TxStatement } from "@cactus/contracts";
import { getDb, newId, runTransaction } from "../client";

type AccountRow = {
  user_id: string;
  display_name: string;
  points: number;
  earned_total: number;
  redeemed_total: number;
  updated_at_ms: number;
};

interface LedgerRow {
  id: string;
  user_id: string;
  delta: number;
  reason: string;
  created_at_ms: number;
}

function intOrThrow(value: number, field: string, userId: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`loyalty account "${userId}": corrupted ${field} value`);
  }
  return Math.trunc(value);
}

function toAccount(row: AccountRow): LoyaltyAccount {
  return {
    userId: row.user_id,
    displayName: row.display_name,
    points: intOrThrow(row.points, "points", row.user_id),
    earnedTotal: intOrThrow(row.earned_total, "earned_total", row.user_id),
    redeemedTotal: intOrThrow(row.redeemed_total, "redeemed_total", row.user_id),
    updatedAtMs: row.updated_at_ms,
  };
}

function toLedgerEntry(row: LedgerRow): LoyaltyLedgerEntry {
  return {
    id: row.id,
    userId: row.user_id,
    delta: row.delta,
    reason: row.reason,
    createdAtMs: row.created_at_ms,
  };
}

export const loyaltyRepo = {
  /** Rangliste: meiste Punkte zuerst. */
  async listAccounts(): Promise<LoyaltyAccount[]> {
    const db = await getDb();
    const rows = await db.select<AccountRow[]>(
      "SELECT * FROM loyalty_accounts ORDER BY points DESC, display_name",
    );
    return rows.map(toAccount);
  },

  /** Die besten Konten mit Punkten (für `{top}`): Auswahl und Grenze liegen in der Abfrage (Audit M5). */
  async listTop(limit: number): Promise<LoyaltyAccount[]> {
    const db = await getDb();
    const rows = await db.select<AccountRow[]>(
      "SELECT * FROM loyalty_accounts WHERE points > 0 ORDER BY points DESC, display_name LIMIT ?",
      [limit],
    );
    return rows.map(toAccount);
  },

  async getAccount(userId: string): Promise<LoyaltyAccount | null> {
    const db = await getDb();
    const rows = await db.select<AccountRow[]>(
      "SELECT * FROM loyalty_accounts WHERE user_id = ?",
      [userId],
    );
    const row = rows[0];
    return row ? toAccount(row) : null;
  },

  /**
   * Punkte ändern (manuell oder via Chat). `displayName` ist für Neuanlagen
   * Pflicht (kein erfundener Name); bei bestehenden Konten optionaler Refresh.
   * Delta 0 oder nicht-ganzzahlig → erklärbarer Fehler. `atLeast`: Gebucht wird
   * nur, wenn beim Buchen noch so viele Punkte da sind — ein Roulette-Gewinn
   * braucht den gedeckten Einsatz, auch wenn parallel ausgegeben wurde.
   */
  async adjust(userId: string, delta: number, reason: string, displayName?: string, options: { atLeast?: number; ledgerId?: string } = {}): Promise<LoyaltyAccount> {
    if (!Number.isInteger(delta)) {
      throw new Error(`loyalty delta must be a whole number, got: ${delta}`);
    }
    if (delta === 0) {
      throw new Error("loyalty delta must not be 0");
    }
    const reasonText = typeof reason === "string" ? reason.trim() : "";
    const db = await getDb();
    // Lesen VOR der Transaktion (Befund 11.11.): eine Statement-Liste kann
    // nicht mehr verzweigen. Die eigentliche Atomarität sichern die
    // Delta-Form (`points = points + ?`) und die Bedingung im WHERE zusammen
    // mit expectRowsAffected — damit summieren sich parallele Anpassungen
    // korrekt und der Negativ-Guard gilt auch unter Konkurrenz.
    const rows = await db.select<AccountRow[]>(
      "SELECT * FROM loyalty_accounts WHERE user_id = ?",
      [userId],
    );
    const now = Date.now();
    const ledgerId = options.ledgerId ?? newId();
    const ledgerStatement: TxStatement = {
      sql: "INSERT INTO loyalty_ledger (id, user_id, delta, reason, created_at_ms) VALUES (?, ?, ?, ?, ?)",
      binds: [ledgerId, userId, delta, reasonText, now],
      expectRowsAffected: 1,
    };

    const existing = rows[0];
    const atLeast = options.atLeast ?? 0;
    let statements: TxStatement[];
    if (!existing) {
      if (delta < 0 || atLeast > 0) {
        throw new Error(`insufficient points: ${userId} has 0, cannot apply ${delta}`);
      }
      const name = typeof displayName === "string" ? displayName.trim() : "";
      if (name === "") {
        throw new Error(`loyalty account not found: ${userId} (and no display name given to create it)`);
      }
      statements = [
        {
          sql: `INSERT INTO loyalty_accounts (user_id, display_name, points, earned_total, redeemed_total, updated_at_ms)
                VALUES (?, ?, ?, ?, ?, ?)`,
          binds: [userId, name, delta, Math.max(0, delta), 0, now],
          expectRowsAffected: 1,
        },
        ledgerStatement,
      ];
    } else {
      const current = toAccount(existing);
      if (current.points + delta < 0 || current.points < atLeast) {
        throw new Error(`insufficient points: ${userId} has ${current.points}, cannot apply ${delta}`);
      }
      const name =
        typeof displayName === "string" && displayName.trim() !== ""
          ? displayName.trim()
          : current.displayName;
      statements = [
        {
          sql: `UPDATE loyalty_accounts
                  SET display_name = ?, points = points + ?, earned_total = earned_total + ?,
                      redeemed_total = redeemed_total + ?, updated_at_ms = ?
                WHERE user_id = ? AND points + ? >= 0 AND points >= ?`,
          binds: [name, delta, Math.max(0, delta), Math.max(0, -delta), now, userId, delta, atLeast],
          expectRowsAffected: 1,
        },
        ledgerStatement,
      ];
    }

    try {
      // Den Saldo zusammen mit Konto und Ledger lesen. Ein SQL-Lesefehler
      // muss auch die Abbuchung zurückrollen, bevor der Shop den Sound startet.
      const results = await runTransaction([
        ...statements,
        { sql: "SELECT * FROM loyalty_accounts WHERE user_id = ?", binds: [userId] },
      ]);
      const row = results.at(-1)?.rows?.[0] as AccountRow | undefined;
      if (!row) throw new Error(`loyalty account vanished after adjust: ${userId}`);
      return toAccount(row);
    } catch (err) {
      // Die WHERE-Bedingung kippt auch, wenn eine PARALLELE Abbuchung den
      // Kontostand inzwischen unter die Schwelle gezogen hat — dann ist die
      // ehrliche Ursache „nicht genug Punkte", kein generischer Schreibfehler.
      const message = err instanceof Error ? err.message : String(err);
      if ((delta < 0 || atLeast > 0) && message.includes("expected 1")) {
        throw new Error(
          `insufficient points: ${userId} (concurrent change), cannot apply ${delta}`,
        );
      }
      throw err;
    }
  },

  /** Storno einer konkreten Shop-Buchung. Die eindeutige Gegenbuchung verhindert
   * doppelte Erstattungen. Erstattungen erhöhen weder Verdienste noch Ausgaben. */
  async refundShopSound(userId: string, debitId: string, cost: number): Promise<void> {
    if (!Number.isSafeInteger(cost) || cost <= 0) throw new Error("invalid refund amount");
    const now = Date.now();
    await runTransaction([
      {
        sql: `INSERT INTO loyalty_ledger (id, user_id, delta, reason, created_at_ms)
              SELECT ?, user_id, -delta, 'refund:' || reason, ? FROM loyalty_ledger
              WHERE id = ? AND user_id = ? AND delta = ? AND reason LIKE 'redeem:%'`,
        binds: [`refund:${debitId}`, now, debitId, userId, -cost],
        expectRowsAffected: 1,
      },
      {
        sql: `UPDATE loyalty_accounts
              SET points = points + ?, redeemed_total = redeemed_total - ?, updated_at_ms = ?
              WHERE user_id = ? AND redeemed_total >= ?`,
        binds: [cost, cost, now, userId, cost],
        expectRowsAffected: 1,
      },
    ]);
  },

  /**
   * Duell abrechnen (Audit M4): beide Konten und beide Ledger-Zeilen in EINER Transaktion. Beide Seiten müssen den
   * Einsatz beim Buchen noch haben; sonst wird nichts gebucht und `uncovered` nennt, wem er fehlt.
   */
  async settleDuel(
    winner: { userId: string; displayName: string },
    loser: { userId: string; displayName: string },
    wager: number,
  ): Promise<{ ok: true } | { ok: false; uncovered: string[] }> {
    if (!Number.isInteger(wager) || wager <= 0) throw new Error(`duel wager must be a whole positive number, got: ${wager}`);
    if (winner.userId === loser.userId) throw new Error(`an account cannot duel itself: ${winner.userId}`);
    const now = Date.now();
    const book = (side: { userId: string; displayName: string }, delta: number, reason: string): TxStatement[] => [
      {
        sql: `UPDATE loyalty_accounts
                SET display_name = ?, points = points + ?, earned_total = earned_total + ?,
                    redeemed_total = redeemed_total + ?, updated_at_ms = ?
              WHERE user_id = ? AND points >= ?`,
        binds: [side.displayName, delta, Math.max(0, delta), Math.max(0, -delta), now, side.userId, wager],
        expectRowsAffected: 1,
      },
      {
        sql: "INSERT INTO loyalty_ledger (id, user_id, delta, reason, created_at_ms) VALUES (?, ?, ?, ?, ?)",
        binds: [newId(), side.userId, delta, reason, now],
        expectRowsAffected: 1,
      },
    ];
    try {
      await runTransaction([...book(loser, -wager, "duel-loss"), ...book(winner, wager, "duel-win")]);
      return { ok: true };
    } catch (err) {
      const uncovered: string[] = [];
      for (const side of [winner, loser]) {
        if (((await this.getAccount(side.userId))?.points ?? 0) < wager) uncovered.push(side.userId);
      }
      if (uncovered.length === 0) throw err; // kein Deckungsproblem: der Fehler bleibt ein Fehler
      return { ok: false, uncovered };
    }
  },

  /** Ledger eines Nutzers, neueste zuerst (Audit-Ansicht). */
  async listLedger(userId: string, limit = 100): Promise<LoyaltyLedgerEntry[]> {
    const db = await getDb();
    const rows = await db.select<LedgerRow[]>(
      "SELECT * FROM loyalty_ledger WHERE user_id = ? ORDER BY created_at_ms DESC LIMIT ?",
      [userId, limit],
    );
    return rows.map(toLedgerEntry);
  },
};
