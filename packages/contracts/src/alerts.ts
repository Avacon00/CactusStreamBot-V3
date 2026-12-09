/**
 * Stream-Alerts (16.11.2026, V2-Portierung): Alert-Arten, Einstellungen je Art
 * und der Feed, den die App an die Overlay-Route `alerts` publiziert.
 *
 * Vorher wurde je Alert ein einzelner Zustand publiziert, der den vorigen
 * überschrieb — bei mehreren Alerts innerhalb eines Poll-Intervalls gingen
 * welche verloren. Jetzt publiziert die App einen Feed der letzten Alerts mit
 * IDs; das Overlay spielt unbekannte IDs der Reihe nach ab.
 */

import { resolveAccentHex } from "./overlay-params";

export const ALERT_KINDS = [
  "follow",
  "sub",
  "resub",
  "gift",
  "bits",
  "raid",
  "redemption",
  "hype_train",
  "ad_break",
  "shield_mode",
] as const;

export type AlertKind = (typeof ALERT_KINDS)[number];

export const ALERT_DURATION_MIN_MS = 2_000;
export const ALERT_DURATION_MAX_MS = 30_000;
export const DEFAULT_ALERT_DURATION_MS = 8_000;
export const ALERT_VOLUME_MIN = 0;
export const ALERT_VOLUME_MAX = 100;
export const DEFAULT_ALERT_VOLUME = 80;
export const ALERT_TEMPLATE_MAX_LENGTH = 200;
/** So viele Alerts trägt der Feed (ältere fallen heraus). */
export const ALERT_FEED_SIZE = 20;

/**
 * Darstellung eines Alerts: unsere Karte, die eigene Datei mit Name und Text darunter (ohne Kasten)
 * oder nur die eigene Datei. Die beiden letzten greifen nur mit Bild, GIF oder Video.
 */
export const ALERT_LAYOUTS = ["card", "media-text", "media-only"] as const;
export type AlertLayout = (typeof ALERT_LAYOUTS)[number];

/** Abo-Stufen, wie Twitch sie meldet. */
export const ALERT_TIERS = ["1000", "2000", "3000"] as const;
export type AlertTier = (typeof ALERT_TIERS)[number];

/** Arten, die je Abo-Stufe eigene Einstellungen haben können. */
export const TIERED_ALERT_KINDS: readonly AlertKind[] = ["sub", "resub", "gift"];

/** Einstellungen einer Alert-Art (Settings-Key `alerts.types`). */
export interface AlertTypeConfig {
  enabled: boolean;
  /**
   * Text unter dem Titel; leer = Standardtext. Platzhalter siehe
   * `ALERT_TEMPLATE_PLACEHOLDERS`.
   */
  template: string;
  /** Absoluter Pfad einer importierten Datei im App-Medienordner; "" = kein Sound. */
  soundPath: string;
  /** 0–100. */
  volume: number;
  /** Absoluter Pfad eines importierten Bildes/GIFs; "" = kein Bild. */
  imagePath: string;
  /** Standzeit in ms (2–30 s). */
  durationMs: number;
  /** Absoluter Pfad eines importierten WebM-Videos im App-Medienordner; "" = kein Video. */
  videoPath: string;
  layout: AlertLayout;
  /**
   * Eigene Akzentfarbe dieser Art: Voreinstellung (`mint`, `rosa`, `blau`, `gelb`, `lila`) oder lesbares
   * Hex (`#rrggbb`); "" = Farbe des Themes. Zu dunkle oder unbrauchbare Werte werden zu "".
   */
  accent: string;
  /** Eigene Einstellungen je Abo-Stufe; fehlt eine Stufe, gilt die Einstellung der Art. */
  tiers?: Partial<Record<AlertTier, AlertVariantConfig>>;
}

/** Einstellungen einer Stufe: alles außer an/aus (gilt je Art). */
export type AlertVariantConfig = Omit<AlertTypeConfig, "enabled" | "tiers">;

export type AlertsConfig = Record<AlertKind, AlertTypeConfig>;

export const DEFAULT_ALERT_TYPE_CONFIG: AlertTypeConfig = {
  enabled: true,
  template: "",
  soundPath: "",
  volume: DEFAULT_ALERT_VOLUME,
  imagePath: "",
  durationMs: DEFAULT_ALERT_DURATION_MS,
  videoPath: "",
  layout: "card",
  accent: "",
};

/** Platzhalter je Art — nur Werte, die das Twitch-Event wirklich liefert. */
export const ALERT_TEMPLATE_PLACEHOLDERS: Record<AlertKind, readonly string[]> = {
  follow: ["user"],
  sub: ["user", "tier"],
  resub: ["user", "tier", "months", "streak", "message"],
  gift: ["user", "tier", "count"],
  bits: ["user", "amount", "message"],
  raid: ["user", "viewers"],
  redemption: ["user", "reward", "message"],
  hype_train: ["level", "total", "goal"],
  ad_break: ["seconds"],
  shield_mode: ["user"],
};

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

/** Akzentfarbe prüfen: Voreinstellung oder lesbares Hex (klein geschrieben), sonst "" (= Farbe des Themes). */
export function parseAlertAccent(value: unknown): string {
  if (typeof value !== "string") return "";
  const lower = value.trim().toLowerCase();
  return resolveAccentHex(lower) === null ? "" : lower;
}

function record(raw: unknown): Record<string, unknown> {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
}

