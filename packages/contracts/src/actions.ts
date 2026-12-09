/**
 * Aktionen (Automations-Baukasten, Version 1): Auslöser → Bedingungen → Schritte.
 *
 * Bewusst klein und ohne Code: eine feste Auswahl an Auslösern und Schritten, geprüfte Grenzen.
 * `parseAction` ist die einzige Stelle, die gespeicherte oder eingegebene Aktionen in einen gültigen
 * Zustand bringt: Zahlen werden geklemmt, Texte gekürzt, alles Unbrauchbare wirft einen Fehler
 * (ein defekter Eintrag wird nie stillschweigend als „leer“ gelesen).
 */

import { ALERT_KINDS, type AlertKind } from "./alerts";
import type { UserLevel } from "./commands";

export const ACTION_LIMITS = {
  maxActions: 50,
  maxSteps: 12,
  nameLength: 60,
  textLength: 400,
  sceneLength: 128,
  waitSecondsPerStep: 30,
  waitSecondsTotal: 60,
  counterNameLength: 24,
  maxCooldownSeconds: 86_400,
  maxTimerMinutes: 1_440,
  maxMinChatMessages: 500,
  maxBits: 1_000_000,
  maxViewers: 1_000_000,
} as const;

/** Zählernamen: klein, Ziffern, Unterstrich; so passen sie in `{counter:name}`. */
export const COUNTER_NAME_PATTERN = /^[a-z0-9_]{1,24}$/;

export const ACTION_EVENT_KINDS = [
  "follow",
  "sub",
  "resub",
  "gift",
  "bits",
  "raid",
  "redemption",
  "stream-online",
  "stream-offline",
] as const;
export type ActionEventKind = (typeof ACTION_EVENT_KINDS)[number];

export type ActionTrigger =
  /** Chat-Befehl `!name`; der Rest der Nachricht steht als `{text}` zur Verfügung. */
  | { kind: "command"; name: string }
  /** Twitch-Ereignis; `minAmount` gilt für Bits (Mindestmenge) und Raids (Mindest-Zuschauer), `rewardTitle` für Belohnungen. */
  | { kind: "event"; event: ActionEventKind; minAmount?: number; rewardTitle?: string }
  /** Alle `everyMinutes` Minuten; optional nur bei genug Chat-Aktivität und nur live. */
  | { kind: "timer"; everyMinutes: number; minChatMessages: number; onlyWhenLive: boolean }
  /** Nur von Hand: Test-Knopf oder Stream Deck. */
  | { kind: "manual" };

export const ACTION_TRIGGER_KINDS = ["command", "event", "timer", "manual"] as const;
export type ActionTriggerKind = (typeof ACTION_TRIGGER_KINDS)[number];

export interface ActionConditions {
  /** Nur für Chat-Befehle: wer den Befehl auslösen darf. */
  userLevel: UserLevel;
  onlyWhenLive: boolean;
  /** 1–100: Wahrscheinlichkeit, dass die Aktion läuft. */
  chancePercent: number;
  /** Sekunden, bis derselbe Zuschauer die Aktion erneut auslösen darf (0 = keine). */
  cooldownUserSeconds: number;
  /** Sekunden, bis die Aktion für alle erneut laufen darf (0 = keine). */
  cooldownGlobalSeconds: number;
}

export const COUNTER_OPS = ["add", "subtract", "set", "reset"] as const;
export type CounterOp = (typeof COUNTER_OPS)[number];

export type ActionStep =
  | { type: "chat"; text: string }
  | { type: "sound"; soundId: string }
  | { type: "alert"; alertKind: AlertKind; title: string; message: string }
  | { type: "obs-scene"; scene: string }
  | { type: "tts"; text: string }
  | { type: "counter"; name: string; op: CounterOp; value: number }
  | { type: "wait"; seconds: number }
  | { type: "discord"; text: string };

