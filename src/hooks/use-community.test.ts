// @vitest-environment jsdom
/**
 * use-community — Recap-Schreibpfad (§16, §07).
 *
 * Die Konsumenten des Recaps (Overlay, Cockpit-Widget, Community-Seite,
 * session-recap-Zähler) existieren seit der Erstaufnahme; bewiesen wird hier
 * der EINGANG: welches Ereignis mit welchen Feldern tatsächlich schreibt.
 * Besonders die Felder, die V3 bisher verlor: Stückzahl bei Geschenk-Abos
 * (rebuild/07-PLATTFORMEN-COMMUNITY.md:18) und Monate beim Re-Sub.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TwitchEvent } from "@cactus/contracts";

const { recordRecapEventSafely, recapService, discordService } = vi.hoisted(() => ({
  recordRecapEventSafely: vi.fn(),
  recapService: { reconcileStream: vi.fn() },
  discordService: { notify: vi.fn() },
}));

vi.mock("@/services/community/recap", () => ({
  recordRecapEventSafely,
  recapService,
}));
vi.mock("@/services/discord", () => ({ discordService: { notify: discordService.notify } }));
vi.mock("@/services/community/giveaways", () => ({
  giveawaysService: { enterByKeyword: vi.fn(), recordResponse: vi.fn() },
}));
vi.mock("@/services/community/loyalty", () => ({
  loyaltyService: { grantChatPoints: vi.fn() },
}));

import { handleTwitchEventForCommunity } from "./use-community";

const AT = 1_700_000_000_000;

function gift(overrides: Partial<TwitchEvent> = {}): TwitchEvent {
  return {
    eventId: "gift-1",
    subscriptionType: "channel.subscription.gift",
    atMs: AT,
    userId: "1234",
    userName: "Cool_User",
    count: 5,
    tier: "2000",
    cumulativeTotal: 284,
    isAnonymous: false,
    ...overrides,
  } as TwitchEvent;
}

function resub(overrides: Partial<TwitchEvent> = {}): TwitchEvent {
  return {
    eventId: "resub-1",
    subscriptionType: "channel.subscription.message",
    atMs: AT,
    userId: "1234",
    userName: "Cool_User",
    message: "Ich bleibe dabei",
    ...overrides,
  } as TwitchEvent;
}

beforeEach(() => {
  recordRecapEventSafely.mockReset();
});

describe("use-community Recap-Schreiber (§16)", () => {
  it("schreibt die Stückzahl des Geschenk-Abos — der Typ hatte keinen Schreiber", async () => {
    await handleTwitchEventForCommunity(gift());
    expect(recordRecapEventSafely).toHaveBeenCalledTimes(1);
    expect(recordRecapEventSafely).toHaveBeenCalledWith({
      kind: "giftsub",
      userId: "1234",
      displayName: "Cool_User",
      count: 5,
      atMs: AT,
    });
  });

  it("nimmt bei einer anonymen Gabe den leeren Absender, statt ihn zu erfinden", async () => {
    await handleTwitchEventForCommunity(
      gift({ eventId: "gift-2", userId: "", userName: "anonymous", tier: undefined, isAnonymous: true }),
    );
    expect(recordRecapEventSafely).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "giftsub", userId: "", displayName: "anonymous", count: 5 }),
    );
  });

  it("übergibt die Gesamtmonate des Re-Subs, sonst die Dauer des laufenden Abos", async () => {
    await handleTwitchEventForCommunity(resub({ cumulativeMonths: 14, durationMonths: 1 } as Partial<TwitchEvent>));
    expect(recordRecapEventSafely).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "resub", months: 14 }),
    );

    await handleTwitchEventForCommunity(
      resub({ eventId: "resub-2", durationMonths: 3 } as Partial<TwitchEvent>),
    );
    expect(recordRecapEventSafely).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "resub", months: 3 }),
    );
  });

  it("lässt das Monate-Feld weg, wenn der Provider keins liefert — kein erfundenes 0", async () => {
    await handleTwitchEventForCommunity(resub());
    const written = recordRecapEventSafely.mock.calls[0]?.[0];
    expect(written).toMatchObject({ kind: "resub", userId: "1234" });
    expect(written && "months" in written ? written.months : undefined).toBeUndefined();
  });

  it("schreibt das Einzelabo mit Stufe", async () => {
    await handleTwitchEventForCommunity({
      eventId: "sub-1",
      subscriptionType: "channel.subscribe",
      atMs: AT,
      userId: "1234",
      userName: "Cool_User",
      tier: "1000",
      isGift: false,
    } as TwitchEvent);
    expect(recordRecapEventSafely).toHaveBeenCalledWith({
      kind: "sub",
      userId: "1234",
      displayName: "Cool_User",
      tier: "1000",
      atMs: AT,
    });
  });
});
