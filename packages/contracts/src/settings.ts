/**
 * Zentrale Settings-Registry (§10: Settings-Schlüssel zentral verwalten)
 * und aggregierte App-Settings.
 */

/** Zentrale Registrierung aller Settings-Schlüssel je Domäne (§10). */
export const SETTINGS_KEYS = {
  appearance: ["appearance.theme", "appearance.accent", "appearance.language", "appearance.fontSize", "appearance.reducedMotion", "appearance.glassLevel", "appearance.cactusMotion", "appearance.cactusCursor"],
  audio: ["audio.outputDeviceId", "audio.monitoringEnabled", "audio.obsRoutingEnabled", "audio.previewVolume"],
  // twitch.tokenSource (16.11.2026): "device" (Gerätecode oder eigene App, Refresh
  // direkt bei Twitch) oder "twitchtokengenerator" (Refresh über den Dienst von
  // twitchtokengenerator.com, dessen App ein Client-Secret braucht).
  // twitch.tokenClientId (27.11.2026): OAuth-App, für die die gespeicherten Tokens
  // geprüft wurden — nur danach richtet sich, wohin das Refresh-Token geht.
  twitch: ["twitch.clientId", "twitch.channelName", "twitch.channelId", "twitch.enabled", "twitch.scopes", "twitch.tokenSource", "twitch.tokenClientId"],
  youtube: ["youtube.clientId", "youtube.channelId", "youtube.enabled"],
  // obs.saveReplayOnClip: bei !clip zusätzlich den OBS-Replay-Puffer speichern.
  // obs.autoStartReplayBuffer: Replay-Puffer beim Verbinden und bei !clip starten, falls er nicht läuft.
  // obs.replayOnClipMinRole (27.11.2026): Mindestrolle, die über !clip lokal speichern darf (Standard: moderator).
  obs: ["obs.host", "obs.port", "obs.enabled", "obs.saveReplayOnClip", "obs.autoStartReplayBuffer", "obs.replayOnClipMinRole"],
  tts: ["tts.settings"],
  // security.plaintextAcknowledged: Wer ohne App-Passwort weitermacht, bestätigt ausdrücklich, dass Zugangsdaten dann
  // unverschlüsselt auf diesem Rechner liegen (Audit 04). Nur der Assistent und der Hinweis in den Einstellungen setzen ihn.
  security: ["security.enabled", "security.createdAt", "security.plaintextAcknowledged"],
  // privacy.historyRetentionDays: wie lange abgeschlossene Verlaufsdaten (TTS, Song-Wünsche, Mod-Log, Sessions) bleiben.
  // Nicht gesetzt = bisherige feste Fristen (retention.ts), es wird also nichts verkürzt.
  privacy: ["privacy.historyRetentionDays"],
  // backup.autoWeekly: einmal pro Woche beim App-Start eine Sicherung ohne Secrets anlegen (5 Stück bleiben).
  // backup.autoPaths: Pfade der automatisch angelegten Sicherungen; nur diese werden rotiert (manuelle nie).
  backup: ["backup.dir", "backup.lastCreatedAt", "backup.autoWeekly", "backup.autoPaths"],
  // chat.shortenLinks: Links in eigenen Chat-Nachrichten über is.gd kürzen (Drittanbieter, standardmäßig aus).
  chat: ["chat.shortenLinks"],
  cloud: ["cloud.baseUrl", "cloud.tenantId", "cloud.scopes", "cloud.allowInsecureLoopback", "cloud.syncEnabled", "cloud.relayEnabled"],
  dashboard: ["dashboard.layout", "dashboard.mode"],
  app: ["app.closeBehavior"],
  // commands.builtinsSeedVersion: bis zu welcher Charge die Standardbefehle angelegt wurden (1 = points/top/game/coinflip).
  // commands.builtinPolicies: Abweichungen der fest eingebauten Aktionsbefehle von ihren Standardregeln (BUILTIN_COMMAND_DEFAULTS).
  commands: ["commands.defaultCooldownSeconds", "commands.builtinsSeeded", "commands.builtinsSeedVersion", "commands.builtinPolicies"],
  moderation: ["moderation.rules", "moderation.botProtection", "moderation.escalation", "moderation.linkPermitSeconds"],
  community: [
    "community.loyalty.enabled",
    "community.loyalty.pointsPerMessage",
    "community.loyalty.shopEnabled",
    "community.loyalty.shop",
    "community.goals",
    "community.subathon",
  ],
  // allowExplicit ist hier bewusst NICHT registriert: eine Durchsetzung braucht
  // ein Altersmerkmal, und das liefert nur die YouTube-Data-API mit Key
  // (oEmbed kennt kein contentRating, src/services/songrequests/lookup.ts).
  // Ein Schalter ohne Wirkung wäre eine vorgetäuschte Sicherheit (§06) —
  // Entscheidung 13.11.: Schlüssel entfernen, statt ihn blind mitlaufen zu lassen.
  // (Legacy-Zeilen in der settings-Tabelle bleiben liegen und werden nur nicht mehr gelesen.)
  songrequests: [
    "songrequests.enabled",
    "songrequests.maxQueueLength",
    "songrequests.approvalRequired",
    "songrequests.volume",
    "songrequests.playbackTarget",
    "songrequests.musicMode",
    "songrequests.lastfmUser",
    "songrequests.lastfmApiKey",
  ],
  devices: ["devices.deck.integration", "devices.deck.enabled", "devices.deck.nudgeDismissed", "devices.keylight.host", "devices.keylight.port", "devices.keylight.lights", "devices.remote.sound", "devices.remote.clipMarker", "devices.remote.bindHost"],
  discord: ["discord.webhookEnabled", "discord.events"],
  kofi: ["kofi.enabled", "kofi.overlayUrl"],
  // soundboard.volume (Redesign v3): Gesamtlautstärke 0–1 der Soundboard-Wiedergabe in der App.
  soundboard: ["soundboard.volume"],
  // alerts.types (16.11.2026): Einstellungen je Alert-Art (contracts/alerts.ts).
  alerts: ["alerts.types"],
  wizard: ["wizard.completed", "wizard.lastStep", "wizard.progress"],
} as const;

