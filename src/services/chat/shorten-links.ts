/**
 * Links in eigenen Chat-Nachrichten über is.gd kürzen (Prototyp: Erscheinungsbild → „Chat-Links
 * automatisch kürzen“).
 *
 * Datenschutz: Jede gekürzte URL wird an den Drittanbieter is.gd geschickt. Deshalb nur, wenn der
 * Nutzer es ausdrücklich eingeschaltet hat (Standard aus, Schlüssel `chat.shortenLinks`), und nur für
 * Links, die der Nutzer selbst in eine Nachricht schreibt — nie für eingehende Nachrichten.
 *
 * Ausfallsicher: Schlägt das Kürzen fehl (Netz, Zeitüberschreitung, Fehlerantwort), bleibt der
 * Originallink in der Nachricht und der Fehlschlag wird gemeldet; es geht nie eine Nachricht verloren.
 */

import { ipc } from "@/services/ipc";

const URL_PATTERN = /https?:\/\/[^\s<>"']+/gi;
const SHORT_LINK_PATTERN = /^https:\/\/is\.gd\/[A-Za-z0-9_-]+$/;
/** Ein Link, der nicht länger ist als eine Kurzadresse, wird nicht gekürzt (kein Gewinn, nur Datenabfluss). */
const MIN_LENGTH_TO_SHORTEN = 30;
/** Obergrenze je Nachricht: begrenzt die Zahl der Anfragen an den Drittanbieter. */
export const MAX_LINKS_PER_MESSAGE = 3;
const TRAILING_PUNCTUATION = /[.,;:!?)\]}]$/;
const CLOSING_FOR: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

export interface ShortenResult {
  text: string;
  /** Anzahl der tatsächlich ersetzten Links. */
  shortened: number;
  /** Anzahl der Links, die gekürzt werden sollten, es aber nicht wurden (Original bleibt stehen). */
  failed: number;
}

export function containsUrl(text: string): boolean {
  URL_PATTERN.lastIndex = 0;
  return URL_PATTERN.test(text);
}

function count(text: string, char: string): number {
  return text.split(char).length - 1;
}

/**
 * Satzzeichen am Ende gehören nicht zur URL. Eine schließende Klammer bleibt aber Teil der URL, wenn
 * sie eine öffnende in derselben URL schließt (https://de.wikipedia.org/wiki/Kaktus_(Begriff)).
 */
function splitTrailingPunctuation(raw: string): { url: string; tail: string } {
  let end = raw.length;
  while (end > 0) {
    const last = raw.charAt(end - 1);
    if (!TRAILING_PUNCTUATION.test(last)) break;
    const opener = CLOSING_FOR[last];
    const url = raw.slice(0, end);
    if (opener !== undefined && count(url, last) <= count(url, opener)) break;
    end -= 1;
  }
  return { url: raw.slice(0, end), tail: raw.slice(end) };
}

/**
 * Kürzt EINEN Link über den Rust-Befehl `shorten_url`. Die WebView kann is.gd nicht selbst abfragen (der Dienst
 * sendet keine CORS-Header), deshalb läuft der Aufruf über Rust.
 */
export type ShortenFn = (url: string) => Promise<string>;

const shortenViaRust: ShortenFn = (url) => ipc<string>("shorten_url", { url });

async function shortenOne(url: string, shorten: ShortenFn): Promise<string | null> {
  try {
    const answer = (await shorten(url)).trim();
    // Nur eine echte Kurzadresse ersetzt den Link; alles andere lässt ihn unverändert.
    return SHORT_LINK_PATTERN.test(answer) ? answer : null;
  } catch {
    return null;
  }
}

export async function shortenLinks(text: string, shorten: ShortenFn = shortenViaRust): Promise<ShortenResult> {
  URL_PATTERN.lastIndex = 0;
  const candidates = new Map<string, string | null>();
  for (const match of text.matchAll(URL_PATTERN)) {
    const { url } = splitTrailingPunctuation(match[0]);
    if (url.length < MIN_LENGTH_TO_SHORTEN || SHORT_LINK_PATTERN.test(url)) continue;
    if (candidates.size >= MAX_LINKS_PER_MESSAGE && !candidates.has(url)) continue;
    candidates.set(url, null);
  }
  if (candidates.size === 0) return { text, shortened: 0, failed: 0 };

  await Promise.all(
    [...candidates.keys()].map(async (url) => {
      candidates.set(url, await shortenOne(url, shorten));
    }),
  );

  let shortened = 0;
  let failed = 0;
  for (const result of candidates.values()) {
    if (result === null) failed += 1;
    else shortened += 1;
  }
  const out = text.replace(URL_PATTERN, (raw) => {
    const { url, tail } = splitTrailingPunctuation(raw);
    const replacement = candidates.get(url);
    return replacement ? `${replacement}${tail}` : raw;
  });
  return { text: out, shortened, failed };
}