function parseVariant(obj: Record<string, unknown>): AlertVariantConfig {
  const videoPath = text(obj.videoPath, 1024);
  // Bis 25.11.2026 gab es nur den Schalter „videoOnly“.
  const legacy: AlertLayout = obj.videoOnly === true && videoPath !== "" ? "media-only" : "card";
  return {
    template: text(obj.template, ALERT_TEMPLATE_MAX_LENGTH),
    soundPath: text(obj.soundPath, 1024),
    volume: clampInt(obj.volume, ALERT_VOLUME_MIN, ALERT_VOLUME_MAX, DEFAULT_ALERT_VOLUME),
    imagePath: text(obj.imagePath, 1024),
    durationMs: clampInt(obj.durationMs, ALERT_DURATION_MIN_MS, ALERT_DURATION_MAX_MS, DEFAULT_ALERT_DURATION_MS),
    videoPath,
    layout: (ALERT_LAYOUTS as readonly unknown[]).includes(obj.layout) ? (obj.layout as AlertLayout) : legacy,
    accent: parseAlertAccent(obj.accent),
  };
}

/** Eine Art aus dem gespeicherten Wert lesen; Unbrauchbares ⇒ Standard. */
export function parseAlertTypeConfig(raw: unknown): AlertTypeConfig {
  const obj = record(raw);
  const config: AlertTypeConfig = { enabled: obj.enabled !== false, ...parseVariant(obj) };
  const stored = record(obj.tiers);
  for (const tier of ALERT_TIERS) {
    if (typeof stored[tier] !== "object" || stored[tier] === null) continue;
    config.tiers = { ...config.tiers, [tier]: parseVariant(record(stored[tier])) };
  }
  return config;
}

/** Stufe eines Ereignisses; Prime zählt als Stufe 1, Unbekanntes ist keine Stufe. */
export function alertTier(value: unknown): AlertTier | null {
  if (typeof value !== "string") return null;
  if (value.toLowerCase() === "prime") return "1000";
  return (ALERT_TIERS as readonly string[]).includes(value) ? (value as AlertTier) : null;
}

/** Anzeigename der Stufe: „1000“ ⇒ „1“. Unbekannte Werte bleiben, wie sie sind. */
export function alertTierLabel(value: string): string {
  const tier = alertTier(value);
  return tier === null ? value : tier.slice(0, 1);
}

/** Wirksame Einstellungen für ein Ereignis: die der Stufe, sonst die der Art. */
export function resolveAlertTypeConfig(config: AlertTypeConfig, tier: unknown): AlertTypeConfig {
  const key = alertTier(tier);
  const variant = key === null ? undefined : config.tiers?.[key];
  return variant ? { ...variant, enabled: config.enabled } : config;
}

/** Alle Arten aus dem gespeicherten Wert (`alerts.types`); fehlende ⇒ Standard. */
export function parseAlertsConfig(raw: unknown): AlertsConfig {
  const obj = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const out = {} as AlertsConfig;
  for (const kind of ALERT_KINDS) out[kind] = parseAlertTypeConfig(obj[kind]);
  return out;
}

/** `{user}` & Co. ersetzen; unbekannte Platzhalter bleiben leer (nie erfunden). */
export function renderAlertTemplate(template: string, values: Record<string, string | number | undefined>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = Object.hasOwn(values, key) ? values[key] : undefined;
    return value === undefined ? "" : String(value);
  });
}

/** Ein Eintrag im Alert-Feed (Overlay-Route `alerts`, Feld `alerts`). */
export interface AlertFeedEntry {
  id: string;
  kind: AlertKind | "test";
  title: string;
  message: string;
  atMs: number;
  durationMs: number;
  /** Dateiname `<uuid>.<endung>` im Medienordner (Gateway `/api/media/…`). */
  soundFile?: string;
  /** 0–100. */
  volume?: number;
  imageFile?: string;
  /** Importierte WebM-Datei; verwendet dieselbe Gateway-Medienroute. */
  videoFile?: string;
  /** Zeigt nur das Video, ohne die Alert-Karte. */
  videoOnly?: boolean;
  /** Eigenes Design ohne Karte; fehlt = Alert-Karte. */
  layout?: Exclude<AlertLayout, "card">;
  /** Eigene Akzentfarbe der Art (Voreinstellung oder lesbares Hex); fehlt = Farbe des Themes. */
  accent?: string;
}

/**
 * Steuerung der Alert-Warteschlange, die zusammen mit dem Feed an das Overlay geht.
 * Das Overlay merkt sich die zuletzt gesehenen Werte und führt nur Änderungen aus.
 */
export interface AlertQueueControl {
  /** Wartende Alerts anhalten (der laufende wird noch zu Ende gespielt). */
  paused: boolean;
  /** Alle Feed-Einträge mit `atMs` bis einschließlich diesem Wert verwerfen (inkl. laufendem). 0 = nichts. */
  clearBeforeMs: number;
  /** Zähler: Erhöhung überspringt nur den gerade laufenden Alert. */
  skipTick: number;
}

export const DEFAULT_ALERT_QUEUE_CONTROL: AlertQueueControl = { paused: false, clearBeforeMs: 0, skipTick: 0 };

/**
 * Dateiname einer Medienordner-Datei für `/api/media/{datei}` — nur das
 * Import-Muster `<uuid>.<endung>`, sonst null (der Gateway liefert nichts
 * anderes aus).
 */
export function mediaFileName(path: string): string | null {
  const name = path.split(/[\\/]/).pop() ?? "";
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{2,5}$/.test(name) ? name : null;
}
