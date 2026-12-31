import { describe, expect, it } from "vitest";
import { DEFAULT_ACTION_CONDITIONS, type ActionConditions, type TwitchEvent } from "@cactus/contracts";
import {
  canRunAction,
  counterNamesIn,
  matchCommandTrigger,
  matchEventTrigger,
  resolveCounterPlaceholders,
  timerActionDue,
} from "./actions";

const base = { eventId: "e", atMs: 1 };
const ev = (e: Record<string, unknown>) => ({ ...base, ...e }) as unknown as TwitchEvent;

describe("matchCommandTrigger", () => {
  it("trifft den Befehl samt Argumenten, ohne Groß-/Kleinschreibung", () => {
    expect(matchCommandTrigger("!Tod", "tod")).toEqual({ args: "" });
    expect(matchCommandTrigger("  !tod  Boss 3 ", "tod")).toEqual({ args: "Boss 3" });
  });
  it("trifft keine längeren oder fremden Namen und keine normalen Nachrichten", () => {
    expect(matchCommandTrigger("!todesstern", "tod")).toBeNull();
    expect(matchCommandTrigger("tod", "tod")).toBeNull();
    expect(matchCommandTrigger("hallo !tod", "tod")).toBeNull();
  });
});

describe("matchEventTrigger", () => {
  const t = (event: string, extra: Record<string, unknown> = {}) => ({ kind: "event" as const, event: event as never, ...extra });

  it("Follow, Sub (ohne Geschenk), Resub und Geschenke", () => {
    expect(matchEventTrigger(t("follow"), ev({ subscriptionType: "channel.follow", userId: "u", userName: "Anna" }))).toMatchObject({ user: "Anna" });
    expect(matchEventTrigger(t("sub"), ev({ subscriptionType: "channel.subscribe", userId: "u", userName: "A", isGift: false }))).not.toBeNull();
    expect(matchEventTrigger(t("sub"), ev({ subscriptionType: "channel.subscribe", userId: "u", userName: "A", isGift: true }))).toBeNull();
    expect(matchEventTrigger(t("resub"), ev({ subscriptionType: "channel.subscription.message", userId: "u", userName: "A", message: "hi", cumulativeMonths: 7 }))).toMatchObject({ amount: 7, text: "hi" });
    expect(matchEventTrigger(t("gift"), ev({ subscriptionType: "channel.subscription.gift", userId: "", userName: "anonymous", count: 5, isAnonymous: true }))).toMatchObject({ user: "anonymous", amount: 5 });
  });

  it("Bits und Raids kennen eine Mindestmenge; ausgehende Raids zählen nicht", () => {
    const cheer = (bits: number) => ev({ subscriptionType: "channel.cheer", userId: "u", userName: "B", bits, message: "x" });
    expect(matchEventTrigger(t("bits", { minAmount: 100 }), cheer(99))).toBeNull();
    expect(matchEventTrigger(t("bits", { minAmount: 100 }), cheer(100))).toMatchObject({ amount: 100 });
    const raid = (viewers: number, outgoing?: boolean) => ev({ subscriptionType: "channel.raid", fromUserId: "r", fromUserName: "Raider", viewers, outgoing });
    expect(matchEventTrigger(t("raid", { minAmount: 10 }), raid(9))).toBeNull();
    expect(matchEventTrigger(t("raid", { minAmount: 10 }), raid(50, true))).toBeNull();
    expect(matchEventTrigger(t("raid", { minAmount: 10 }), raid(50))).toMatchObject({ user: "Raider", amount: 50 });
  });

  it("Belohnungen lassen sich nach Titel einschränken", () => {
    const redemption = ev({ subscriptionType: "channel.channel_points_custom_reward_redemption.add", userId: "u", userName: "A", rewardId: "r", rewardTitle: "Airhorn", userInput: "los" });
    expect(matchEventTrigger(t("redemption"), redemption)).toMatchObject({ reward: "Airhorn", text: "los" });
    expect(matchEventTrigger(t("redemption", { rewardTitle: " airhorn " }), redemption)).not.toBeNull();
    expect(matchEventTrigger(t("redemption", { rewardTitle: "Anderes" }), redemption)).toBeNull();
  });

  it("Stream live/offline und fremde Ereignisse", () => {
    expect(matchEventTrigger(t("stream-online"), ev({ subscriptionType: "stream.online" }))).not.toBeNull();
    expect(matchEventTrigger(t("stream-offline"), ev({ subscriptionType: "stream.online" }))).toBeNull();
    expect(matchEventTrigger(t("follow"), ev({ subscriptionType: "channel.raid" }))).toBeNull();
  });
});

