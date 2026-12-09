/**
 * Befehls- und Timer-Vertrag (§12).
 *
 * Feldbedeutungen und Einheiten entsprechen dem Referenz-Contract-Modell:
 * id, name, response, count, enabled, userLevel + Timer-Felder.
 * Desktop und Server nutzen dieselben Verträge — keine unabhängigen Varianten.
 */

import type { ChatRole } from "./chat";

/** Mindestrolle für die Ausführung. Alias erben die Policy ihres Hauptbefehls (§12). */
export type UserLevel = ChatRole;

export interface Command {
  id: string;
  /** Name ohne führendes "!" (z. B. "discord"). */
  name: string;
  response: string;
  /** Erfolgreiche Versand-Commits. Retries dürfen NICHT doppelt erhöhen (§12). */
  count: number;
  enabled: boolean;
  userLevel: UserLevel;
  /** Cooldown in Sekunden pro Nutzer (0 = keiner). */
  cooldownSeconds?: number;
  /** 'builtin' = integriert, 'custom' = benutzerdefiniert, 'imported' = importiert (§12). */
  origin: "builtin" | "custom" | "imported";
  createdAtMs?: number;
  updatedAtMs?: number;
}

/** Timer-Erweiterung — Einheiten: Minuten, außer timerLastRunAt (Epoch-ms). */
export interface CommandTimerFields {
  timerEnabled: boolean;
  timerIntervalMinutes: number;
  timerInitialDelayMinutes: number;
  /** Mindestanzahl Chat-Nachrichten seit letztem Lauf, sonst kein Timer-Fire (§12). */
  timerMinChatMessages: number;
  timerOnlyWhenLive: boolean;
  /** Zusätzliche zufällige Verzögerung 0..n Minuten (rng wird in core injiziert). */
  timerRandomDelayMinutes: number;
  /** Epoch-ms des letzten COMMITTIERTEN Laufs (nicht des Versuchs!). */
  timerLastRunAt: number | null;
}

export type CommandWithTimer = Command & CommandTimerFields;

export interface CommandAlias {
  id: string;
  /** Alias-Name ohne führendes "!". */
  alias: string;
  commandId: string;
}

/** Import/Export-DTO (§12: integrierte, benutzerdefinierte und importierte Befehle trennen). */
export interface CommandImportExport {
  version: 1;
  exportedAt: string;
  commands: CommandWithTimer[];
  aliases: CommandAlias[];
}

/** Obere Cooldown-Grenze in Sekunden (§12 / V2-Parität 0–3600 s). */
export const MAX_COMMAND_COOLDOWN_SECONDS = 3600;

export const BUILTIN_TTS_COMMANDS = ["tts", "speak", "say"] as const;

/**
 * Einstellbare Regeln der fest eingebauten Aktionsbefehle (Prototyp: „Integrierte Chat-Befehle“).
 *
 * Die zwölf Befehle sind im Chat-Ablauf einprogrammiert (nicht in der Befehlsliste). `!tts` und `!sr`
 * gehören nicht dazu: ihre Berechtigung und ihr Cooldown stehen in den TTS- bzw. Song-Wunsch-Einstellungen.
 * Die Standardwerte entsprechen exakt dem Verhalten vor der Einstellbarkeit: Wer nichts ändert, merkt nichts.
 */
export const BUILTIN_COMMAND_KEYS = [
  "watchtime",
  "roulette",
  "duell",
  "accept",
  "redeem",
  "vote",
  "clip",
  "shoutout",
  "marker",
  "replay",
  "raid",
  "unraid",
  "quote",
  "permit",
] as const;

export type BuiltinCommandKey = (typeof BUILTIN_COMMAND_KEYS)[number];

export interface BuiltinCommandPolicy {
  enabled: boolean;
  /** Mindestrolle; gleiche Rollen-Hierarchie wie bei eigenen Befehlen (§12). */
  userLevel: UserLevel;
  /** Cooldown pro Zuschauer in Sekunden, 0 = keiner. */
  cooldownSeconds: number;
}

