import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModRule, ModerationContext, SettingsValue } from "@cactus/contracts";
import { settingsRepo } from "@/services/database/repositories/settings";

const settingsStore = vi.hoisted(() => ({
  data: {} as Record<string, SettingsValue>,
}));
const helixFetch = vi.hoisted(() => vi.fn());

vi.mock("@/services/twitch/api", () => ({ twitchApi: { helixFetch } }));

vi.mock("@/services/database/repositories/settings", () => ({
  settingsRepo: {
    getAll: vi.fn(async () => ({ ...settingsStore.data })),
    setMany: vi.fn(async (entries: ReadonlyArray<readonly [string, SettingsValue]>) => {
      for (const [k, v] of entries) {
        settingsStore.data[k] = v;
      }
    }),
  },
}));

import { DEFAULT_BOT_PROTECTION, moderationService, resetBotBurstTracker } from "./index";

const NOW = Date.parse("2026-11-19T12:00:00Z");
const DAY = 86_400_000;
const cfg = { ...DEFAULT_BOT_PROTECTION, enabled: true, minUniqueUsers: 2 };

function makeCtx(userId: string, text: string, roles: ModerationContext["roles"] = ["everyone"]): ModerationContext {
  return {
    messageId: `msg-${userId}-${text}`,
    userId,
    displayName: userId,
    roles,
    channelId: "ch-1",
    provider: "twitch",
    text,
  };
}