/** Wählbare Aufbewahrungsdauer für abgeschlossene Verlaufsdaten, in Tagen. */
export const HISTORY_RETENTION_DAYS = [30, 90, 180] as const;
export type HistoryRetentionDays = (typeof HISTORY_RETENTION_DAYS)[number];

export function isHistoryRetentionDays(value: unknown): value is HistoryRetentionDays {
  return (HISTORY_RETENTION_DAYS as readonly unknown[]).includes(value);
}

export type SettingsDomain = keyof typeof SETTINGS_KEYS;

export type SettingsKey = (typeof SETTINGS_KEYS)[SettingsDomain][number];

export type SettingsValue = string | number | boolean | null | Record<string, unknown> | unknown[];

const ALL_KEYS: readonly string[] = Object.values(SETTINGS_KEYS).flat();

export function isRegisteredSettingsKey(key: string): key is SettingsKey {
  return ALL_KEYS.includes(key);
}

export type ThemeMode = "light" | "dark" | "system";
export type AccentId = "mint" | "rosa" | "blau" | "gelb" | "lila";
export type LanguageId = "de" | "en";

export const ACCENT_IDS: AccentId[] = ["mint", "rosa", "blau", "gelb", "lila"];
export const GLASS_LEVELS = ["off", "soft", "frosted"] as const;
export type GlassLevel = (typeof GLASS_LEVELS)[number];

export function isGlassLevel(value: unknown): value is GlassLevel {
  return GLASS_LEVELS.some((level) => level === value);
}

export interface AppearanceSettings {
  theme: ThemeMode;
  accent: AccentId;
  language: LanguageId;
  /** Prozent-Skalierung; Metadaten bleiben ≥ 12px, Bedientexte ≥ 14px (§08). */
  fontSize: number;
  reducedMotion: boolean;
  glassLevel: GlassLevel;
  cactusMotion: boolean;
  cactusCursor: boolean;
}

export interface AudioSettings {
  outputDeviceId?: string;
  /** OBS-Monitoring ist unabhängig von der Ausgabe an Stream/Aufnahme (§14). */
  monitoringEnabled: boolean;
  obsRoutingEnabled: boolean;
  previewVolume: number;
}

export const DASHBOARD_WIDGET_KINDS = [
  "connection-status",
  "chat",
  "song-queue",
  "session-info",
  "alerts-preview",
  "goals",
  "activity-feed",
  "soundboard-quick",
  "obs-stats",
  "system-load",
  "hype-train",
  "session-kpi",
  "stream-info",
  "quick-actions",
  "live-queues",
  "chat-moderation",
  "automod-queue",
  "shoutout-raid",
  "keylight",
  "creator-shortcuts",
] as const;

export type DashboardWidgetKind = (typeof DASHBOARD_WIDGET_KINDS)[number];

export const DASHBOARD_MODES = ["default", "live", "setup", "moderation", "end"] as const;
export type DashboardMode = (typeof DASHBOARD_MODES)[number];

export interface DashboardWidget {
  id: string;
  kind: DashboardWidgetKind;
  x: number;
  y: number;
  w: number;
  h: number;
  config?: Record<string, unknown>;
}

/**
 * Verhalten des Fenster-Schließens (Welle 12, Key „app.closeBehavior").
 *
 * V2 fragt bei jedem Schließen; „ask" bleibt deshalb der Default. „tray" und
 * „quit" sind nur Erinnerungen an eine bewusste Entscheidung — bei ungespeicherten
 * Einstellungen wird trotzdem nachgefragt (§06/§176: ein Schließen darf den
 * Entwurf nicht still verlieren lassen).
 */