export const BUILTIN_COMMAND_DEFAULTS: Readonly<Record<BuiltinCommandKey, BuiltinCommandPolicy>> = {
  watchtime: { enabled: true, userLevel: "everyone", cooldownSeconds: 10 },
  roulette: { enabled: true, userLevel: "everyone", cooldownSeconds: 10 },
  duell: { enabled: true, userLevel: "everyone", cooldownSeconds: 10 },
  accept: { enabled: true, userLevel: "everyone", cooldownSeconds: 0 },
  redeem: { enabled: true, userLevel: "everyone", cooldownSeconds: 10 },
  vote: { enabled: true, userLevel: "everyone", cooldownSeconds: 5 },
  clip: { enabled: true, userLevel: "everyone", cooldownSeconds: 30 },
  shoutout: { enabled: true, userLevel: "moderator", cooldownSeconds: 0 },
  marker: { enabled: true, userLevel: "moderator", cooldownSeconds: 0 },
  replay: { enabled: true, userLevel: "moderator", cooldownSeconds: 0 },
  raid: { enabled: true, userLevel: "moderator", cooldownSeconds: 0 },
  unraid: { enabled: true, userLevel: "moderator", cooldownSeconds: 0 },
  quote: { enabled: true, userLevel: "everyone", cooldownSeconds: 5 },
  permit: { enabled: true, userLevel: "moderator", cooldownSeconds: 0 },
};

/** Eingabename im Chat (ohne „!“, kleingeschrieben) → Regel-Schlüssel. Aliase teilen die Regel ihres Hauptbefehls. */
export const BUILTIN_COMMAND_TRIGGERS: Readonly<Record<string, BuiltinCommandKey>> = {
  watchtime: "watchtime",
  wt: "watchtime",
  roulette: "roulette",
  duell: "duell",
  duel: "duell",
  accept: "accept",
  redeem: "redeem",
  vote: "vote",
  clip: "clip",
  so: "shoutout",
  shoutout: "shoutout",
  marker: "marker",
  kapitel: "marker",
  chapter: "marker",
  replay: "replay",
  var: "replay",
  raid: "raid",
  unraid: "unraid",
  quote: "quote",
  zitat: "quote",
  permit: "permit",
};

export const USER_LEVELS: readonly UserLevel[] = ["everyone", "subscriber", "vip", "moderator", "broadcaster"];

export function isUserLevel(value: unknown): value is UserLevel {
  return typeof value === "string" && (USER_LEVELS as readonly string[]).includes(value);
}

/**
 * Gespeicherte Abweichungen + Standardwerte → vollständige, gültige Regeln. Unbekannte Schlüssel, falsche
 * Typen und Werte außerhalb des Bereichs fallen je Feld auf den Standard zurück (nie ein Wurf, nie ein
 * halb gültiger Zustand).
 */
export function resolveBuiltinPolicies(stored: unknown): Record<BuiltinCommandKey, BuiltinCommandPolicy> {
  const source = typeof stored === "object" && stored !== null && !Array.isArray(stored)
    ? (stored as Record<string, unknown>)
    : {};
  const out = {} as Record<BuiltinCommandKey, BuiltinCommandPolicy>;
  for (const key of BUILTIN_COMMAND_KEYS) {
    const base = BUILTIN_COMMAND_DEFAULTS[key];
    const raw = source[key];
    const entry = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const level = entry.userLevel;
    const cooldown = entry.cooldownSeconds;
    out[key] = {
      enabled: typeof entry.enabled === "boolean" ? entry.enabled : base.enabled,
      userLevel: typeof level === "string" && (USER_LEVELS as readonly string[]).includes(level) ? (level as UserLevel) : base.userLevel,
      cooldownSeconds:
        typeof cooldown === "number" && Number.isFinite(cooldown) && cooldown >= 0 && cooldown <= MAX_COMMAND_COOLDOWN_SECONDS
          ? Math.trunc(cooldown)
          : base.cooldownSeconds,
    };
  }
  return out;
}
