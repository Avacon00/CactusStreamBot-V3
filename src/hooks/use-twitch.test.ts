// @vitest-environment jsdom
/**
 * use-twitch — Event-Routing für die in dieser Runde geschlossenen Lücken.
 *
 * 1. channel.subscription.gift: der Recap-Knopf "giftsub" hatte Konsumenten
 *    (Overlay, Cockpit, session-recap-Zähler) aber KEINEN Schreiber. Hier wird
 *    festgenagelt, dass das Abo-Ereignis wirklich schreibt — mit Stückzahl —
 *    und dass die Redelivery-Dedupe davor sitzt (§11-Vertrag).
 * 2. Die nativen Poll-/Prediction-Benachrichtigungen dürfen im Routing
 *    wirkungslos bleiben: ihr Platz ist der EventSub-Spiegel, nicht Recap
 *    oder Alert. Ein zweiter, heimlicher Schreibpfad wäre der Fehler.
 * 3. Resub: Monate/Tier sitzen am Event und werden an Recap + TTS übergeben.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import type { NormalizedChatMessage, RedemptionEvent, RewardMapping, TwitchEvent } from "@cactus/contracts";

const {
  subscribeChat, subscribeEvents, startIfIdle, retryAfterUnlock, isRunning,
  connectionStore, securityService, twitchApi, recapService, recordRecapEventSafely,
  useSoundsStore, handleTwitchEventForCommunity, runCommunityForChatMessage,
  noteChatActivity, noteWatchtimeSeen, runCommandForMessage, isViewerTextAllowed, runActionsForTwitchEvent,
  runSongRequestForChatMessage, runSongRequestForRedemption, publishAlert, runSoundForRedemption,
  runTtsForChatMessage, runTtsForCheer, runTtsForRedemption, runTtsForResubscription,
  requestYoutubeChatStart, runtimeStrings, setStreamLive,
} = vi.hoisted(() => ({
  subscribeChat: vi.fn<(cb: (msg: NormalizedChatMessage) => void) => () => undefined>(() => () => undefined),
  subscribeEvents: vi.fn<(cb: (event: TwitchEvent) => void) => () => undefined>(() => () => undefined),
  startIfIdle: vi.fn(),
  retryAfterUnlock: vi.fn(),
  isRunning: vi.fn(() => true),
  connectionStore: { subscribe: vi.fn(() => () => undefined) },
  securityService: { onAvailable: vi.fn(() => () => undefined) },
  twitchApi: { getStreamInfo: vi.fn() },
  recapService: { reconcileStream: vi.fn() },
  recordRecapEventSafely: vi.fn(),
  useSoundsStore: { getState: vi.fn((): { rewardMappings: RewardMapping[] } => ({ rewardMappings: [] })) },
  handleTwitchEventForCommunity: vi.fn(),
  runCommunityForChatMessage: vi.fn(),
  noteChatActivity: vi.fn(),
  runCommandForMessage: vi.fn(),
  noteWatchtimeSeen: vi.fn(),
  isViewerTextAllowed: vi.fn<(viewer: { userId: string; displayName: string }, text: string) => Promise<boolean>>(),
  runActionsForTwitchEvent: vi.fn(),
  runSongRequestForChatMessage: vi.fn(),
  runSongRequestForRedemption: vi.fn(),
  publishAlert: vi.fn(),
  runSoundForRedemption: vi.fn(),
  runTtsForChatMessage: vi.fn(),
  runTtsForCheer: vi.fn(),
  runTtsForRedemption: vi.fn(),
  runTtsForResubscription: vi.fn(),
  requestYoutubeChatStart: vi.fn(),
  // runtimeStrings() ist eine Funktion: sie liefert das Textpaket der aktuell
  // gewählten Sprache. Die Blase bildet die deutschen Texte nach, damit der
  // Alert-Wortlaut hier prüfbar ist (statt nur "wurde aufgerufen").
  runtimeStrings: vi.fn(),
  setStreamLive: vi.fn(),
}));

vi.mock("./use-actions", () => ({ runActionsForChatMessage: vi.fn(), runActionsForTwitchEvent }));
vi.mock("@/services/moderation/gate", () => ({ isViewerTextAllowed }));
vi.mock("@/services/twitch/connection", () => ({
  twitchConnection: { subscribeChat, subscribeEvents, startIfIdle, retryAfterUnlock, isRunning },
}));
vi.mock("@/stores/useConnectionStore", () => ({ useConnectionStore: connectionStore }));
vi.mock("@/services/security", () => ({ securityService }));
vi.mock("@/services/twitch/api", () => ({ twitchApi }));
vi.mock("@/services/community/recap", () => ({ recapService, recordRecapEventSafely }));
vi.mock("@/stores/useSoundsStore", () => ({ useSoundsStore }));
vi.mock("./use-community", () => ({ handleTwitchEventForCommunity, runCommunityForChatMessage }));
vi.mock("./use-commands", () => ({ noteChatActivity, noteWatchtimeSeen, runCommandForMessage }));
vi.mock("./use-songrequests", () => ({ runSongRequestForChatMessage, runSongRequestForRedemption }));
vi.mock("./use-overlays", () => ({ publishAlert }));
vi.mock("./use-sounds", () => ({ runSoundForRedemption }));
vi.mock("./use-tts", () => ({
  runTtsForChatMessage,
  runTtsForCheer,
  runTtsForRedemption,
  runTtsForResubscription,
}));
vi.mock("./use-youtube", () => ({ requestYoutubeChatStart }));
vi.mock("./runtime-strings", () => ({ runtimeStrings }));
vi.mock("./stream-state", () => ({ setStreamLive }));

import { useTwitchRuntime } from "@/hooks/use-twitch";

/** Der vom Hook registrierte Event-Callback (einziges Eingangstor für Events). */
let emitEvent: ((event: TwitchEvent) => void) | null = null;

