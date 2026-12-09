/**
 * Einzige Quelle für die AKTIVE App-Sprache (Befund 11.11.).
 *
 * Der LanguageProvider persistiert die Sprache hier; Laufzeittexte AUSSERHALB
 * von React (Alert-Titel, TTS-Ansagen, !sr-Antworten) lesen dieselbe Quelle.
 * Vorher lasen sie `appearance.language` aus dem Settings-Store — der
 * Topbar-Sprachschalter ändert aber nur den Provider, also drifteten UI und
 * gesprochene/Alert-Texte in zwei verschiedene Sprachen auseinander.
 *
 * Framework-frei (kein React-Import), damit auch Services/Hooks es nutzen
 * können, ohne den Provider zu laden.
 */

export type Lang = "de" | "en";

/** Persistenzschlüssel des LanguageProviders (vorher privat in i18n-provider.tsx). */
export const LANG_STORAGE_KEY = "cactus.lang.v3";

/** Gespeicherte Sprache; null, wenn nichts/ungültig gespeichert oder kein localStorage. */
export function readStoredLang(): Lang | null {
  try {
    const stored = localStorage.getItem(LANG_STORAGE_KEY);
    return stored === "de" || stored === "en" ? stored : null;
  } catch {
    return null; // localStorage nicht verfügbar (Tests/SSR)
  }
}

/** Gespeicherte Sprache, sonst Browser-Locale (de* → de, sonst en). */
export function detectAppLang(): Lang {
  const stored = readStoredLang();
  if (stored !== null) return stored;
  const nav = typeof navigator !== "undefined" ? navigator.language : "en";
  return nav.toLowerCase().startsWith("de") ? "de" : "en";
}

/** Sprachwahl persistieren; Misserfolg ist kein Fehler (Session bleibt gültig). */
export function writeStoredLang(lang: Lang): void {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // Persistenz nicht möglich — Sprache bleibt für die Session aktiv.
  }
}