describe("canRunAction", () => {
  const cond = (patch: Partial<ActionConditions> = {}): ActionConditions => ({ ...DEFAULT_ACTION_CONDITIONS, ...patch });
  const input = (conditions: ActionConditions, extra: Record<string, unknown> = {}) => ({
    conditions,
    triggerKind: "command" as const,
    userId: "u1",
    isLive: true,
    nowMs: 100_000,
    rng: () => 0,
    senderRoles: ["everyone" as const],
    ...extra,
  });

  it("lässt eine unbeschränkte Aktion laufen", () => {
    expect(canRunAction(input(cond()))).toEqual({ allowed: true });
  });
  it("prüft „nur live“", () => {
    expect(canRunAction(input(cond({ onlyWhenLive: true }), { isLive: false }))).toMatchObject({ allowed: false, reason: "not-live" });
  });
  it("prüft die Rolle nur bei Chat-Befehlen", () => {
    const mods = cond({ userLevel: "moderator" });
    expect(canRunAction(input(mods))).toMatchObject({ allowed: false, reason: "level" });
    expect(canRunAction(input(mods, { senderRoles: ["moderator"] }))).toEqual({ allowed: true });
    expect(canRunAction(input(mods, { triggerKind: "event", senderRoles: [] }))).toEqual({ allowed: true });
  });
  it("würfelt die Wahrscheinlichkeit", () => {
    expect(canRunAction(input(cond({ chancePercent: 30 }), { rng: () => 0.29 }))).toEqual({ allowed: true });
    expect(canRunAction(input(cond({ chancePercent: 30 }), { rng: () => 0.3 }))).toMatchObject({ allowed: false, reason: "chance" });
  });
  it("kennt Abklingzeit je Zuschauer und für alle", () => {
    const c = cond({ cooldownUserSeconds: 60, cooldownGlobalSeconds: 10 });
    expect(canRunAction(input(c, { lastRunGlobalMs: 95_000 }))).toMatchObject({ allowed: false, reason: "cooldown-global", cooldownRemainingMs: 5_000 });
    expect(canRunAction(input(c, { lastRunByUserMs: { u1: 50_000 } }))).toMatchObject({ allowed: false, reason: "cooldown-user", cooldownRemainingMs: 10_000 });
    expect(canRunAction(input(c, { lastRunByUserMs: { u2: 99_000 }, lastRunGlobalMs: 80_000 }))).toEqual({ allowed: true });
  });
  it("Handauslösung ignoriert Rolle, Zufall und Abklingzeit", () => {
    const strict = cond({ userLevel: "broadcaster", chancePercent: 1, cooldownGlobalSeconds: 999 });
    expect(canRunAction(input(strict, { manual: true, rng: () => 0.99, lastRunGlobalMs: 99_999 }))).toEqual({ allowed: true });
  });
});

describe("Zähler-Platzhalter", () => {
  it("ersetzt bekannte Zähler, unbenutzte stehen bei 0, ungültige bleiben", () => {
    expect(resolveCounterPlaceholders("Tode: {counter:tode}, Neu: {counter:neu}, {counter:Böse!}", { tode: 7 })).toBe("Tode: 7, Neu: 0, {counter:Böse!}");
  });
  it("findet die Namen ohne Doppelte", () => {
    expect(counterNamesIn("{counter:a} {counter:B} {counter:a} {counter:x y}")).toEqual(["a", "b"]);
  });
});

describe("timerActionDue", () => {
  const timer = { kind: "timer" as const, everyMinutes: 10, minChatMessages: 5, onlyWhenLive: true };
  const ctx = (over: Record<string, unknown> = {}) => ({ nowMs: 20 * 60_000, lastRunAtMs: null, anchorMs: 0, chatMessagesSinceLastRun: 9, isLive: true, ...over });

  it("wartet nach dem Start ein volles Intervall", () => {
    expect(timerActionDue(timer, ctx({ nowMs: 9 * 60_000 }))).toEqual({ due: false, reason: "interval" });
    expect(timerActionDue(timer, ctx({ nowMs: 10 * 60_000 }))).toEqual({ due: true });
  });
  it("rechnet danach ab dem letzten Lauf", () => {
    expect(timerActionDue(timer, ctx({ lastRunAtMs: 15 * 60_000 }))).toEqual({ due: false, reason: "interval" });
  });
  it("braucht „live“ und genug Chat-Aktivität", () => {
    expect(timerActionDue(timer, ctx({ isLive: false }))).toEqual({ due: false, reason: "not-live" });
    expect(timerActionDue(timer, ctx({ chatMessagesSinceLastRun: 4 }))).toEqual({ due: false, reason: "insufficient-activity" });
    expect(timerActionDue({ ...timer, onlyWhenLive: false }, ctx({ isLive: false }))).toEqual({ due: true });
  });
});

it("limits placeholder scanning to valid counter names", () => {
  const name = "a".repeat(24);
  const invalid = "{counter:".repeat(10000) + "x".repeat(25) + "}";
  const text = invalid + " {counter:" + name + "}";
  expect(counterNamesIn(text)).toEqual([name]);
  expect(resolveCounterPlaceholders(text, { [name]: 7 })).toBe(invalid + " 7");
});
