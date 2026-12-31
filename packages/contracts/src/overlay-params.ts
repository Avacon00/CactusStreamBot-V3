/**
 * Overlay-URL-Parameter und Themes (§15, BigPrompt §3.1).
 *
 * V2 kannte pro Overlay Querystring-Optionen (`theme`, `season`, `duration`,
 * `mode`, …) und Theme-Presets — "Nicht jeder Typ akzeptiert jeden Parameter"
 * (rebuild/09-OBS-OVERLAYS.md:60). V3 las ausschließlich `token`. Diese Datei
 * ist der Vertrag für BEIDE Seiten:
 *
 * - App-Seite: `src/services/gateway/overlay-url.ts` baut damit URLs und hängt
 *   NUR erlaubte, gültige Parameter an (nie still kippen: jeder verworfene Wert
 *   wird als Grund zurückgegeben).
 * - Overlay-Seite: `src-tauri/assets/overlays/shared/cactus-overlay.js` enthält
 *   denselben Spec als ES5-Spiegel. Ein Paritätstest liest beide Dateien und
 *   vergleicht Werte UND Reihenfolge — Drift ist ein Testfehler, kein Zufall.
 *
 * Bewusste Grenzen dieser Runde:
 * - Keine Persistenz/Settings-UI (BigPrompt §3.1 Zielbild bleibt offen); die
 *   URL ist das Ergebnis, nicht der Speicherort.
 * - `token` gehört NICHT hierher: es ist Pairing-Material und wird separat
 *   gesetzt. Ein `token` in den Optionen wird verworfen, nie überschrieben.
 * - Alle Themes bleiben DUNKEL mit transparentem Grund (CONVENTIONS §4.8).
 */

import type { OverlayRoute } from "./overlays";

/* ── Themes ─────────────────────────────────────────────────────────── */

/**
 * `cactus-neon` ist der Default und entspricht EXAKT den bisherigen Tokens —
 * bestehende OBS-Quellen ohne Parameter dürfen sich nicht verändern
 * (BigPrompt §3.1, Akzeptanz 5).
 */
export const OVERLAY_THEMES = [
  "cactus-neon",
  "cactus-soft",
  "cactus-retro",
  "cactus-glass",
  "cactus-minimal",
  "cactus-broadcast",
  "cactus-seasonal",
] as const;
export type OverlayTheme = (typeof OVERLAY_THEMES)[number];
export const DEFAULT_OVERLAY_THEME: OverlayTheme = "cactus-neon";

/** Saisons wirken NUR im Theme `cactus-seasonal` (sonst sichtbarer Hinweis). */
export const OVERLAY_SEASONS = ["spring", "summer", "autumn", "winter"] as const;
export type OverlaySeason = (typeof OVERLAY_SEASONS)[number];
export const DEFAULT_OVERLAY_SEASON: OverlaySeason = "spring";

/**
 * Akzent-Presets. Freie Farbwerte sind zusätzlich erlaubt (`#rgb`/`#rrggbb`),
 * werden aber auf LESBARKEIT geprüft: zu dunkle Akzente fallen sichtbar auf
 * den Default zurück, statt unleserlich im Stream zu stehen (§09).
 */
export const OVERLAY_ACCENTS = ["mint", "rosa", "blau", "gelb", "lila"] as const;
export type OverlayAccentPreset = (typeof OVERLAY_ACCENTS)[number];
export const DEFAULT_OVERLAY_ACCENT: OverlayAccentPreset = "mint";

/** Hex-Farben der Presets — identisch zu `[data-accent]` in cactus-overlay.css. */
export const OVERLAY_ACCENT_HEX: Record<OverlayAccentPreset, string> = {
  mint: "#5eead4",
  rosa: "#f9a8d4",
  blau: "#93c5fd",
  gelb: "#fcd34d",
  lila: "#c4b5fd",
};

/**
 * Untergrenze der relativen Leuchtdichte eines freien Akzentwerts.
 *
 * Herleitung aus der HELLSTEN Kartenfläche aller Themes (gemessen, WCAG-
 * Luminanz nach Dekodierung): das opake `cactus-soft` (#16141e) hat L = 0.00765
 * und ist damit heller als der transparente Default über dunklem Bild
 * (rgba(12,16,15,.72) über schwarz → L = 0.00331). Für 4.5:1 muss der Text
 * L ≥ 4.5·(0.00765+0.05) − 0.05 = 0.2094 haben. 0.22 liegt mit Reserve darüber
 * (4.70:1 auf soft) und lässt alle fünf Presets passieren — das dunkelste,
 * lila, hat L ≈ 0.519 (10.0:1).
 *
 * Ehrliche Grenze: Der Default ist nur gegen DUNKLEN Untergrund zugesichert.
 * Über hellem Spielgeschehen mischt die transparente Karte auf und kein
 * heller Text kann 4.5:1 halten — wer das braucht, wählt ein opaques Theme.
 */
