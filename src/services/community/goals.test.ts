import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsValue } from "@cactus/contracts";

const settingsStore = vi.hoisted(() => ({
  data: {} as Record<string, SettingsValue>,
}));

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

import { goalsService } from "./goals";

describe("goalsService (Goals & Subathon)", () => {
  beforeEach(() => {
    settingsStore.data = {};
    vi.clearAllMocks();
  });

  it("liefert leere Ziele und speichert gültige Ziele inkl. Normalisierung", async () => {
    expect(await goalsService.listGoals()).toEqual([]);

    const saved = await goalsService.saveGoals([
      { id: "g1", label: "Follower-Ziel", current: -5, target: 100 },
      { id: "g2", label: "Sub-Ziel", current: 12, target: 50 },
    ]);
    expect(saved).toBe(true);

    const loaded = await goalsService.listGoals();
    expect(loaded).toEqual([
      { id: "g1", label: "Follower-Ziel", current: 0, target: 100 },
      { id: "g2", label: "Sub-Ziel", current: 12, target: 50 },
    ]);
  });

  it("verwirft ungültige Ziele ehrlich ohne Teil-Schreibvorgänge", async () => {
    expect(await goalsService.saveGoals([{ id: "", label: "Kaputt", current: 0, target: 10 }])).toBe(
      false,
    );
    expect(await goalsService.saveGoals([{ id: "g1", label: "Null", current: 0, target: 0 }])).toBe(
      false,
    );
    expect(await goalsService.listGoals()).toEqual([]);
  });

  it("liest Standard-Subathon-Zustand und persistiert Timer-Updates", async () => {
    expect(await goalsService.getSubathon()).toEqual({ label: "Subathon", endsAtMs: null });

    const endsAt = Date.now() + 3_600_000;
    const saved = await goalsService.saveSubathon({
      label: "Geburtstags-Subathon",
      endsAtMs: endsAt,
      current: 25,
      goal: 100,
    });
    expect(saved).toBe(true);
    expect(await goalsService.getSubathon()).toEqual({
      label: "Geburtstags-Subathon",
      endsAtMs: endsAt,
      current: 25,
      goal: 100,
    });
  });

  it("erhöht passende Ziele (Follower, Sub/Abo, Bits) und verlängert einen aktiven Subathon automatisch bei Twitch-Events", async () => {
    const now = 1_700_000_000_000;
    const initialEndsAt = now + 60 * 60_000;
    await goalsService.saveGoals([
      { id: "g-follow", label: "Follower-Ziel", current: 10, target: 50 },
      { id: "g-sub", label: "Sub-Ziel", current: 4, target: 20 },
      { id: "g-bits", label: "Bits-Pool", current: 200, target: 1000 },
    ]);
    await goalsService.saveSubathon({
      label: "Subathon",
      endsAtMs: initialEndsAt,
      current: 4,
      goal: 20,
    });

    // 1. Follow → Follower-Ziel +1, Subathon unverändert
    await goalsService.applyTwitchEvent(
      {
        eventId: "e-follow",
        subscriptionType: "channel.follow",
        atMs: now,
        userId: "u1",
        userName: "Follower1",
      },
      now,
    );
    expect((await goalsService.listGoals()).find((g) => g.id === "g-follow")?.current).toBe(11);
    expect((await goalsService.getSubathon()).endsAtMs).toBe(initialEndsAt);

    // 2. Einzel-Sub → Sub-Ziel +1, Subathon +5 Min. & current +1
    await goalsService.applyTwitchEvent(
      {
        eventId: "e-sub",
        subscriptionType: "channel.subscribe",
        atMs: now,
        userId: "u2",
        userName: "Sub1",
        tier: "1000",
        isGift: false,
      },
      now,
    );
    expect((await goalsService.listGoals()).find((g) => g.id === "g-sub")?.current).toBe(5);
    expect(await goalsService.getSubathon()).toEqual({
      label: "Subathon",
      endsAtMs: initialEndsAt + 5 * 60_000,
      current: 5,
      goal: 20,
    });

    // 3. Geschenk-Abos (3 Stück) → Sub-Ziel +3, Subathon +15 Min. & current +3
    await goalsService.applyTwitchEvent(
      {
        eventId: "e-gift",
        subscriptionType: "channel.subscription.gift",
        atMs: now,
        userId: "u3",
        userName: "Gifter",
        count: 3,
        isAnonymous: false,
      },
      now,
    );
    expect((await goalsService.listGoals()).find((g) => g.id === "g-sub")?.current).toBe(8);
    expect(await goalsService.getSubathon()).toEqual({
      label: "Subathon",
      endsAtMs: initialEndsAt + 20 * 60_000,
      current: 8,
      goal: 20,
    });

    // 4. Cheer (250 Bits) → Bits-Ziel +250, Subathon +2,5 Min. (150 Sek.)
    await goalsService.applyTwitchEvent(
      {
        eventId: "e-bits",
        subscriptionType: "channel.cheer",
        atMs: now,
        userId: "u4",
        userName: "Cheerer",
        bits: 250,
        message: "Cheer250",
      },
      now,
    );
    expect((await goalsService.listGoals()).find((g) => g.id === "g-bits")?.current).toBe(450);
    expect((await goalsService.getSubathon()).endsAtMs).toBe(initialEndsAt + 20 * 60_000 + 150_000);
  });

  it("zählt gleichzeitige Ereignisse einzeln und verliert keine Subathon-Zeit", async () => {
    const endsAtMs = Date.now() + 3_600_000;
    await goalsService.saveGoals([
      { id: "f", label: "Follower", current: 10, target: 50 },
      { id: "s", label: "Subs", current: 0, target: 50 },
    ]);
    await goalsService.saveSubathon({ label: "Subathon", endsAtMs });
    const follow = (userId: string) =>
      goalsService.applyTwitchEvent({
        eventId: `f-${userId}`, subscriptionType: "channel.follow", atMs: 1, userId, userName: userId,
      });
    const resub = (userId: string) =>
      goalsService.applyTwitchEvent({
        eventId: `s-${userId}`, subscriptionType: "channel.subscription.message", atMs: 1, userId, userName: userId,
        tier: "1000", message: "",
      });

    await Promise.all([follow("a"), follow("b"), resub("c"), resub("d")]);

    const goals = await goalsService.listGoals();
    expect(goals.map((g) => g.current)).toEqual([12, 2]);
    expect((await goalsService.getSubathon()).endsAtMs).toBe(endsAtMs + 10 * 60_000);
  });

  it("setzt Handänderungen auf dem gespeicherten Stand auf, auch während ein Follow läuft", async () => {
    await goalsService.saveGoals([{ id: "f", label: "Follower", current: 10, target: 50 }]);

    await Promise.all([
      goalsService.applyTwitchEvent({
        eventId: "x", subscriptionType: "channel.follow", atMs: 1, userId: "x", userName: "x",
      }),
      goalsService.updateGoals((stored) => stored.map((g) => ({ ...g, current: g.current + 1 }))),
    ]);

    expect((await goalsService.listGoals())[0]?.current).toBe(12);
  });
});
