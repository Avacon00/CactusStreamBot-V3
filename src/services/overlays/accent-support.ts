/**
 * Wo wirkt die Akzentfarbe (`?accent=`) wirklich? Die Auswahl darf nur angeboten werden, wo sie etwas ändert:
 * - Die Karten-Themes `cactus-*` lesen `--cactus-accent` (Alert-Rahmen, Fortschrittsbalken, Hervorhebung,
 *   Kennzahlen). Die älteren Themes (pulse, pastel, cat, retro, minimal, macos, boxy, neon, clean,
 *   broadcast, cinema) bringen eine feste Palette mit und ignorieren den Akzent.
 * - Nur diese Overlays haben überhaupt ein Element, das den Akzent nutzt. Auf allen anderen (Shoutouts,
 *   Stream-Infos, Raids, Clip-Replay …) bliebe die Auswahl wirkungslos.
 * `accent-support.test.ts` prüft die Liste gegen die Overlay-Seiten in src-tauri/assets/overlays.
 */

import type { OverlayRoute } from "@cactus/contracts";

export type AccentSupport =
  /** Die Auswahl färbt etwas im Overlay. */
  | "applies"
  /** Das gewählte Theme hat feste Farben; die Auswahl bliebe ohne Wirkung. */
  | "own-palette"
  /** Dieses Overlay hat kein Element, das den Akzent nutzt. */
  | "unused";

/** Overlays mit mindestens einem Element, das `--cactus-accent` nutzt. */
export const ACCENT_ROUTES: ReadonlySet<OverlayRoute> = new Set<OverlayRoute>([
  "alerts",
  "hype-train",
  "song-queue",
  "community",
  "session-recap",
  "poll-prediction",
  "goals",
  "subathon",
  "audio-visualizer",
]);

/** `theme` ist der gewählte Wert oder `undefined` für den Standard (cactus-neon). */
export function accentSupport(route: OverlayRoute, theme: string | undefined): AccentSupport {
  if (!ACCENT_ROUTES.has(route)) return "unused";
  return theme === undefined || theme.startsWith("cactus-") ? "applies" : "own-palette";
}

/** Eigenfarbe (Akzent) jedes Cactus-Themes, solange `?accent=` fehlt. `accent-support.test.ts` gleicht sie mit dem CSS ab. */
export const THEME_ACCENT_HEX: Readonly<Record<string, string>> = {
  "cactus-neon": "#5eead4",
  "cactus-soft": "#c4b5fd",
  "cactus-retro": "#fcd34d",
  "cactus-glass": "#67e8f9",
  "cactus-minimal": "#5eead4",
  "cactus-broadcast": "#38bdf8",
};

export const SEASON_ACCENT_HEX: Readonly<Record<string, string>> = {
  spring: "#86efac",
  summer: "#fcd34d",
  autumn: "#fdba74",
  winter: "#93c5fd",
};

/** Farbe, die ein Theme ohne ausdrücklich gewählten Akzent zeichnet (Vorschau der Standard-Farbauswahl). */
export function themeAccentHex(theme: string | undefined, season: string | undefined): string {
  if (theme === "cactus-seasonal") return SEASON_ACCENT_HEX[season ?? "spring"] ?? "#86efac";
  return THEME_ACCENT_HEX[theme ?? "cactus-neon"] ?? "#5eead4";
}