export const OVERLAY_ACCENT_MIN_LUMINANCE = 0.22;

/* ── Zahlenbereiche ─────────────────────────────────────────────────── */

/** Anzeigedauer in ms (Alerts, Community-Einblendung). */
export const OVERLAY_DURATION_MIN_MS = 1000;
export const OVERLAY_DURATION_MAX_MS = 60000;
export const DEFAULT_OVERLAY_DURATION_MS = 8000;

/** Skalierungsfaktor der Karte (Schrift und Flächen wachsen mit). */
export const OVERLAY_SCALE_MIN = 0.5;
export const OVERLAY_SCALE_MAX = 2.5;
export const DEFAULT_OVERLAY_SCALE = 1;

/** Position der Karte im Browserquellen-Rechteck. */
export const OVERLAY_POSITIONS = [
  "top-left",
  "top-center",
  "top-right",
  "center-left",
  "center",
  "center-right",
  "bottom-left",
  "bottom-center",
  "bottom-right",
] as const;
export type OverlayPosition = (typeof OVERLAY_POSITIONS)[number];
export const DEFAULT_OVERLAY_POSITION: OverlayPosition = "center";

/* ── Routenspezifische Modi ─────────────────────────────────────────── */

/**
 * song-queue: V2 kannte "Mit Queue / Nur aktueller Song" (`?queue=off`,
 * BigPrompt §3.1 Befund). Der Publisher stellt den laufenden Titel nach vorn
 * (songrequestsService.publishQueue), deshalb ist `current-only` = nur der
 * erste Eintrag. Kein erfundenes Feld, keine zweite Datenquelle.
 */
export const OVERLAY_SONG_QUEUE_MODES = ["full", "current-only"] as const;
export type OverlaySongQueueMode = (typeof OVERLAY_SONG_QUEUE_MODES)[number];
export const DEFAULT_OVERLAY_SONG_QUEUE_MODE: OverlaySongQueueMode = "full";

/** community: Feed mit Zeitstempeln oder kompakte Liste ohne Zeit. */
export const OVERLAY_COMMUNITY_MODES = ["feed", "compact"] as const;
export type OverlayCommunityMode = (typeof OVERLAY_COMMUNITY_MODES)[number];
export const DEFAULT_OVERLAY_COMMUNITY_MODE: OverlayCommunityMode = "feed";

/** session-recap: Raster oder eine Zeile je Kennzahl. */
export const OVERLAY_SESSION_RECAP_MODES = ["grid", "list"] as const;
export type OverlaySessionRecapMode = (typeof OVERLAY_SESSION_RECAP_MODES)[number];
export const DEFAULT_OVERLAY_SESSION_RECAP_MODE: OverlaySessionRecapMode = "grid";

/* ── Spec je Route ──────────────────────────────────────────────────── */

export type OverlayParamKind = "enum" | "int" | "float" | "accent";

export interface OverlayParamSpec {
  readonly kind: OverlayParamKind;
  /** Nur bei `enum` — Reihenfolge ist Teil des Paritätsvertrags. */
  readonly values?: readonly string[];
  /** Nur bei `int`/`float`. */
  readonly min?: number;
  readonly max?: number;
  readonly default: string;
}

const THEME_SPEC: OverlayParamSpec = {
  kind: "enum",
  values: OVERLAY_THEMES,
  default: DEFAULT_OVERLAY_THEME,
};
const SEASON_SPEC: OverlayParamSpec = {
  kind: "enum",
  values: OVERLAY_SEASONS,
  default: DEFAULT_OVERLAY_SEASON,
};
const DURATION_SPEC: OverlayParamSpec = {
  kind: "int",
  min: OVERLAY_DURATION_MIN_MS,
  max: OVERLAY_DURATION_MAX_MS,
  default: String(DEFAULT_OVERLAY_DURATION_MS),
};
const SCALE_SPEC: OverlayParamSpec = {
  kind: "float",
  min: OVERLAY_SCALE_MIN,
  max: OVERLAY_SCALE_MAX,
  default: String(DEFAULT_OVERLAY_SCALE),
};
const POSITION_SPEC: OverlayParamSpec = {
  kind: "enum",
  values: OVERLAY_POSITIONS,
  default: DEFAULT_OVERLAY_POSITION,
};
const ACCENT_SPEC: OverlayParamSpec = { kind: "accent", default: DEFAULT_OVERLAY_ACCENT };
/** Ton an/aus (Redesign v3, Etappe 4) — nur die Alerts spielen Sounds. */
export const OVERLAY_SOUND_VALUES = ["on", "off"] as const;
const SOUND_SPEC: OverlayParamSpec = { kind: "enum", values: OVERLAY_SOUND_VALUES, default: "on" };