export const ACTION_STEP_TYPES = ["chat", "sound", "alert", "obs-scene", "tts", "counter", "wait", "discord"] as const;
export type ActionStepType = (typeof ACTION_STEP_TYPES)[number];

export interface ActionDefinition {
  id: string;
  name: string;
  enabled: boolean;
  trigger: ActionTrigger;
  conditions: ActionConditions;
  steps: ActionStep[];
  runCount: number;
  lastRunAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
}

/** Eingabe von Hand (ohne Laufzeit-Felder). */
export type ActionDraft = Pick<ActionDefinition, "name" | "enabled" | "trigger" | "conditions" | "steps">;

export const DEFAULT_ACTION_CONDITIONS: ActionConditions = {
  userLevel: "everyone",
  onlyWhenLive: false,
  chancePercent: 100,
  cooldownUserSeconds: 0,
  cooldownGlobalSeconds: 0,
};

/** Chat-Befehlsname: klein, ohne „!“, Buchstaben/Ziffern/Unterstrich/Bindestrich. */
export const ACTION_COMMAND_NAME_PATTERN = /^[a-z0-9äöüß_-]{1,32}$/;

const USER_LEVELS: readonly UserLevel[] = ["everyone", "subscriber", "vip", "moderator", "broadcaster"];

function fail(path: string, reason: string): never {
  throw new Error(`action ${path}: ${reason}`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function requiredText(value: unknown, max: number, path: string): string {
  const out = text(value, max).trim();
  if (out === "") fail(path, "must not be empty");
  return out;
}

function parseTrigger(raw: unknown): ActionTrigger {
  if (!isObject(raw)) fail("trigger", "is missing");
  switch (raw.kind) {
    case "command": {
      const name = text(raw.name, 40).trim().replace(/^!+/, "").toLowerCase();
      if (!ACTION_COMMAND_NAME_PATTERN.test(name)) fail("trigger.name", "is not a valid command name");
      return { kind: "command", name };
    }
    case "event": {
      const event = ACTION_EVENT_KINDS.find((k) => k === raw.event);
      if (event === undefined) fail("trigger.event", "is unknown");
      const out: Extract<ActionTrigger, { kind: "event" }> = { kind: "event", event };
      if (event === "bits" || event === "raid") {
        const max = event === "bits" ? ACTION_LIMITS.maxBits : ACTION_LIMITS.maxViewers;
        const minAmount = clampInt(raw.minAmount, 0, max, 0);
        if (minAmount > 0) out.minAmount = minAmount;
      }
      if (event === "redemption") {
        const rewardTitle = text(raw.rewardTitle, 100).trim();
        if (rewardTitle !== "") out.rewardTitle = rewardTitle;
      }
      return out;
    }
    case "timer":
      return {
        kind: "timer",
        everyMinutes: clampInt(raw.everyMinutes, 1, ACTION_LIMITS.maxTimerMinutes, 30),
        minChatMessages: clampInt(raw.minChatMessages, 0, ACTION_LIMITS.maxMinChatMessages, 0),
        onlyWhenLive: raw.onlyWhenLive !== false,
      };
    case "manual":
      return { kind: "manual" };
    default:
      return fail("trigger.kind", "is unknown");
  }
}

function parseConditions(raw: unknown): ActionConditions {
  const o = isObject(raw) ? raw : {};
  const level = USER_LEVELS.find((l) => l === o.userLevel) ?? DEFAULT_ACTION_CONDITIONS.userLevel;
  return {
    userLevel: level,
    onlyWhenLive: o.onlyWhenLive === true,
    chancePercent: clampInt(o.chancePercent, 1, 100, 100),
    cooldownUserSeconds: clampInt(o.cooldownUserSeconds, 0, ACTION_LIMITS.maxCooldownSeconds, 0),
    cooldownGlobalSeconds: clampInt(o.cooldownGlobalSeconds, 0, ACTION_LIMITS.maxCooldownSeconds, 0),
  };
}

function parseStep(raw: unknown, index: number): ActionStep {
  const path = `steps[${index}]`;
  if (!isObject(raw)) fail(path, "is not an object");
  switch (raw.type) {
    case "chat":
      return { type: "chat", text: requiredText(raw.text, ACTION_LIMITS.textLength, `${path}.text`) };
    case "sound":
      return { type: "sound", soundId: requiredText(raw.soundId, 80, `${path}.soundId`) };
    case "alert": {
      const alertKind = ALERT_KINDS.find((k) => k === raw.alertKind);
      if (alertKind === undefined) fail(`${path}.alertKind`, "is unknown");
      return {
        type: "alert",
        alertKind,
        title: requiredText(raw.title, 80, `${path}.title`),
        message: text(raw.message, ACTION_LIMITS.textLength).trim(),
      };
    }
    case "obs-scene":
      return { type: "obs-scene", scene: requiredText(raw.scene, ACTION_LIMITS.sceneLength, `${path}.scene`) };
    case "tts":
      return { type: "tts", text: requiredText(raw.text, ACTION_LIMITS.textLength, `${path}.text`) };
    case "counter": {
      const name = text(raw.name, 40).trim().toLowerCase();
      if (!COUNTER_NAME_PATTERN.test(name)) fail(`${path}.name`, "is not a valid counter name");
      const op = COUNTER_OPS.find((o) => o === raw.op);
      if (op === undefined) fail(`${path}.op`, "is unknown");
      return { type: "counter", name, op, value: op === "reset" ? 0 : clampInt(raw.value, -1_000_000, 1_000_000, 1) };
    }
    case "wait":
      return { type: "wait", seconds: clampInt(raw.seconds, 1, ACTION_LIMITS.waitSecondsPerStep, 1) };
    case "discord":
      return { type: "discord", text: requiredText(raw.text, ACTION_LIMITS.textLength, `${path}.text`) };
    default:
      return fail(`${path}.type`, "is unknown");
  }
}

/** Auslöser, Bedingungen und Schritte einer Eingabe prüfen und in gültige Form bringen (wirft bei Unbrauchbarem). */
export function parseActionDraft(raw: unknown): ActionDraft {
  if (!isObject(raw)) fail("", "is not an object");
  const name = requiredText(raw.name, ACTION_LIMITS.nameLength, "name");
  const stepsRaw = Array.isArray(raw.steps) ? raw.steps : fail("steps", "must be a list");
  if (stepsRaw.length === 0) fail("steps", "needs at least one step");
  if (stepsRaw.length > ACTION_LIMITS.maxSteps) fail("steps", `has more than ${ACTION_LIMITS.maxSteps} steps`);
  const steps = stepsRaw.map(parseStep);
  const waited = steps.reduce((sum, s) => sum + (s.type === "wait" ? s.seconds : 0), 0);
  if (waited > ACTION_LIMITS.waitSecondsTotal) fail("steps", `waits longer than ${ACTION_LIMITS.waitSecondsTotal} seconds in total`);
  return {
    name,
    enabled: raw.enabled !== false,
    trigger: parseTrigger(raw.trigger),
    conditions: parseConditions(raw.conditions),
    steps,
  };
}

/** Gespeicherte Aktion (inkl. Laufzeit-Felder) lesen; wirft bei defektem Aufbau. */
export function parseAction(raw: unknown): ActionDefinition {
  const draft = parseActionDraft(raw);
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === "string" && o.id !== "" ? o.id : fail("id", "is missing");
  return {
    ...draft,
    id,
    runCount: clampInt(o.runCount, 0, Number.MAX_SAFE_INTEGER, 0),
    lastRunAtMs: typeof o.lastRunAtMs === "number" && Number.isFinite(o.lastRunAtMs) ? o.lastRunAtMs : null,
    createdAtMs: clampInt(o.createdAtMs, 0, Number.MAX_SAFE_INTEGER, 0),
    updatedAtMs: clampInt(o.updatedAtMs, 0, Number.MAX_SAFE_INTEGER, 0),
  };
}