function eventCallback(): (event: TwitchEvent) => void {
  const cb = emitEvent;
  if (cb === null) throw new Error("use-twitch hat kein Event-Abo angemeldet");
  return cb;
}

beforeEach(() => {
  emitEvent = null;
  subscribeEvents.mockImplementation((cb: (event: TwitchEvent) => void) => {
    emitEvent = cb;
    return () => undefined;
  });
  subscribeChat.mockReturnValue(() => undefined);
  connectionStore.subscribe.mockReturnValue(() => undefined);
  securityService.onAvailable.mockReturnValue(() => undefined);
  recordRecapEventSafely.mockResolvedValue(true);
  handleTwitchEventForCommunity.mockResolvedValue(undefined);
  useSoundsStore.getState.mockReturnValue({ rewardMappings: [] });
  runtimeStrings.mockReturnValue({
    alertFollow: (name: string) => ({ title: "Neuer Follow", message: name }),
    alertSub: (name: string, tier: string | null, isGift: boolean) => ({
      title: isGift ? "Geschenk-Abo" : "Neues Abo",
      message: tier !== null ? `${name} (Stufe ${tier})` : name,
    }),
    alertResub: (name: string, months: number | null) => ({
      title: "Resub",
      message: months !== null ? `${name} — ${months} Monate` : name,
    }),
    alertGift: (name: string, count: number, tier: string | null) => ({
      title: count > 1 ? `${count} Geschenk-Abos` : "Geschenk-Abo",
      message: tier !== null ? `${name} (Stufe ${tier})` : name,
    }),
    alertBits: (name: string, bits: number) => ({ title: "Bits", message: `${name} — ${bits} Bits` }),
    alertRaid: (name: string, viewers: number) => ({ title: "Raid", message: `${name} — ${viewers} Viewer` }),
    discordStreamLive: () => "Stream ist live",
    discordStreamOffline: () => "Stream ist beendet",
  });
  vi.clearAllMocks();
  isViewerTextAllowed.mockResolvedValue(true);
});

afterEach(() => {
  vi.useRealTimers();
});

const GIFT_EVENT: TwitchEvent = {
  eventId: "gift-1",
  subscriptionType: "channel.subscription.gift",
  atMs: 1_700_000_000_000,
  userId: "1234",
  userName: "Cool_User",
  tier: "2000",
  count: 5,
  cumulativeTotal: 284,
  isAnonymous: false,
};

