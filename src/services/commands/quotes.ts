/**
 * `!quote`: Zitate abrufen (alle), hinzufügen und entfernen (nur Moderation).
 *
 *   !quote            → zufälliges Zitat
 *   !quote 7          → Zitat Nummer 7
 *   !quote add <Text> → neues Zitat (Moderation)
 *   !quote del <Nr>   → Zitat entfernen (Moderation)
 *
 * Gibt die Chat-Antwort zurück; Datenbank und Sprache kommen von außen, damit die Logik ohne
 * Chat-Anbindung testbar bleibt.
 */

import type { Quote } from "@/services/database/repositories/quotes";
import type { RuntimeStrings } from "@/hooks/runtime-strings";

export interface QuoteStore {
  add(input: { text: string; addedBy: string; game?: string }): Promise<Quote>;
  getByNumber(number: number): Promise<Quote | null>;
  random(): Promise<Quote | null>;
  remove(number: number): Promise<boolean>;
}

export interface QuoteCommandInput {
  argsText: string;
  isModerator: boolean;
  /** Anzeigename dessen, der das Zitat hinzufügt. */
  addedBy: string;
  /** Aktuelle Kategorie, falls bekannt (wird beim Hinzufügen mitgespeichert). */
  game?: string;
}

const ADD = /^(?:add|hinzufügen|neu)\s+([\s\S]+)$/i;
const DELETE = /^(?:del|delete|remove|entfernen|löschen)\s+#?(\d+)$/i;
const NUMBER = /^#?(\d+)$/;

function show(quote: Quote, strings: RuntimeStrings): string {
  return strings.quoteResponse(quote.number, quote.text, quote.addedBy);
}

export async function quoteCommandReply(
  input: QuoteCommandInput,
  store: QuoteStore,
  strings: RuntimeStrings,
): Promise<string> {
  const args = input.argsText.trim();

  if (args === "") {
    const quote = await store.random();
    return quote === null ? strings.quoteNone() : show(quote, strings);
  }

  const numberMatch = NUMBER.exec(args);
  if (numberMatch !== null) {
    const number = Number.parseInt(numberMatch[1] ?? "", 10);
    const quote = await store.getByNumber(number);
    return quote === null ? strings.quoteNotFound(number) : show(quote, strings);
  }

  const addMatch = ADD.exec(args);
  if (addMatch !== null) {
    if (!input.isModerator) return strings.quoteModsOnly();
    const quote = await store.add({
      text: addMatch[1] ?? "",
      addedBy: input.addedBy,
      ...(input.game !== undefined && input.game !== "" ? { game: input.game } : {}),
    });
    return strings.quoteAdded(quote.number);
  }

  const deleteMatch = DELETE.exec(args);
  if (deleteMatch !== null) {
    if (!input.isModerator) return strings.quoteModsOnly();
    const number = Number.parseInt(deleteMatch[1] ?? "", 10);
    return (await store.remove(number)) ? strings.quoteRemoved(number) : strings.quoteNotFound(number);
  }

  return strings.quoteUsage();
}
