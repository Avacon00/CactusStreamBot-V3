/**
 * quotesRepo: Chat-Zitate (`!quote`). Nummern werden nie neu vergeben, damit „!quote 7“ immer dieselbe
 * Zeile meint, auch nachdem eine andere gelöscht wurde.
 */

import { getDb, newId } from "../client";

export interface Quote {
  id: string;
  number: number;
  text: string;
  addedBy: string;
  game: string;
  createdAtMs: number;
}

interface QuoteRow {
  id: string;
  number: number;
  text: string;
  added_by: string;
  game: string;
  created_at_ms: number;
}

function toQuote(row: QuoteRow): Quote {
  return {
    id: row.id,
    number: row.number,
    text: row.text,
    addedBy: row.added_by,
    game: row.game,
    createdAtMs: row.created_at_ms,
  };
}

const MAX_QUOTE_LENGTH = 300;

export const quotesRepo = {
  async add(input: { text: string; addedBy: string; game?: string }, nowMs: number = Date.now()): Promise<Quote> {
    const text = input.text.trim().slice(0, MAX_QUOTE_LENGTH);
    if (text === "") throw new Error("quote text is empty");
    const db = await getDb();
    // Höchste vergebene Nummer + 1 in einer Anweisung: keine Lücken-Wiederverwendung, kein Lesen vor dem Schreiben.
    const id = newId();
    await db.execute(
      "INSERT INTO quotes (id, number, text, added_by, game, created_at_ms) " +
        "VALUES (?, (SELECT COALESCE(MAX(number), 0) + 1 FROM quotes), ?, ?, ?, ?)",
      [id, text, input.addedBy, input.game ?? "", nowMs],
    );
    const rows = await db.select<QuoteRow[]>("SELECT * FROM quotes WHERE id = ?", [id]);
    const row = rows[0];
    if (!row) throw new Error("quote was not stored");
    return toQuote(row);
  },

  async getByNumber(number: number): Promise<Quote | null> {
    const db = await getDb();
    const rows = await db.select<QuoteRow[]>("SELECT * FROM quotes WHERE number = ?", [number]);
    return rows[0] ? toQuote(rows[0]) : null;
  },

  async random(): Promise<Quote | null> {
    const db = await getDb();
    const rows = await db.select<QuoteRow[]>("SELECT * FROM quotes ORDER BY RANDOM() LIMIT 1");
    return rows[0] ? toQuote(rows[0]) : null;
  },

  /** `true`, wenn die Nummer existierte und gelöscht wurde. */
  async remove(number: number): Promise<boolean> {
    const db = await getDb();
    const result = await db.execute("DELETE FROM quotes WHERE number = ?", [number]);
    return (result.rowsAffected ?? 0) > 0;
  },

  async list(): Promise<Quote[]> {
    const db = await getDb();
    const rows = await db.select<QuoteRow[]>("SELECT * FROM quotes ORDER BY number");
    return rows.map(toQuote);
  },
};