describe("Kanalpunkt-Einlösungen", () => {
  const redemption: RedemptionEvent = {
    eventId: "reward-1",
    subscriptionType: "channel.channel_points_custom_reward_redemption.add",
    atMs: 1,
    id: "redemption-1",
    userId: "viewer",
    userName: "Kaktus",
    rewardId: "reward-config",
    rewardTitle: "Songwunsch",
    userInput: " https://youtu.be/dQw4w9WgXcQ ",
    status: "unfulfilled",
  };
  const mapping: RewardMapping = {
    id: "mapping-1",
    rewardId: redemption.rewardId,
    rewardTitle: redemption.rewardTitle,
    kind: "song-request",
    enabled: true,
    createdAtMs: 1,
  };

  it("leitet deduplizierte Einlösungen für Songwünsche mit dem Original-Event weiter", async () => {
    useSoundsStore.getState.mockReturnValue({ rewardMappings: [mapping] });
    renderHook(() => useTwitchRuntime(true));
    eventCallback()(redemption);
    eventCallback()(redemption);

    await waitFor(() => expect(runSongRequestForRedemption).toHaveBeenCalledExactlyOnceWith(redemption));
    expect(runSoundForRedemption).toHaveBeenCalledWith(redemption, [mapping]);
    expect(runTtsForRedemption).toHaveBeenCalledWith(redemption, [mapping]);
  });

  it("reicht WebM und Karteneinstellung aus dem aktiven Mapping an den Alert-Feed", async () => {
    const videoPath = "/media/2f8fad5b-d9cb-469f-a165-70867728950e.webm";
    useSoundsStore.getState.mockReturnValue({
      rewardMappings: [{ ...mapping, kind: "webm", videoPath, showAlert: false, alertText: "{user}" }],
    });
    renderHook(() => useTwitchRuntime(true));
    eventCallback()({ ...redemption, eventId: "reward-with-video" });

    await waitFor(() => expect(publishAlert).toHaveBeenCalled());
    expect(publishAlert).toHaveBeenCalledWith(
      "redemption", "Songwunsch", "https://youtu.be/dQw4w9WgXcQ",
      { user: "Kaktus", reward: "Songwunsch", message: "https://youtu.be/dQw4w9WgXcQ" },
      { videoPath, showAlert: false, alertText: "{user}" },
    );
  });

  it("ignoriert deaktivierte Mappings und zeigt den Standard-Alert", async () => {
    useSoundsStore.getState.mockReturnValue({
      rewardMappings: [{ ...mapping, enabled: false, showAlert: false }],
    });
    renderHook(() => useTwitchRuntime(true));
    eventCallback()({ ...redemption, eventId: "reward-mapping-off" });

    await waitFor(() => expect(runTtsForRedemption).toHaveBeenCalled());
    expect(runSongRequestForRedemption).not.toHaveBeenCalled();
    expect(publishAlert).toHaveBeenCalledWith(
      "redemption", "Songwunsch", "https://youtu.be/dQw4w9WgXcQ",
      { user: "Kaktus", reward: "Songwunsch", message: "https://youtu.be/dQw4w9WgXcQ" },
      undefined,
    );
  });
});

describe("use-twitch Einzelabo vs. Gabe (§11/§16)", () => {
  function subEvent(isGift: boolean): TwitchEvent {
    return {
      eventId: isGift ? "sub-gift" : "sub-own",
      subscriptionType: "channel.subscribe",
      atMs: 1_700_000_000_000,
      userId: "1234",
      userName: "Cool_User",
      tier: "1000",
      isGift,
    } as TwitchEvent;
  }

  it("meldet ein Einzelabo als Alert und Recap", async () => {
    renderHook(() => useTwitchRuntime(true));
    eventCallback()(subEvent(false));
    await waitFor(() => expect(handleTwitchEventForCommunity).toHaveBeenCalledTimes(1));
    expect(publishAlert).toHaveBeenCalledWith("sub", "Neues Abo", "Cool_User (Stufe 1)", {
      user: "Cool_User",
      tier: "1000",
    });
  });

  it("verwirft das is_gift-Zweig-Ereignis — die Gabe selbst meldet schon", async () => {
    renderHook(() => useTwitchRuntime(true));
    // Twitch sendet pro Transaktion EIN subscription.gift und pro beschenktem
    // Abo EIN subscribe mit is_gift=true. Ohne diese Trennung erscheint jede
    // Gabe doppelt: zwei Alerts und zwei Recap-Zeilen.
    eventCallback()(subEvent(true));
    await Promise.resolve();
    expect(publishAlert).not.toHaveBeenCalled();
    expect(handleTwitchEventForCommunity).not.toHaveBeenCalled();
  });
});

