import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ESCALATION, type EscalationConfig, type ModRule, type ModerationContext, type SettingsValue } from "@cactus/contracts";

const settingsStore = vi.hoisted(() => ({ data: {} as Record<string, SettingsValue> }));

vi.mock("@/services/twitch/api", () => ({ twitchApi: { helixFetch: vi.fn() } }));
vi.mock("@/services/database/repositories/settings", () => ({
  settingsRepo: {
    getAll: vi.fn(async () => ({ ...settingsStore.data })),
    setMany: vi.fn(async (entries: ReadonlyArray<readonly [string, SettingsValue]>) => {
      for (const [k, v] of entries) settingsStore.data[k] = v;
    }),
  },
}));

import { moderationService, resetModerationRuntime, validateModRules } from "./index";

const NOW = 5_000_000;

function ctx(text: string, patch: Partial<ModerationContext> = {}): ModerationContext {
  return {
    messageId: "m",
    userId: "u1",
    displayName: "Anna",
    roles: ["everyone"],
    channelId: "c1",
    provider: "twitch",
    text,
    ...patch,
  };
}

const repeatRule: ModRule = {
  id: "r1",
  kind: "repeat",
  enabled: true,
  action: "delete",
  params: { maxRepeats: 3, windowSeconds: 30 },
};

beforeEach(() => {
  resetModerationRuntime();
  settingsStore.data = {};
});

describe("Wiederholungs-Filter im Dienst", () => {
  it("merkt sich Nachrichten je Zuschauer und greift bei der dritten gleichen", () => {
    expect(moderationService.evaluate(ctx("kauft mein zeug"), [repeatRule], NOW)).toHaveLength(0);
    expect(moderationService.evaluate(ctx("kauft mein zeug"), [repeatRule], NOW + 2_000)).toHaveLength(0);
    expect(moderationService.evaluate(ctx("kauft mein zeug"), [repeatRule], NOW + 4_000)).toHaveLength(1);
  });

  it("trennt Zuschauer und Kanäle voneinander", () => {
    moderationService.evaluate(ctx("spam spam"), [repeatRule], NOW);
    moderationService.evaluate(ctx("spam spam"), [repeatRule], NOW + 1_000);
    expect(moderationService.evaluate(ctx("spam spam", { userId: "u2" }), [repeatRule], NOW + 2_000)).toHaveLength(0);
    expect(moderationService.evaluate(ctx("spam spam", { channelId: "c2" }), [repeatRule], NOW + 3_000)).toHaveLength(0);
  });

  it("vergisst Nachrichten nach Ablauf des Zeitfensters", () => {
    moderationService.evaluate(ctx("hallo hallo"), [repeatRule], NOW);
    moderationService.evaluate(ctx("hallo hallo"), [repeatRule], NOW + 1_000);
    expect(moderationService.evaluate(ctx("hallo hallo"), [repeatRule], NOW + 60_000)).toHaveLength(0);
  });
});

describe("!permit", () => {
  const linkRule: ModRule = {
    id: "l1",
    kind: "links",
    enabled: true,
    action: "delete",
    params: { allowList: [], blockList: [], blockAllLinks: true },
  };

  it("erlaubt Links nur dem freigegebenen Zuschauer und nur für die Dauer", () => {
    const message = ctx("schau https://example.com");
    expect(moderationService.evaluate(message, [linkRule], NOW)).toHaveLength(1);

    moderationService.permitLinks("@ANNA", 60, NOW);
    expect(moderationService.evaluate(message, [linkRule], NOW + 10_000)).toHaveLength(0);
    expect(moderationService.evaluate(ctx("schau https://example.com", { displayName: "Bert" }), [linkRule], NOW + 10_000)).toHaveLength(1);
    expect(moderationService.evaluate(message, [linkRule], NOW + 61_000)).toHaveLength(1);
  });
});

describe("Eskalation", () => {
  const on: EscalationConfig = { ...DEFAULT_ESCALATION, enabled: true };
  const who = { provider: "twitch" as const, channelId: "c1", userId: "u1" };

  it("steigt pro Verstoß und beginnt nach der Frist von vorn", () => {
    const base = { action: "delete" as const };
    expect(moderationService.applyEscalation(who, base, on, NOW)).toEqual({ action: "delete" });
    expect(moderationService.applyEscalation(who, base, on, NOW + 1_000)).toEqual({ action: "timeout", timeoutSeconds: 60 });
    expect(moderationService.applyEscalation(who, base, on, NOW + 2_000)).toEqual({ action: "timeout", timeoutSeconds: 600 });
    // 31 Minuten Ruhe (Frist 30): wieder Stufe 1
    expect(moderationService.applyEscalation(who, base, on, NOW + 2_000 + 31 * 60_000)).toEqual({ action: "delete" });
  });

  it("zählt nichts und ändert nichts, solange die Leiter aus ist", () => {
    const off = { ...on, enabled: false };
    for (let i = 0; i < 3; i += 1) {
      expect(moderationService.applyEscalation(who, { action: "delete" }, off, NOW + i)).toEqual({ action: "delete" });
    }
    expect(moderationService.applyEscalation(who, { action: "delete" }, on, NOW + 10)).toEqual({ action: "delete" });
  });

  it("speichert und liest die Leiter bereinigt", async () => {
    expect(await moderationService.loadEscalation()).toEqual(DEFAULT_ESCALATION);
    const ok = await moderationService.saveEscalation({
      enabled: true,
      resetMinutes: 99_999,
      steps: [{ action: "timeout", timeoutSeconds: 1 }, { action: "ban" }, { action: "foo" as never }],
    });
    expect(ok).toBe(true);
    const loaded = await moderationService.loadEscalation();
    expect(loaded.enabled).toBe(true);
    expect(loaded.resetMinutes).toBe(1440);
    expect(loaded.steps).toEqual([{ action: "timeout", timeoutSeconds: 10 }, { action: "ban" }]);
  });
});

describe("Regelprüfung der neuen Arten", () => {
  it("klemmt Parameter und lehnt kaputte Regeln ab", () => {
    const [rule] = validateModRules([{ id: "a", kind: "length", enabled: true, action: "delete", params: { maxLength: 100_000 } }]);
    expect((rule?.params as { maxLength: number }).maxLength).toBe(500);
    expect(() => validateModRules([{ id: "a", kind: "repeat", enabled: true, action: "delete", params: {} }])).toThrow();
    expect(() => validateModRules([{ id: "a", kind: "emotes", enabled: true, action: "delete", params: { maxEmotes: "x" } }])).toThrow();
  });
});
