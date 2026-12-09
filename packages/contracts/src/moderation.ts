/**
 * Moderations-Vertrag (§12).
 *
 * WICHTIG: Die Auswertung in @cactus/core liefert Empfehlungen. Die Anzeige einer
 * lokalen Regel ist KEINE Garantie, dass ein externer Eingriff erfolgreich war (§12).
 */

import type { ChatRole } from "./chat";

export type ModRuleKind = "caps" | "links" | "blacklist" | "whitelist" | "repeat" | "emotes" | "symbols" | "length";

export interface CapsRuleParams {
  /** 0..100 — Anteil Großbuchstaben, ab dem die Regel greift. */
  maxCapsPercent: number;
  /** Aufeinanderfolgende Großbuchstaben als zweite Schwelle. */
  maxConsecutiveCaps: number;
  /** Mindestlänge, unter der Caps-Prüfung nicht greift. */
  minTextLength: number;
}

export interface LinksRuleParams {
  /** Domains, die trotz Blacklist erlaubt sind (Whitelist schlägt Blacklist). */
  allowList: string[];
  /** Explizit blockierte Domains. */
  blockList: string[];
  /** Links komplett blockieren (außer allowList). */
  blockAllLinks: boolean;
}

export interface TermListRuleParams {
  /** Wortgrenzen-Matching, case-insensitive (§12). */
  terms: string[];
}

/** Dieselbe (oder fast dieselbe) Nachricht eines Zuschauers mehrfach in kurzer Zeit. */
export interface RepeatRuleParams {
  /** Ab dieser Zahl gleicher Nachrichten im Zeitfenster (die neue eingerechnet) greift die Regel. */
  maxRepeats: number;
  /** Zeitfenster in Sekunden. */
  windowSeconds: number;
}

/** Zu viele Twitch-Emotes in einer Nachricht (Drittanbieter-Emotes zählen nicht, sie sind nur Text). */
export interface EmotesRuleParams {
  maxEmotes: number;
}

/** Zu hoher Anteil an Sonderzeichen (Zalgo, ASCII-Kunst, Symbolreihen). */
export interface SymbolsRuleParams {
  /** 10..100 — Anteil Sonderzeichen an der Nachricht, ab dem die Regel greift. */
  maxSymbolPercent: number;
  /** Mindestlänge, unter der die Prüfung nicht greift. */
  minTextLength: number;
}

/** Zu lange Nachricht. */
export interface LengthRuleParams {
  maxLength: number;
}

export type ModRuleParams =
  | CapsRuleParams
  | LinksRuleParams
  | TermListRuleParams
  | RepeatRuleParams
  | EmotesRuleParams
  | SymbolsRuleParams
  | LengthRuleParams;

/**
 * Eskalationsleiter: Wiederholungstäter bekommen mit jedem Verstoß innerhalb der Frist eine schärfere Maßnahme.
 * Schritt 1 gilt beim ersten Verstoß, Schritt 2 beim zweiten usw.; nach dem letzten Schritt bleibt es dabei.
 * Eine Regel mit schärferer Aktion (z. B. Ban) wird nie abgeschwächt.
 */
export interface EscalationStep {
  action: ModActionKind;
  /** Nur bei action === "timeout". */
  timeoutSeconds?: number;
}

export interface EscalationConfig {
  enabled: boolean;
  /** Nach so vielen Minuten ohne Verstoß beginnt ein Zuschauer wieder bei Schritt 1. */
  resetMinutes: number;
  steps: EscalationStep[];
}

/** Standardleiter: Nachricht löschen, 1 Minute, 10 Minuten, 1 Stunde. */
export const DEFAULT_ESCALATION: EscalationConfig = {
  enabled: false,
  resetMinutes: 30,
  steps: [
    { action: "delete" },
    { action: "timeout", timeoutSeconds: 60 },
    { action: "timeout", timeoutSeconds: 600 },
    { action: "timeout", timeoutSeconds: 3600 },
  ],
};

/** Wie viele Sekunden `!permit` Links für einen Zuschauer freigibt. */
export const DEFAULT_LINK_PERMIT_SECONDS = 60;

export interface ModRule {
  id: string;
  kind: ModRuleKind;
  enabled: boolean;
  params: ModRuleParams;
  /** Aktion bei Verstoß. */
  action: ModActionKind;
  /** Timeout-Dauer in Sekunden (nur bei action === "timeout"). */
  timeoutSeconds?: number;
}

export type ModActionKind = "delete" | "timeout" | "ban";

export interface BotProtectionConfig {
  enabled: boolean;
  windowSeconds: number;
  minUniqueUsers: number;
  action: ModActionKind;
  timeoutSeconds: number;
  /** Maximum Twitch account age in days (1–365). Unset or 0 leaves age unrestricted. */
  maxAccountAgeDays?: number;
  /** Minimum normalized text similarity (50–100%). Unset or 100 requires exact text. */
  minTextSimilarityPercent?: number;
}

/** Fachkontext für die Regel-Auswertung — Rollen aus bestätigten Providerdaten. */
export interface ModerationContext {
  messageId: string;
  userId: string;
  displayName: string;
  roles: ChatRole[];
  channelId: string;
  provider: "twitch" | "youtube";
  text: string;
  /**
   * Der Text ohne Platzhalter, die Twitch selbst einsetzt („[Titel]“ eines GIFs); nur gesetzt, wenn es solche gibt.
   * Großbuchstaben, Sonderzeichen, Länge, Links und Bot-Schwärme bewerten das Getippte.
   */
  typedText?: string;
  /** Anzahl Twitch-Emotes der Nachricht (aus dem IRC-Tag), falls bekannt. */
  emoteCount?: number;
  /** Frühere eigene Nachrichten dieses Zuschauers (neueste zuletzt), vom Aufrufer geliefert; die neue ist nicht dabei. */
  recentOwnMessages?: ReadonlyArray<{ text: string; atMs: number }>;
  /** Zeitpunkt der Auswertung (ms); fehlt er, zählt `Date.now()`. */
  nowMs?: number;
  /** Ein Moderator hat diesem Zuschauer per `!permit` Links freigegeben. */
  linkPermitted?: boolean;
}

export interface ModViolation {
  ruleId: string;
  kind: ModRuleKind;
  /** Nutzerverständliche, nachvollziehbare Begründung (§04: nachvollziehbare Fehler). */
  reason: string;
  action: ModActionKind;
  timeoutSeconds?: number;
}

/** Ergebnis einer versuchten Provider-Moderationsaktion (Erfolg ist nicht garantiert). */
export interface ModActionResult {
  success: boolean;
  action: ModActionKind;
  targetUserId: string;
  /** Fehlergrund bei success === false, z. B. fehlende Rechte. */
  error?: string;
  retryable?: boolean;
}

/**
 * Verlaufseintrag (`mod_log`) — 1:1 das Schema aus Migration 001.
 * Liegt hier statt im Service (Befund 11.11.): Migration 001 erklärt contracts
 * zur Schema-Quelle, ein nur im Service definierter Typ konnte unbemerkt von
 * Tabelle und Server-Edition abweichen.
 */
export interface ModLogEntry {
  id: string;
  atMs: number;
  displayName: string;
  action: ModActionKind;
  success: boolean;
  error?: string;
}

/** Kategorien der AutoMod-Einstellungen und der zurückgehaltenen Nachrichten (Twitch). */
export const AUTOMOD_CATEGORIES = [
  "aggression", "bullying", "disability", "misogyny", "race_ethnicity_or_religion",
  "sex_based_terms", "sexuality_sex_or_gender", "swearing",
] as const;