describe("use-twitch Raid-Richtung (Generalprobe 16.11.2026)", () => {
  const raid = (outgoing: boolean): TwitchEvent =>
    ({
      eventId: outgoing ? "raid-out" : "raid-in",
      subscriptionType: "channel.raid",
      atMs: 1,
      fromUserId: outgoing ? "4242" : "99",
      fromUserName: outgoing ? "ich" : "raider",
      viewers: 12,
      ...(outgoing ? { outgoing: true, toUserName: "ziel" } : {}),
    }) as TwitchEvent;

  it("eingehender Raid: Alert und Recap", async () => {
    renderHook(() => useTwitchRuntime(true));
    eventCallback()(raid(false));
    await waitFor(() => expect(handleTwitchEventForCommunity).toHaveBeenCalledTimes(1));
    expect(publishAlert).toHaveBeenCalledWith("raid", "Raid", "raider — 12 Viewer", { user: "raider", viewers: 12 });
  });

  it("ausgehender Raid: kein Alert, kein Recap", async () => {
    renderHook(() => useTwitchRuntime(true));
    eventCallback()(raid(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(publishAlert).not.toHaveBeenCalled();
    expect(handleTwitchEventForCommunity).not.toHaveBeenCalled();
  });
});

describe("use-twitch Geschenk-Abo-Routing (§11/§16)", () => {
  it("leitet die Gabe an den Recap-Schreiber weiter und meldet den Alert", async () => {
    renderHook(() => useTwitchRuntime(true));
    eventCallback()(GIFT_EVENT);

    await waitFor(() => expect(handleTwitchEventForCommunity).toHaveBeenCalledTimes(1));
    expect(handleTwitchEventForCommunity).toHaveBeenCalledWith(GIFT_EVENT);
    // Eigene Alert-Art „gift" mit Stückzahl (16.11.2026) statt „sub".
    expect(publishAlert).toHaveBeenCalledWith("gift", "5 Geschenk-Abos", "Cool_User (Stufe 2)", {
      user: "Cool_User",
      tier: "2000",
      count: 5,
    });
    // Der Schreibpfad selbst liegt in use-community (dort bewiesen); use-twitch
    // darf nicht zusätzlich schreiben — ein zweiter Pfad wäre der Doppelzähler.
    expect(recordRecapEventSafely).not.toHaveBeenCalled();
    // Geschenk-Abos werden nicht vorgesprochen (use-tts-Kopf, §07).
    expect(runTtsForResubscription).not.toHaveBeenCalled();
  });

  it("schreibt dasselbe Geschenk-Abo bei Redelivery nur einmal (§11-Dedupe)", async () => {
    renderHook(() => useTwitchRuntime(true));
    const cb = eventCallback();
    const again = { ...GIFT_EVENT, eventId: "gift-dup" };
    cb(again);
    cb({ ...again }); // identische eventId = EventSub-Wiederholung
    await waitFor(() => expect(handleTwitchEventForCommunity).toHaveBeenCalledTimes(1));
    expect(publishAlert).toHaveBeenCalledTimes(1);
  });

  it("behandelt eine anonyme Gabe ohne erfundene Werte", async () => {
    renderHook(() => useTwitchRuntime(true));
    eventCallback()({
      ...GIFT_EVENT,
      eventId: "gift-anon",
      userId: "",
      userName: "anonymous",
      tier: undefined,
      cumulativeTotal: undefined,
      isAnonymous: true,
    });
    await waitFor(() => expect(handleTwitchEventForCommunity).toHaveBeenCalledTimes(1));
    expect(handleTwitchEventForCommunity).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "", userName: "anonymous", count: 5 }),
    );
    // tier fehlt → null → der Alert-Text nennt nur den (anonymen) Absender.
    expect(publishAlert).toHaveBeenCalledWith("gift", "5 Geschenk-Abos", "anonymous", {
      user: "anonymous",
      tier: undefined,
      count: 5,
    });
  });

  it("löst für native Poll-/Prediction-Benachrichtigungen weder Recap noch Alert aus", async () => {
    renderHook(() => useTwitchRuntime(true));
    const cb = eventCallback();
    cb({
      eventId: "poll-1",
      subscriptionType: "channel.poll.begin",
      atMs: 1,
      broadcasterUserId: "4242",
      pollId: "poll-1",
      title: "Pizza?",
      choices: [{ id: "c1", title: "Ja", votes: 0 }],
    });
    cb({
      eventId: "pred-1",
      subscriptionType: "channel.prediction.end",
      atMs: 1,
      broadcasterUserId: "4242",
      predictionId: "pred-1",
      title: "Sushi?",
      outcomes: [{ id: "o1", title: "Ja", users: 1, channelPoints: 10 }],
      status: "resolved",
    });
    cb({
      eventId: "follow-1",
      subscriptionType: "channel.follow",
      atMs: 1,
      userId: "9",
      userName: "nerd",
    });

    // Nur das Follow schreibt über use-community, nie über diesen Pfad.
    await waitFor(() => expect(handleTwitchEventForCommunity).toHaveBeenCalledTimes(1));
    expect(recordRecapEventSafely).not.toHaveBeenCalled();
    expect(publishAlert).toHaveBeenCalledTimes(1); // nur follow
  });

  it("gibt die Resub-Fakte an Recap und TTS weiter (§11)", async () => {
    renderHook(() => useTwitchRuntime(true));
    const resub: TwitchEvent = {
      eventId: "resub-1",
      subscriptionType: "channel.subscription.message",
      atMs: 5,
      userId: "u",
      userName: "viewer",
      message: "14 Monate dabei",
      tier: "3000",
      cumulativeMonths: 14,
      durationMonths: 1,
    };
    eventCallback()(resub);
    await waitFor(() => expect(runTtsForResubscription).toHaveBeenCalledTimes(1));
    expect(runTtsForResubscription).toHaveBeenCalledWith(resub);
    expect(handleTwitchEventForCommunity).toHaveBeenCalledWith(resub);
    expect(recordRecapEventSafely).not.toHaveBeenCalled();
    // Resub-Alert (V2-Parität, 16.11.2026) mit echten Monaten für die Vorlage.
    expect(publishAlert).toHaveBeenCalledWith("resub", "Resub", "viewer — 14 Monate", {
      user: "viewer",
      tier: "3000",
      months: 14,
      streak: undefined,
      message: "14 Monate dabei",
    });
  });
});