export type CloseBehavior = "ask" | "tray" | "quit";

export const CLOSE_BEHAVIORS: CloseBehavior[] = ["ask", "tray", "quit"];

export const DEFAULT_CLOSE_BEHAVIOR: CloseBehavior = "ask";

export function isCloseBehavior(value: unknown): value is CloseBehavior {
  return typeof value === "string" && (CLOSE_BEHAVIORS as string[]).includes(value);
}

/** Aggregierte, typisierte App-Settings (Zugriff läuft trotzdem über die Key-Registry). */
export interface AppSettings {
  appearance: AppearanceSettings;
  audio: AudioSettings;
  dashboard: { layout: DashboardWidget[] };
}

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  theme: "system",
  accent: "mint",
  language: "de",
  fontSize: 100,
  reducedMotion: false,
  glassLevel: "off",
  cactusMotion: true,
  cactusCursor: true,
};

export const DEFAULT_AUDIO: AudioSettings = {
  monitoringEnabled: false,
  obsRoutingEnabled: false,
  previewVolume: 0.8,
};

/**
 * Song-Wünsche (§16, BigPrompt §3.5). Wie die bestehenden Keys dieser Domäne
 * gehören diese Werte NICHT zu AppSettings/composeAppSettings — sie werden roh
 * über settingsRepo gelesen (Muster: song-requests-section.tsx, use-songrequests).
 */
export interface SongRequestsSettings {
  /** Chat-Trigger !sr an/aus; false ⇒ kein Auto-Start, keine Aufnahme. */
  enabled: boolean;
  /**
   * Grenze für `queued + awaiting_approval` zusammen. Der gerade spielende
   * Titel zählt bewusst NICHT mit — genau das hatte Review R04 an V2 beanstandet
   * (rebuild/20-REVIEW-BERICHT.md R04, klargestellt in rebuild/08-MUSIK-SONGREQUESTS.md).
   */
  maxQueueLength: number;
  /** true ⇒ neue Wünsche landen in `awaiting_approval` statt `queued`. */
  approvalRequired: boolean;
  /** Lautstärke des Song-Players, YouTube-IFrame-Skala 0–100. */
  volume: number;
  /**
   * Wo der Song-Player spielt (16.11.2026): `obs` = eigene OBS-Browserquelle
   * (Route `music`, eigene Audiospur, z. B. ohne VOD), `app` = im App-Fenster.
   */
  playbackTarget: SongRequestPlaybackTarget;
}

export const SONGREQUEST_PLAYBACK_TARGETS = ["obs", "app"] as const;
export type SongRequestPlaybackTarget = (typeof SONGREQUEST_PLAYBACK_TARGETS)[number];
export const DEFAULT_SONGREQUEST_PLAYBACK_TARGET: SongRequestPlaybackTarget = "obs";

/** Gespeicherter Wert → Wiedergabeziel; Unbekanntes ⇒ Default (OBS-Quelle). */
export function parseSongRequestPlaybackTarget(value: unknown): SongRequestPlaybackTarget {
  return value === "app" || value === "obs" ? value : DEFAULT_SONGREQUEST_PLAYBACK_TARGET;
}

export const SONGREQUEST_QUEUE_LIMIT_MIN = 1;
export const SONGREQUEST_QUEUE_LIMIT_MAX = 50;
/** V2-Grenze: 20 (rebuild/08-MUSIK-SONGREQUESTS.md, Abschnitt „Exakte Regeln"). */
export const DEFAULT_SONGREQUEST_QUEUE_LIMIT = 20;

export const SONGREQUEST_VOLUME_MIN = 0;
export const SONGREQUEST_VOLUME_MAX = 100;
export const DEFAULT_SONGREQUEST_VOLUME = 80;

export const DEFAULT_SONGREQUESTS: SongRequestsSettings = {
  enabled: false,
  maxQueueLength: DEFAULT_SONGREQUEST_QUEUE_LIMIT,
  approvalRequired: false,
  volume: DEFAULT_SONGREQUEST_VOLUME,
  playbackTarget: DEFAULT_SONGREQUEST_PLAYBACK_TARGET,
};

/** Ganzzahl-Grenze für die Warteschlange; unbrauchbare Werte ⇒ Default. */
export function clampSongRequestQueueLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_SONGREQUEST_QUEUE_LIMIT;
  return Math.min(SONGREQUEST_QUEUE_LIMIT_MAX, Math.max(SONGREQUEST_QUEUE_LIMIT_MIN, Math.floor(value)));
}

/** YouTube-IFrame-Lautstärke 0–100; unbrauchbare Werte ⇒ Default. */
export function clampSongRequestVolume(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_SONGREQUEST_VOLUME;
  return Math.min(SONGREQUEST_VOLUME_MAX, Math.max(SONGREQUEST_VOLUME_MIN, Math.round(value)));
}
