/**
 * Aktionen (Automations-Baukasten): reine Entscheidungen ohne Seiteneffekte.
 * Zufall und Zeit werden von außen übergeben, damit alles deterministisch testbar bleibt.
 */

import {
  COUNTER_NAME_PATTERN,
  ROLE_HIERARCHY,
  type ActionConditions,
  type ActionTrigger,
  type ChatRole,
  type TwitchEvent,
} from "@cactus/contracts";

/** Werte, die ein Auslöser für die Variablen `{user}`, `{amount}`, `{reward}` und `{text}` liefert. */
export interface ActionContext {
  user: string;
  userId: string;
  amount?: number;
  reward?: string;
  text?: string;
}

/**
 * Passt die Chat-Nachricht zu `!name`? Liefert den Rest der Nachricht (Argumente) oder null.
 * Groß-/Kleinschreibung egal; `!tod` trifft nicht `!todesstern`.
 */
export function matchCommandTrigger(message: string, name: string): { args: string } | null {
  const trimmed = message.trim();
  if (!trimmed.startsWith("!")) return null;
  const space = trimmed.search(/\s/);
  const invoked = (space === -1 ? trimmed : trimmed.slice(0, space)).slice(1).toLowerCase();
  if (invoked !== name.toLowerCase()) return null;
  return { args: space === -1 ? "" : trimmed.slice(space + 1).trim() };
}

/** Passt das Twitch-Ereignis zum Auslöser? Liefert die Variablenwerte oder null. */
export function matchEventTrigger(
  trigger: Extract<ActionTrigger, { kind: "event" }>,
  event: TwitchEvent,
): ActionContext | null {
  switch (trigger.event) {
    case "follow":
      return event.subscriptionType === "channel.follow" ? { user: event.userName, userId: event.userId } : null;
    case "sub":
      // Geschenkte Abos kommen zusätzlich als eigenes Gift-Ereignis; sie zählen hier nicht doppelt.
      return event.subscriptionType === "channel.subscribe" && !event.isGift
        ? { user: event.userName, userId: event.userId }
        : null;
    case "resub":
      return event.subscriptionType === "channel.subscription.message"
        ? { user: event.userName, userId: event.userId, amount: event.cumulativeMonths, text: event.message }
        : null;
    case "gift":
      return event.subscriptionType === "channel.subscription.gift"
        ? { user: event.isAnonymous ? "anonymous" : event.userName, userId: event.userId, amount: event.count }
        : null;
    case "bits":
      return event.subscriptionType === "channel.cheer" && event.bits >= (trigger.minAmount ?? 0)
        ? { user: event.userName, userId: event.userId, amount: event.bits, text: event.message }
        : null;
    case "raid":
      return event.subscriptionType === "channel.raid" && event.outgoing !== true && event.viewers >= (trigger.minAmount ?? 0)
        ? { user: event.fromUserName, userId: event.fromUserId, amount: event.viewers }
        : null;
    case "redemption": {
      if (event.subscriptionType !== "channel.channel_points_custom_reward_redemption.add") return null;
      const wanted = trigger.rewardTitle?.trim().toLowerCase();
      if (wanted !== undefined && wanted !== "" && event.rewardTitle.trim().toLowerCase() !== wanted) return null;
      return { user: event.userName, userId: event.userId, reward: event.rewardTitle, text: event.userInput ?? "" };
    }
    case "stream-online":
      return event.subscriptionType === "stream.online" ? { user: "", userId: "" } : null;
    case "stream-offline":
      return event.subscriptionType === "stream.offline" ? { user: "", userId: "" } : null;
  }
}

export type ActionDenyReason = "not-live" | "level" | "chance" | "cooldown-user" | "cooldown-global";