describe("Zuschauertext aus Ereignissen läuft durch die Moderation (Audit H1)", () => {
  const BLOCKED = "verboten https://youtu.be/dQw4w9WgXcQ";
  const base = { atMs: 1, userId: "viewer", userName: "Kaktus" };
  const songMapping: RewardMapping = {
    id: "mapping-sr", rewardId: "reward-config", rewardTitle: "Songwunsch", kind: "song-request", enabled: true, createdAtMs: 1,
  };

  beforeEach(() => {
    isViewerTextAllowed.mockImplementation(async (_viewer, text) => !text.includes("verboten"));
    useSoundsStore.getState.mockReturnValue({ rewardMappings: [songMapping] });
  });

  it("gesperrte Reward-Eingabe erreicht weder Alert noch TTS, Aktionen oder Songwunsch", async () => {
    renderHook(() => useTwitchRuntime(true));
    eventCallback()({
      ...base, eventId: "blocked-reward", subscriptionType: "channel.channel_points_custom_reward_redemption.add",
      id: "r1", rewardId: "reward-config", rewardTitle: "Songwunsch", userInput: BLOCKED, status: "unfulfilled",
    });
    await waitFor(() => expect(runSoundForRedemption).toHaveBeenCalled());
    await waitFor(() => expect(handleTwitchEventForCommunity).toHaveBeenCalled());
    expect(isViewerTextAllowed).toHaveBeenCalledWith({ userId: "viewer", displayName: "Kaktus" }, BLOCKED);
    expect(runSongRequestForRedemption).not.toHaveBeenCalled();
    expect(publishAlert).toHaveBeenCalledTimes(1);
    for (const mock of [publishAlert, runTtsForRedemption, runActionsForTwitchEvent, runSoundForRedemption, handleTwitchEventForCommunity]) {
      expect(mock).toHaveBeenCalled();
      expect(JSON.stringify(mock.mock.calls)).not.toContain("verboten");
    }
  });

  it("gesperrter Cheer-Text: Alert und Bits bleiben, der Text fehlt", async () => {
    renderHook(() => useTwitchRuntime(true));
    eventCallback()({ ...base, eventId: "blocked-cheer", subscriptionType: "channel.cheer", bits: 100, message: BLOCKED });
    await waitFor(() => expect(runTtsForCheer).toHaveBeenCalled());
    expect(publishAlert).toHaveBeenCalledWith("bits", "Bits", "Kaktus — 100 Bits", { user: "Kaktus", amount: 100, message: "" });
    for (const mock of [publishAlert, runTtsForCheer, runActionsForTwitchEvent, handleTwitchEventForCommunity]) {
      expect(JSON.stringify(mock.mock.calls)).not.toContain("verboten");
    }
  });

  it("gesperrte Resub-Nachricht wird weder angezeigt noch vorgelesen", async () => {
    renderHook(() => useTwitchRuntime(true));
    eventCallback()({ ...base, eventId: "blocked-resub", subscriptionType: "channel.subscription.message", message: BLOCKED, cumulativeMonths: 3 });
    await waitFor(() => expect(handleTwitchEventForCommunity).toHaveBeenCalled());
    expect(publishAlert).toHaveBeenCalledTimes(1);
    expect(runTtsForResubscription).not.toHaveBeenCalled();
    for (const mock of [publishAlert, runActionsForTwitchEvent, handleTwitchEventForCommunity]) {
      expect(JSON.stringify(mock.mock.calls)).not.toContain("verboten");
    }
  });

  it("erlaubter Text läuft unverändert weiter", async () => {
    renderHook(() => useTwitchRuntime(true));
    eventCallback()({ ...base, eventId: "ok-cheer", subscriptionType: "channel.cheer", bits: 100, message: "gg" });
    await waitFor(() => expect(runTtsForCheer).toHaveBeenCalledWith(expect.objectContaining({ message: "gg" })));
    expect(publishAlert).toHaveBeenCalledWith("bits", "Bits", "Kaktus — 100 Bits", { user: "Kaktus", amount: 100, message: "gg" });
  });
});