describe("moderationService Bot-Protection (Swarm/Raid)", () => {
  beforeEach(() => {
    settingsStore.data = {};
    resetBotBurstTracker();
    vi.mocked(settingsRepo.setMany).mockClear();
    helixFetch.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("hält dasselbe GIF mehrerer Abonnenten nicht für einen Bot-Schwarm", async () => {
    const gif = (userId: string) => ({ ...makeCtx(userId, "[Party GIF by Someone]"), typedText: "" });
    await expect(moderationService.evaluateBotBurst(gif("u1"), cfg, NOW)).resolves.toBeNull();
    await expect(moderationService.evaluateBotBurst(gif("u2"), cfg, NOW + 1)).resolves.toBeNull();
    // Gleicher getippter Text neben dem GIF zählt weiter.
    const spam = (userId: string) => ({ ...makeCtx(userId, "gratis follower [Party GIF]"), typedText: "gratis follower " });
    await expect(moderationService.evaluateBotBurst(spam("u3"), cfg, NOW + 2)).resolves.toBeNull();
    await expect(moderationService.evaluateBotBurst(spam("u4"), cfg, NOW + 3)).resolves.toMatchObject({ ruleId: "bot-protection" });
  });

  it("speichert validierte Regeln und Bot-Schutz in einem gemeinsamen Write", async () => {
    const rules: ModRule[] = [{
      id: "rule-1",
      kind: "blacklist",
      enabled: true,
      params: { terms: ["spam"] },
      action: "delete",
    }];
    const bot = { ...cfg, maxAccountAgeDays: 7, minTextSimilarityPercent: 85 };
    await expect(moderationService.saveRules(rules, bot)).resolves.toBe(true);
    expect(settingsRepo.setMany).toHaveBeenCalledExactlyOnceWith([
      ["moderation.rules", rules],
      ["moderation.botProtection", bot],
    ]);
    await expect(moderationService.loadRules()).resolves.toEqual(rules);
    await expect(moderationService.loadBotProtection()).resolves.toEqual(bot);

    vi.mocked(settingsRepo.setMany).mockClear();
    await expect(moderationService.saveRules(rules)).resolves.toBe(true);
    expect(settingsRepo.setMany).toHaveBeenCalledExactlyOnceWith([["moderation.rules", rules]]);
    await expect(moderationService.loadBotProtection()).resolves.toEqual(bot);
  });

  it("schreibt bei ungültiger Regel oder ungültigem Bot-Schutz keinen der beiden Keys", async () => {
    const invalidRules = [{ id: "bad", kind: "caps", enabled: true, params: {}, action: "delete" }] as ModRule[];
    await expect(moderationService.saveRules(invalidRules, cfg)).resolves.toBe(false);
    await expect(moderationService.saveRules([], { ...cfg, maxAccountAgeDays: NaN })).resolves.toBe(false);
    expect(settingsRepo.setMany).not.toHaveBeenCalled();
  });

  it("liefert Defaults und begrenzt ungültige Werte beim Speichern", async () => {
    expect(await moderationService.loadBotProtection()).toEqual(DEFAULT_BOT_PROTECTION);

    const saved = await moderationService.saveBotProtection({
      enabled: true,
      windowSeconds: 999,
      minUniqueUsers: 1,
      action: "timeout",
      timeoutSeconds: 2,
      maxAccountAgeDays: 999,
      minTextSimilarityPercent: 25,
    });
    expect(saved).toBe(true);
    expect(await moderationService.loadBotProtection()).toEqual({
      enabled: true,
      windowSeconds: 120,
      minUniqueUsers: 2,
      action: "timeout",
      timeoutSeconds: 10,
      maxAccountAgeDays: 365,
      minTextSimilarityPercent: 50,
    });
  });

  it("erkennt identische Burst-Nachrichten mehrerer Nutzer im Zeitfenster und ignoriert Mods/VIPs", async () => {
    const cfg = {
      enabled: true,
      windowSeconds: 10,
      minUniqueUsers: 3,
      action: "timeout" as const,
      timeoutSeconds: 300,
    };

    expect(await moderationService.evaluateBotBurst(makeCtx("mod-1", "buy followers", ["moderator"]), cfg, 1000)).toBeNull();
    expect(await moderationService.evaluateBotBurst(makeCtx("vip-1", "buy followers", ["vip"]), cfg, 1100)).toBeNull();

    expect(await moderationService.evaluateBotBurst(makeCtx("u1", "Buy Followers", ["everyone"]), cfg, 2000)).toBeNull();
    expect(await moderationService.evaluateBotBurst(makeCtx("u2", "buy followers ", ["everyone"]), cfg, 3000)).toBeNull();

    const hit = await moderationService.evaluateBotBurst(makeCtx("u3", "BUY FOLLOWERS", ["everyone"]), cfg, 4000);
    expect(hit).toMatchObject({
      ruleId: "bot-protection",
      action: "timeout",
      timeoutSeconds: 300,
    });

    // Nach Ablauf des Zeitfensters fällt der alte Burst heraus
    expect(await moderationService.evaluateBotBurst(makeCtx("u4", "buy followers", ["everyone"]), cfg, 25000)).toBeNull();
    expect(helixFetch).not.toHaveBeenCalled();
  });

  it("behält bei Legacy-Einstellungen exakte Treffer und aktiviert ähnliche Texte erst mit Schwelle", async () => {
    const key = "moderation.botProtection";
    settingsStore.data[key] = cfg as unknown as SettingsValue;
    const legacy = await moderationService.loadBotProtection();
    expect(legacy).toEqual(cfg);
    const first = makeCtx("1", "buy more viewers");
    const variant = makeCtx("2", "buy more viewerz");
    expect(await moderationService.evaluateBotBurst(first, legacy, NOW)).toBeNull();
    expect(await moderationService.evaluateBotBurst(variant, legacy, NOW)).toBeNull();

    resetBotBurstTracker();
    const similar = { ...legacy, minTextSimilarityPercent: 90 };
    expect(await moderationService.evaluateBotBurst(first, similar, NOW)).toBeNull();
    expect(await moderationService.evaluateBotBurst(makeCtx("3", "great stream"), similar, NOW)).toBeNull();
    expect(await moderationService.evaluateBotBurst(variant, similar, NOW)).toMatchObject({ ruleId: "bot-protection" });
    expect(helixFetch).not.toHaveBeenCalled();
  });

  it("zählt jeden Nutzer einmal und trennt Kanal und Provider", async () => {
    const evaluate = (ctx: ModerationContext) => moderationService.evaluateBotBurst(ctx, cfg, NOW);
    expect(await evaluate(makeCtx("1", "buy viewers"))).toBeNull();
    expect(await evaluate(makeCtx("1", "buy viewers"))).toBeNull();
    expect(await evaluate({ ...makeCtx("2", "buy viewers"), channelId: "ch-2" })).toBeNull();
    expect(await evaluate({ ...makeCtx("2", "buy viewers"), provider: "youtube" })).toBeNull();
    expect(await evaluate(makeCtx("3", "buy viewers", ["broadcaster"]))).toBeNull();
    expect(await evaluate(makeCtx("2", "buy viewers"))).toMatchObject({ ruleId: "bot-protection" });
  });

  it("prüft Twitch-Alter erst im passenden Cluster und zählt nur bestätigte junge Accounts", async () => {
    const ageCfg = { ...cfg, maxAccountAgeDays: 7, minTextSimilarityPercent: 90 };
    const evaluate = (id: string, text = "buy more viewers") =>
      moderationService.evaluateBotBurst(makeCtx(id, text), ageCfg, NOW);
    const createdAt = (ms: number) => new Date(ms).toISOString();
    helixFetch.mockResolvedValueOnce({ data: [
      { id: "1001", created_at: createdAt(NOW - 7 * DAY) },
      { id: "1002", created_at: createdAt(NOW - 7 * DAY - 1) },
    ] }).mockResolvedValueOnce({ data: [{ id: "1003", created_at: "invalid" }] })
      .mockResolvedValueOnce({ data: [{ id: "1004", created_at: createdAt(NOW - DAY) }] });

    expect(await evaluate("1001")).toBeNull();
    expect(await evaluate("1005", "great stream")).toBeNull();
    expect(helixFetch).not.toHaveBeenCalled();
    expect(await evaluate("1002")).toBeNull();
    expect(await evaluate("1003")).toBeNull();
    expect(await evaluate("1004", "buy more viewerz")).toMatchObject({ ruleId: "bot-protection" });
    expect(helixFetch.mock.calls.map(([path]) => new URLSearchParams(path.split("?")[1]).getAll("id").sort()))
      .toEqual([["1001", "1002"], ["1003"], ["1004"]]);

    // Auch mit genügend jungen Peers wird der ältere aktuelle Nutzer nicht bestraft.
    expect(await evaluate("1002")).toBeNull();
    expect(helixFetch).toHaveBeenCalledTimes(3);
  });

  it("überspringt nicht belegbares Kontoalter bei Twitch-Fehlern und anderen Providern", async () => {
    const ageCfg = { ...cfg, maxAccountAgeDays: 7 };
    const evaluate = (id: string, provider: ModerationContext["provider"]) =>
      moderationService.evaluateBotBurst({ ...makeCtx(id, "buy viewers"), provider }, ageCfg, NOW);
    helixFetch.mockRejectedValueOnce(new Error("offline"));
    expect(await evaluate("2001", "youtube")).toBeNull();
    expect(await evaluate("2002", "youtube")).toBeNull();
    expect(helixFetch).not.toHaveBeenCalled();
    expect(await evaluate("2001", "twitch")).toBeNull();
    expect(await evaluate("2002", "twitch")).toBeNull();
    expect(await evaluate("2002", "twitch")).toBeNull();
    expect(helixFetch).toHaveBeenCalledTimes(1);
  });

  it("teilt laufende Lookups und lässt einen langsamen Helix-Aufruf den Chat nicht blockieren", async () => {
    const now = Date.now() + 10_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const ageCfg = { ...cfg, maxAccountAgeDays: 7 };
    const evaluate = (id: string) =>
      moderationService.evaluateBotBurst(makeCtx(id, "buy viewers"), ageCfg, Date.now());
    let release!: (body: unknown) => void;
    helixFetch.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));

    await expect(evaluate("3001")).resolves.toBeNull();
    const pending = Promise.all([evaluate("3002"), evaluate("3003")]);
    expect(helixFetch).toHaveBeenCalledTimes(2);
    expect(helixFetch.mock.calls[1]?.[0]).toBe("users?id=3003");

    await vi.advanceTimersByTimeAsync(2000);
    await expect(pending).resolves.toEqual([null, null]);
    release({ data: ["3001", "3002"].map((id) => ({ id, created_at: new Date(now - DAY).toISOString() })) });
    await vi.advanceTimersByTimeAsync(0);
    await expect(evaluate("3002")).resolves.toMatchObject({ ruleId: "bot-protection" });
    expect(helixFetch).toHaveBeenCalledTimes(2);
  });

  it("begrenzt die Anzahl Helix-Batches pro Sekunde und nimmt Lookups danach wieder auf", async () => {
    const now = Date.now() + 20_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);
    helixFetch.mockResolvedValue({ data: [] });
    const ageCfg = { ...cfg, maxAccountAgeDays: 7 };
    const wave = async (index: number) => {
      for (const suffix of [1, 2]) {
        const msg = makeCtx(`4${index}${suffix}`, `spam wave ${index}`);
        await expect(moderationService.evaluateBotBurst(msg, ageCfg, Date.now())).resolves.toBeNull();
      }
    };
    for (let index = 0; index < 5; index++) await wave(index);
    expect(helixFetch).toHaveBeenCalledTimes(4);

    await vi.advanceTimersByTimeAsync(1000);
    await wave(5);
    expect(helixFetch).toHaveBeenCalledTimes(5);
  });
});
