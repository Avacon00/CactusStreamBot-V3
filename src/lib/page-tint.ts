/**
 * Seitenfarbe je Route (Redesign v3, Etappe 5): bestimmt den Pastell-Tint, in dem
 * die Karten einer Seite ihre Kopfzeilen und Titel zeigen. Zuordnung nach dem
 * Prototyp (Einstellungs-Abschnitte) und sinngemäß für die übrigen Seiten.
 * `null` = keine Seitenfarbe (Dashboard: jedes Widget hat seinen eigenen Tint;
 * Overlays: eigene Kategorie-Tints; Wizard: Tint je Schritt).
 */

export type PageTint = "mint" | "rosa" | "blau" | "gelb" | "lila" | "grau";

const PAGE_TINTS: Record<string, PageTint> = {
  commands: "gelb",
  actions: "gelb",
  moderation: "rosa",
  community: "blau",
  stats: "lila",
  soundboard: "mint",
};

export const SETTINGS_TINTS: Record<string, PageTint> = {
  accounts: "lila",
  obs: "mint",
  appearance: "rosa",
  audio: "gelb",
  tts: "rosa",
  songRequests: "gelb",
  alerts: "gelb",
  security: "grau",
  backup: "mint",
  localControl: "blau",
  cloudSync: "gelb",
  support: "blau",
};

export function pageTintFor(pathname: string): PageTint | null {
  const [first] = pathname.split("/").filter(Boolean);
  if (first === undefined) return null;
  // Einstellungen: jeder einklappbare Abschnitt trägt seinen eigenen Tint (SettingsPage).
  if (first === "settings") return null;
  return PAGE_TINTS[first] ?? null;
}
