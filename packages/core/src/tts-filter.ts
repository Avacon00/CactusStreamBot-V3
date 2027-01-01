/**
 * TTS-Textfilter (§13): Links/gesperrte Inhalte filtern, Limits und Moderationsregeln
 * beachten. Ein fehlender Provider wird als Fehler erklärt, nicht kaschiert.
 */

import { TTS_DEFAULTS } from "@cactus/contracts";

export interface TtsFilterOptions {
  /** Default TTS_DEFAULTS.maxChars (200). */
  maxChars?: number;
  blockUrls?: boolean;
  /** Zusätzliche blockierte Begriffe (aus Moderations-Blacklist abgeleitet). */
  blockedTerms?: readonly string[];
}

export type TtsFilterRejectReason = "empty" | "too-long" | "blocked-content";

export type TtsFilterResult =
  | { ok: true; text: string }
  | { ok: false; reason: TtsFilterRejectReason };

const URL_LIKE = /https?:\/\/\S+|www\.\S+/gi;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/g;

export function filterTtsText(raw: string, options: TtsFilterOptions = {}): TtsFilterResult {
  const maxChars = options.maxChars ?? TTS_DEFAULTS.maxChars;
  const blockUrls = options.blockUrls ?? true;

  let text = raw.replace(CONTROL_CHARS, " ").trim();
  if (blockUrls) {
    text = text.replace(URL_LIKE, " ").replace(/\s{2,}/g, " ").trim();
  }
  for (const term of options.blockedTerms ?? []) {
    const t = term.trim();
    if (!t) continue;
    const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Wortgrenze wie in der Moderation: alles außer Buchstaben und Ziffern trennt, auch Satzzeichen.
    // The term is escaped as literal text above. Only the fixed Unicode boundaries are regex syntax.
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu");
    text = text.replace(pattern, " ").replace(/\s{2,}/g, " ").trim();
  }

  if (text.length === 0) return { ok: false, reason: "empty" };
  // Über dem Limit wird ABGELEHNT (nicht still gekappt) — das Produkt meldet die Grenze sichtbar.
  if (text.length > maxChars) return { ok: false, reason: "too-long" };
  return { ok: true, text };
}