/** Kernparameter — jede umgestellte Route akzeptiert genau diese. */
const CORE_PARAMS = {
  theme: THEME_SPEC,
  duration: DURATION_SPEC,
  scale: SCALE_SPEC,
  position: POSITION_SPEC,
  accent: ACCENT_SPEC,
} as const;

/**
 * Erlaubte Parameter JE ROUTE. Die visuellen Overlay-Routen nutzen das
 * gemeinsame Theme-/Position-/Scale-/Accent-System (`CORE_PARAMS` + `season`);
 * `mode` gibt es nur dort, wo der Renderer unterschiedliche Layouts kennt.
 * `audio` ist ein reiner Audio-Player ohne Layout und behält keinen Spec.
 */
/**
 * Kuratiertes Standard-Theme je visueller Quelle (Redesign 2026):
 * Jede Quelle startet ohne `?theme=`-Parameter automatisch im optimalen Studio-Theme
 * für ihren Einsatzzweck im Stream.
 */
export const ROUTE_DEFAULT_THEME: Record<Exclude<OverlayRoute, "audio" | "music">, OverlayTheme> = {
  alerts: "cactus-neon",
  "channel-points": "cactus-neon",
  "emote-gigantify": "cactus-neon",
  "song-queue": "cactus-glass",
  "stream-info": "cactus-glass",
  "session-recap": "cactus-glass",
  shoutout: "cactus-soft",
  "raid-outgoing": "cactus-soft",
  community: "cactus-soft",
  kofi: "cactus-soft",
  goals: "cactus-broadcast",
  subathon: "cactus-broadcast",
  "poll-prediction": "cactus-broadcast",
  "commercial-break": "cactus-broadcast",
  "hype-train": "cactus-soft",
  "clip-replay": "cactus-broadcast",
  "audio-visualizer": "cactus-broadcast",
  "fusion-chat": "cactus-minimal",
};

function visualParamsFor(route: Exclude<OverlayRoute, "audio" | "music">) {
  return {
    ...CORE_PARAMS,
    theme: {
      kind: "enum" as const,
      values: OVERLAY_THEMES,
      default: ROUTE_DEFAULT_THEME[route],
    },
    season: SEASON_SPEC,
  } as const;
}

export const OVERLAY_ROUTE_PARAMS: Partial<Record<OverlayRoute, Readonly<Record<string, OverlayParamSpec>>>> = {
  alerts: { ...visualParamsFor("alerts"), sound: SOUND_SPEC },
  "song-queue": {
    ...visualParamsFor("song-queue"),
    mode: { kind: "enum", values: OVERLAY_SONG_QUEUE_MODES, default: DEFAULT_OVERLAY_SONG_QUEUE_MODE },
  },
  community: {
    ...visualParamsFor("community"),
    mode: { kind: "enum", values: OVERLAY_COMMUNITY_MODES, default: DEFAULT_OVERLAY_COMMUNITY_MODE },
  },
  "session-recap": {
    ...visualParamsFor("session-recap"),
    mode: { kind: "enum", values: OVERLAY_SESSION_RECAP_MODES, default: DEFAULT_OVERLAY_SESSION_RECAP_MODE },
  },
  "channel-points": visualParamsFor("channel-points"),
  shoutout: visualParamsFor("shoutout"),
  "raid-outgoing": visualParamsFor("raid-outgoing"),
  "commercial-break": visualParamsFor("commercial-break"),
  "hype-train": { ...visualParamsFor("hype-train"), sound: SOUND_SPEC },
  "stream-info": visualParamsFor("stream-info"),
  "clip-replay": visualParamsFor("clip-replay"),
  subathon: visualParamsFor("subathon"),
  goals: visualParamsFor("goals"),
  "poll-prediction": visualParamsFor("poll-prediction"),
  "fusion-chat": visualParamsFor("fusion-chat"),
  "audio-visualizer": visualParamsFor("audio-visualizer"),
  "emote-gigantify": visualParamsFor("emote-gigantify"),
  kofi: visualParamsFor("kofi"),
};

/** Schlüsselreihenfolge des Specs (Parität zur JS-Runtime, deterministische URLs). */
export function overlayParamKeys(route: OverlayRoute): string[] {
  return Object.keys(OVERLAY_ROUTE_PARAMS[route] ?? {});
}