describe("Befehle aus dem App-Chatfeld (Live-Test 06.12.2026)", () => {
  function chatCallback(): (msg: NormalizedChatMessage) => void {
    const cb = subscribeChat.mock.calls.at(-1)?.[0];
    if (cb === undefined) throw new Error("use-twitch hat kein Chat-Abo angemeldet");
    return cb;
  }
  const own = (text: string, extra: Partial<NormalizedChatMessage>): NormalizedChatMessage => ({
    id: "local-1",
    messageId: "local-1",
    provider: "twitch",
    userId: "4242",
    displayName: "SirNugg3tron",
    text,
    roles: ["broadcaster"],
    timestampMs: 1,
    isOwnEcho: true,
    ...extra,
  }) as NormalizedChatMessage;

  it("selbst getippter Befehl läuft durch den Befehls-Pfad, aber nicht durch Loyalität oder TTS", async () => {
    renderHook(() => useTwitchRuntime(true));
    chatCallback()(own("!coinflip", { isOwnInput: true }));
    await waitFor(() => expect(runCommandForMessage).toHaveBeenCalledTimes(1));
    expect(noteWatchtimeSeen).not.toHaveBeenCalled();
    expect(runTtsForChatMessage).not.toHaveBeenCalled();
  });

  it("Bot-Antworten (Echo ohne eigene Eingabe) lösen nichts aus", async () => {
    renderHook(() => useTwitchRuntime(true));
    chatCallback()(own("@SirNugg3tron wirft eine Münze: Zahl!", {}));
    await Promise.resolve();
    expect(runCommandForMessage).not.toHaveBeenCalled();
  });
});