export interface ActionGateInput {
  conditions: ActionConditions;
  /** Nur bei Chat-Befehlen: Rollen des Absenders (bei Ereignissen/Timern leer lassen). */
  senderRoles?: ChatRole[];
  triggerKind: ActionTrigger["kind"];
  userId: string;
  isLive: boolean;
  nowMs: number;
  /** Zufall [0,1). */
  rng: () => number;
  lastRunByUserMs?: Record<string, number>;
  lastRunGlobalMs?: number | null;
  /** Von Hand ausgelöst (Test, Stream Deck): Rolle, Zufall und Abklingzeit gelten nicht. */
  manual?: boolean;
}

export interface ActionGateResult {
  allowed: boolean;
  reason?: ActionDenyReason;
  cooldownRemainingMs?: number;
}

export function canRunAction(input: ActionGateInput): ActionGateResult {
  const { conditions, nowMs } = input;
  if (input.manual === true) return { allowed: true };
  if (conditions.onlyWhenLive && !input.isLive) return { allowed: false, reason: "not-live" };
  if (input.triggerKind === "command") {
    const weight = (input.senderRoles ?? []).reduce((max, role) => Math.max(max, ROLE_HIERARCHY[role] ?? 0), 0);
    if (weight < (ROLE_HIERARCHY[conditions.userLevel] ?? 0)) return { allowed: false, reason: "level" };
  }
  if (conditions.chancePercent < 100 && input.rng() * 100 >= conditions.chancePercent) {
    return { allowed: false, reason: "chance" };
  }
  if (conditions.cooldownGlobalSeconds > 0 && input.lastRunGlobalMs != null) {
    const remaining = input.lastRunGlobalMs + conditions.cooldownGlobalSeconds * 1000 - nowMs;
    if (remaining > 0) return { allowed: false, reason: "cooldown-global", cooldownRemainingMs: remaining };
  }
  if (conditions.cooldownUserSeconds > 0) {
    const last = input.lastRunByUserMs?.[input.userId];
    if (last !== undefined) {
      const remaining = last + conditions.cooldownUserSeconds * 1000 - nowMs;
      if (remaining > 0) return { allowed: false, reason: "cooldown-user", cooldownRemainingMs: remaining };
    }
  }
  return { allowed: true };
}

/** Alle `{counter:name}` eines Textes (nur gültige Namen), ohne Doppelte. */
export function counterNamesIn(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(/\{counter:([^{}\s]{1,24})\}/g)) {
    const name = (match[1] ?? "").toLowerCase();
    if (COUNTER_NAME_PATTERN.test(name)) names.add(name);
  }
  return [...names];
}

/** `{counter:name}` durch den Zählerwert ersetzen; ein noch nie benutzter Zähler steht bei 0. Ungültige Namen bleiben stehen. */
export function resolveCounterPlaceholders(text: string, counters: Readonly<Record<string, number>>): string {
  return text.replace(/\{counter:([^{}\s]{1,24})\}/g, (whole, raw: string) => {
    const name = raw.toLowerCase();
    return COUNTER_NAME_PATTERN.test(name) ? String(counters[name] ?? 0) : whole;
  });
}

export interface ActionTimerContext {
  nowMs: number;
  /** Letzter Lauf dieser Aktion in dieser Sitzung; null = noch nie. */
  lastRunAtMs: number | null;
  /** Start der Sitzung bzw. Anlegezeit: die erste Ausführung kommt erst nach einem vollen Intervall. */
  anchorMs: number;
  chatMessagesSinceLastRun: number;
  isLive: boolean;
}

export function timerActionDue(
  trigger: Extract<ActionTrigger, { kind: "timer" }>,
  ctx: ActionTimerContext,
): { due: boolean; reason?: "not-live" | "interval" | "insufficient-activity" } {
  if (trigger.onlyWhenLive && !ctx.isLive) return { due: false, reason: "not-live" };
  const since = ctx.lastRunAtMs ?? ctx.anchorMs;
  if (ctx.nowMs - since < trigger.everyMinutes * 60_000) return { due: false, reason: "interval" };
  if (ctx.chatMessagesSinceLastRun < trigger.minChatMessages) return { due: false, reason: "insufficient-activity" };
  return { due: true };
}