export function overlayParamSpec(route: OverlayRoute, key: string): OverlayParamSpec | null {
  const params = OVERLAY_ROUTE_PARAMS[route];
  if (!params) return null;
  return Object.prototype.hasOwnProperty.call(params, key) ? (params[key] ?? null) : null;
}

/* ── Validierung ────────────────────────────────────────────────────── */

export type OverlayParamRejection =
  | "unknown-param"
  | "not-a-number"
  | "out-of-range"
  | "not-in-list"
  | "bad-color"
  | "too-dark";

export interface OverlayParamIssue {
  key: string;
  value: string;
  reason: OverlayParamRejection;
  /** Wert, der stattdessen gilt (Default der Route). */
  fallback: string;
}

export interface OverlayParamValidation {
  /** Kanonische Schreibweise der gültigen Werte (ohne Defaults-Zwang). */
  accepted: Record<string, string>;
  issues: OverlayParamIssue[];
}

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/;

/** sRGB-Kanal → linear (WCAG 2.x, identical zur Rechnung in audit-contrast.mjs). */
function linearChannel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Relative Leuchtdichte eines `#rgb`/`#rrggbb`-Werts; null bei Formfehler. */
export function hexLuminance(hex: string): number | null {
  if (!HEX_COLOR_RE.test(hex)) return null;
  const body = hex.slice(1);
  const full = body.length === 3 ? body.split("").map((c) => c + c).join("") : body;
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
}

/** Akzent auflösen: Preset-Name oder lesbare Hexfarbe, sonst null. */
export function resolveAccentHex(value: string): string | null {
  const preset = (OVERLAY_ACCENTS as readonly string[]).includes(value)
    ? OVERLAY_ACCENT_HEX[value as OverlayAccentPreset]
    : value;
  const luminance = hexLuminance(preset);
  if (luminance === null || luminance < OVERLAY_ACCENT_MIN_LUMINANCE) return null;
  return preset;
}

/**
 * Prüft Optionen gegen den Routen-Spec. Ungültiges wird NICHT still geschluckt:
 * jeder Fall steht mit Grund und Ersatzwert in `issues` (die UI zeigt das,
 * die Overlay-Runtime schreibt es sichtbar in die Statuszeile).
 */
export function validateOverlayParams(
  route: OverlayRoute,
  input: Readonly<Record<string, string | number | undefined>>,
): OverlayParamValidation {
  const accepted: Record<string, string> = {};
  const issues: OverlayParamIssue[] = [];

  for (const key of Object.keys(input)) {
    const raw = input[key];
    if (raw === undefined) continue;
    const value = String(raw).trim();
    const spec = overlayParamSpec(route, key);
    if (spec === null) {
      issues.push({ key, value, reason: "unknown-param", fallback: "" });
      continue;
    }
    const reject = (reason: OverlayParamRejection): void => {
      issues.push({ key, value, reason, fallback: spec.default });
    };

    if (value === "") {
      reject(spec.kind === "enum" ? "not-in-list" : spec.kind === "accent" ? "bad-color" : "not-a-number");
      continue;
    }

    switch (spec.kind) {
      case "enum": {
        if (!(spec.values ?? []).includes(value)) {
          reject("not-in-list");
          continue;
        }
        accepted[key] = value;
        break;
      }
      case "int":
      case "float": {
        // Streng: "8000ms", "1e4", "0x10", " 12 " (getrimmt ok) — nur reine
        // Dezimalschreibweise. Number() allein ließe "0x10" und "" durch.
        const pattern = spec.kind === "int" ? /^[+-]?\d+$/ : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
        if (!pattern.test(value)) {
          reject("not-a-number");
          continue;
        }
        const num = Number(value);
        const min = spec.min ?? Number.NEGATIVE_INFINITY;
        const max = spec.max ?? Number.POSITIVE_INFINITY;
        if (!Number.isFinite(num) || num < min || num > max) {
          reject("out-of-range");
          continue;
        }
        accepted[key] = String(num);
        break;
      }
      case "accent": {
        const hex = resolveAccentHex(value.toLowerCase());
        if (hex === null) {
          reject(HEX_COLOR_RE.test(value.toLowerCase()) || (OVERLAY_ACCENTS as readonly string[]).includes(value)
            ? "too-dark"
            : "bad-color");
          continue;
        }
        accepted[key] = value.toLowerCase();
        break;
      }
    }
  }

  return { accepted, issues };
}

/** Effektive Werte inkl. Defaults — was die Runtime tatsächlich zeichnet. */
export function effectiveOverlayParams(
  route: OverlayRoute,
  input: Readonly<Record<string, string | number | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, spec] of Object.entries(OVERLAY_ROUTE_PARAMS[route] ?? {})) {
    out[key] = spec.default;
  }
  return { ...out, ...validateOverlayParams(route, input).accepted };
}
