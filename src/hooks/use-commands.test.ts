/**
 * use-commands — Laufzeit-Schwächen, die hier festgenagelt sind.
 *
 * 1. Negativ-Cache für Moderationsregeln: ein defekter Settings-Key durfte
 *    nicht pro Chat-Nachricht einen neuen Read (settingsRepo.getAll) auslösen.
 *    Ehrlichkeit bleibt: es wird weiterhin geworfen → Moderation übersprungen,
 *    kein Regelbestand erfunden, und invalidateRulesCache() hebt das sofort auf.
 * 2. Gezielte Store-Fortschreibung statt `store.load()`: nach einem Commit wird
 *    nur der betroffene Befehl im Store aktualisiert — keine zwei Voll-Reads
 *    (commandsRepo.list + listAliases) pro Befehl/Timer-Lauf, und ein
 *    fehlgeschlagener Commit ändert den Store-Zähler NICHT (§06).
 * 3. Timer-Gatter (Befund 13.11.): timerOnlyWhenLive/timerMinChatMessages
 *    sperren AUSSCHLIESSLICH den Timer-Pfad — ein interaktiver Befehl mit
 *    Live-only-Timer muss offline per Chat antworten können. Rolle und Cooldown
 *    bleiben auf dem Chat-Pfad wirksam.
 * 4. {game}/{title}/{viewers}: gefüllt aus dem echten Helix-Call, TTL-gecacht,
 *    ohne Wert literal — nie "undefined"/"null"/"NaN" im Chat.
 * 5. !vote (§16): Chat-Auslösung des eingebauten Umfrage-Befehls, 1-basierte
 *    Optionsnummer, Policy-Cooldown, ehrliche Fehlerantworten und die Regel,
 *    dass eine eigene Befehlszeile „vote" den Namen vollständig übernimmt.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ChatRole,
  CommandWithTimer,
  ModRule,
  NormalizedChatMessage,
  Poll,
} from "@cactus/contracts";

const {
  commandsRepo,
  loyaltyRepo,
  loyaltyService,
  moderationService,
  obsClient,
  settingsGetAll,
  triggerShoutoutOverlay,
  triggerClipReplayOverlay,
  twitchApi,
  quotesRepo,
  twitchAuth,
  twitchChat,
  recordRecapEventSafely,
  pollsService,
  streamState,
  saveLocalClip,
  realReplay,
} = vi.hoisted(() => ({
  commandsRepo: {
    incrementCount: vi.fn(),
    commitTimer: vi.fn(),
    get: vi.fn(),
    update: vi.fn(),
    list: vi.fn(),
    listAliases: vi.fn(),
  },
  loyaltyRepo: {
    getAccount: vi.fn(),
    listTop: vi.fn(),
    adjust: vi.fn(),
    settleDuel: vi.fn(),
    refundShopSound: vi.fn(),
  },
  loyaltyService: {
    getShop: vi.fn(),
    listShopItems: vi.fn(),
    redeemShopItem: vi.fn(),
  },
  moderationService: {
    loadRules: vi.fn(),
    evaluate: vi.fn(),
    recordAction: vi.fn(),
    loadBotProtection: vi.fn(),
    evaluateBotBurst: vi.fn(),
    loadEscalation: vi.fn(),
    applyEscalation: vi.fn(),
    loadLinkPermitSeconds: vi.fn(),
    permitLinks: vi.fn(),
  },
  obsClient: {
    saveReplayBuffer: vi.fn(),
    request: vi.fn(),
    isConnected: vi.fn(),
  },
  settingsGetAll: vi.fn(),
  triggerShoutoutOverlay: vi.fn(),
  triggerClipReplayOverlay: vi.fn(),
  twitchApi: {
    banUser: vi.fn(),
    timeoutUser: vi.fn(),
    deleteChatMessage: vi.fn(),
    getStreamInfo: vi.fn(),
    createClip: vi.fn(),
    createStreamMarker: vi.fn(),
    startRaid: vi.fn(),
    cancelRaid: vi.fn(),
    sendShoutout: vi.fn(),
    getFollowedSince: vi.fn(),
    getUserId: vi.fn(),
  },
  quotesRepo: { add: vi.fn(), getByNumber: vi.fn(), random: vi.fn(), remove: vi.fn() },
  twitchAuth: { loadConfig: vi.fn() },
  twitchChat: { send: vi.fn() },
  recordRecapEventSafely: vi.fn(),
  pollsService: { list: vi.fn(), vote: vi.fn() },
  saveLocalClip: vi.fn(),
  realReplay: {} as { saveLocalClipIfEnabled: typeof import("@/services/obs/replay-buffer").saveLocalClipIfEnabled },
  /** Kontrollierter Live-Zustand (Befund 13.11.: Chat-Auslösung darf nicht vom Timer-Gatter abhängen). */
  streamState: { live: true, uptimeMs: null as number | null },
}));

vi.mock("@/services/database", () => ({ commandsRepo, loyaltyRepo }));
// useCommandsStore importiert das Repo direkt (nicht über das Barrel).
vi.mock("@/services/database/repositories/commands", () => ({ commandsRepo }));
vi.mock("@/services/moderation", () => ({ moderationService }));
vi.mock("@/services/twitch/api", () => ({ twitchApi, TwitchUserNotFoundError: class TwitchUserNotFoundError extends Error {} }));
vi.mock("@/services/database/repositories/quotes", () => ({ quotesRepo }));
vi.mock("@/services/twitch/auth", () => ({ twitchAuth }));
vi.mock("@/services/twitch/chat", () => ({ twitchChat }));
vi.mock("@/services/community/recap", () => ({ recordRecapEventSafely }));
vi.mock("@/services/community/polls", () => ({ pollsService }));
vi.mock("@/services/community/loyalty", () => ({ loyaltyService }));
vi.mock("@/services/database/repositories/sounds", () => ({ soundsRepo: { get: vi.fn() } }));
vi.mock("@/services/soundboard", () => ({ soundboardService: { pathExists: vi.fn(), play: vi.fn() } }));
vi.mock("@/services/obs/client", () => ({ obsClient }));
// Die Replay-Grenzen laufen echt; nur der Weg von !clip dorthin ist beobachtbar (und je Test ersetzbar).
vi.mock("@/services/obs/replay-buffer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/obs/replay-buffer")>();
  realReplay.saveLocalClipIfEnabled = actual.saveLocalClipIfEnabled;
  return { ...actual, saveLocalClipIfEnabled: saveLocalClip };
});
// Delegiert statt direkt vi.fn: so überleben spyOn/restoreAllMocks anderer Tests die Zuordnung.
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll: () => settingsGetAll(), set: vi.fn(), setMany: vi.fn() } }));
vi.mock("@/services/commands/builtin-policies", () => ({ getBuiltinPolicies: builtinPolicies.get }));
vi.mock("@/services/overlays/pub/chat", () => ({ triggerShoutoutOverlay }));
vi.mock("@/services/overlays/pub/stream", () => ({ triggerClipReplayOverlay }));
vi.mock("./stream-state", () => ({
  isStreamLive: () => streamState.live,
  streamUptimeMs: () => streamState.uptimeMs,
}));

import {
  getCommandTimerDecision,
  resetPendingDuels,
  runCommandForMessage,
  startCommandTimers,
} from "./use-commands";
import { decideChatModeration, enforceChatModeration, invalidateRulesCache } from "@/services/moderation/gate";
import { BUILTIN_COMMAND_KEYS, resolveBuiltinPolicies } from "@cactus/contracts";
import { useCommandsStore } from "@/stores/useCommandsStore";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { settingsRepo } from "@/services/database/repositories/settings";
import { REPLAY_CHAT_INTERVAL_MS, resetReplayGuard } from "@/services/obs/replay-buffer";
import { soundsRepo } from "@/services/database/repositories/sounds";
import { soundboardService } from "@/services/soundboard";
import { toast } from "@/components/ui/toast";
import { TwitchApiError } from "@/services/twitch/api-error";

function makeCommand(patch: Partial<CommandWithTimer> = {}): CommandWithTimer {
  return {
    id: "cmd-ping",
    name: "ping",
    response: "pong ({count})",
    count: 41,
    enabled: true,
    userLevel: "everyone",
    cooldownSeconds: 0,
    origin: "custom",
    createdAtMs: 1,
    updatedAtMs: 1,
    timerEnabled: false,
    timerIntervalMinutes: 30,
    timerInitialDelayMinutes: 0,
    timerMinChatMessages: 0,
    timerOnlyWhenLive: false,
    timerRandomDelayMinutes: 0,
    timerLastRunAt: null,
    ...patch,
  };
}

function makeMessage(
  text: string,
  userId = "user-1",
  roles: ChatRole[] = ["everyone"],
): NormalizedChatMessage {
  return {
    id: `twitch:${userId}:${text}`,
    provider: "twitch",
    channelId: "4242",
    channelName: "kanal",
    messageId: `msg-${userId}-${text}`,
    userId,
    displayName: "Zuschauer",
    roles,
    text,
    timestampMs: 1_700_000_000_000,
  };
}

const RULES: ModRule[] = [];
// Eingebaute Befehle: Standardregeln, in einzelnen Tests überschrieben.
const builtinPolicies = vi.hoisted(() => ({ get: vi.fn() }));
let stopTimers: (() => void) | undefined;
const BASE_MS = Date.parse("2026-11-11T20:00:00Z");

/** Entscheidung und Maßnahme nacheinander; true = eine Maßnahme bei Twitch gelang. */
async function moderateAndEnforce(message: NormalizedChatMessage): Promise<boolean> {
  const decision = await decideChatModeration(message);
  return decision === null ? false : enforceChatModeration(message, decision);
}

beforeEach(() => {
  // Die Tests rufen Befehle direkt hintereinander auf: Cooldowns aus, ein eigener Test prüft die Standards.
  builtinPolicies.get.mockImplementation(async () =>
    resolveBuiltinPolicies(Object.fromEntries(BUILTIN_COMMAND_KEYS.filter((key) => key !== "vote").map((key) => [key, { cooldownSeconds: 0 }]))),
  );
  vi.useFakeTimers();
  vi.setSystemTime(new Date(BASE_MS));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  invalidateRulesCache();
  resetPendingDuels();

  streamState.live = true;
  streamState.uptimeMs = null;
  commandsRepo.incrementCount.mockReset();
  commandsRepo.commitTimer.mockReset().mockResolvedValue(undefined);
  commandsRepo.get.mockReset();
  commandsRepo.update.mockReset();
  commandsRepo.list.mockReset();
  commandsRepo.listAliases.mockReset();
  loyaltyRepo.getAccount.mockReset();
  loyaltyRepo.listTop.mockReset();
  loyaltyRepo.adjust.mockReset();
  loyaltyRepo.refundShopSound.mockReset().mockResolvedValue(undefined);
  loyaltyRepo.settleDuel.mockReset().mockResolvedValue({ ok: true });
  twitchApi.getUserId.mockReset().mockImplementation(async (login: string) => `id-${login}`);
  loyaltyService.getShop.mockReset();
  loyaltyService.listShopItems.mockReset();
  loyaltyService.redeemShopItem.mockReset();
  moderationService.loadRules.mockReset();
  moderationService.evaluate.mockReset();
  moderationService.recordAction.mockReset();
  moderationService.loadBotProtection.mockReset();
  moderationService.evaluateBotBurst.mockReset();
  moderationService.loadEscalation.mockReset();
  moderationService.applyEscalation.mockReset();
  moderationService.loadLinkPermitSeconds.mockReset();
  moderationService.permitLinks.mockReset();
  obsClient.saveReplayBuffer.mockReset();
  obsClient.isConnected.mockReset().mockReturnValue(true);
  obsClient.request.mockReset().mockImplementation(async (type: string) =>
    type === "GetStats" ? { availableDiskSpace: 500_000 } : { outputActive: true },
  );
  settingsGetAll.mockReset().mockResolvedValue({});
  resetReplayGuard();
  triggerShoutoutOverlay.mockReset();
  triggerClipReplayOverlay.mockReset();
  twitchApi.banUser.mockReset();
  twitchApi.timeoutUser.mockReset();
  twitchApi.deleteChatMessage.mockReset();
  twitchApi.getStreamInfo.mockReset();
  twitchApi.createClip.mockReset();
  twitchApi.createStreamMarker.mockReset();
  twitchApi.startRaid.mockReset();
  twitchApi.cancelRaid.mockReset();
  twitchApi.sendShoutout.mockReset();
  pollsService.list.mockReset();
  pollsService.vote.mockReset();
  saveLocalClip.mockReset().mockResolvedValue({ kind: "off" });
  twitchAuth.loadConfig.mockReset();
  twitchChat.send.mockReset();
  recordRecapEventSafely.mockReset();

  recordRecapEventSafely.mockResolvedValue(undefined);
  moderationService.loadRules.mockResolvedValue(RULES);
  moderationService.loadBotProtection.mockResolvedValue({
    enabled: false,
    windowSeconds: 15,
    minUniqueUsers: 4,
    action: "timeout",
    timeoutSeconds: 600,
  });
  moderationService.evaluateBotBurst.mockReturnValue(null);
  twitchChat.send.mockReturnValue(undefined);
  useCommandsStore.setState({ items: [], aliases: [], error: null, saveError: null, loading: false });
  useConnectionStore.getState().resetAll();
});

afterEach(() => {
  stopTimers?.();
  stopTimers = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("!redeem shop and soundboard", () => {
  const reward = { id: "reward1", code: "hydrate", title: "Water break", enabled: true, cost: 100, soundId: "sound1" };
  const sound = { id: "sound1", name: "Chime", enabled: true, path: "/sounds/chime.wav", volume: 0.7, createdAtMs: 1 };
  const account = { userId: "user-1", displayName: "Zuschauer", points: 130, earnedTotal: 130, redeemedTotal: 0, updatedAtMs: 1 };

  beforeEach(async () => {
    const { loyaltyService: realLoyalty } = await vi.importActual<typeof import("@/services/community/loyalty")>("@/services/community/loyalty");
    loyaltyService.getShop.mockImplementation(() => realLoyalty.getShop());
    loyaltyService.listShopItems.mockImplementation(() => realLoyalty.listShopItems());
    loyaltyService.redeemShopItem.mockImplementation((...args: Parameters<typeof realLoyalty.redeemShopItem>) => realLoyalty.redeemShopItem(...args));
    vi.spyOn(settingsRepo, "getAll").mockResolvedValue({ "community.loyalty.enabled": false, "community.loyalty.shop": [reward] });
    loyaltyRepo.getAccount.mockResolvedValue(account);
    loyaltyRepo.adjust.mockResolvedValue({ ...account, points: 30, redeemedTotal: 100 });
    vi.mocked(soundsRepo.get).mockReset().mockResolvedValue(sound);
    vi.mocked(soundboardService.pathExists).mockReset().mockResolvedValue(true);
    vi.mocked(soundboardService.play).mockReset().mockImplementation(async (_sound, onPlaying) => { onPlaying?.(); });
    vi.spyOn(toast, "error").mockImplementation(() => "loyalty-error");
  });

  it("hides rewards and rejects redemptions when the shop is explicitly off", async () => {
    vi.mocked(settingsRepo.getAll).mockResolvedValue({
      "community.loyalty.enabled": true,
      "community.loyalty.shopEnabled": false,
      "community.loyalty.shop": [reward],
    });

    await runCommandForMessage(makeMessage("!redeem"));
    await runCommandForMessage(makeMessage("!redeem hydrate"));

    expect(twitchChat.send.mock.calls).toEqual([
      ["@Zuschauer Der Punkte-Shop ist deaktiviert.", { repeatKey: "redeem-disabled" }],
      ["@Zuschauer Der Punkte-Shop ist deaktiviert.", { repeatKey: "redeem-disabled" }],
    ]);
    expect(loyaltyRepo.getAccount).not.toHaveBeenCalled();
    expect(loyaltyRepo.adjust).not.toHaveBeenCalled();
    expect(soundsRepo.get).not.toHaveBeenCalled();
    expect(soundboardService.play).not.toHaveBeenCalled();
  });

  it("dispatches once after an existing shop reward's debit commits", async () => {
    let commitDebit!: (value: typeof account) => void;
    loyaltyRepo.adjust.mockImplementationOnce(() => new Promise<typeof account>((resolve) => { commitDebit = resolve; }));

    const command = runCommandForMessage(makeMessage("!redeem hydrate"));
    await vi.waitFor(() => expect(loyaltyRepo.adjust).toHaveBeenCalledWith("user-1", -100, "redeem:hydrate", "Zuschauer", { ledgerId: expect.any(String) }));
    expect(soundsRepo.get).toHaveBeenCalledOnce();
    expect(soundboardService.play).not.toHaveBeenCalled();
    expect(twitchChat.send).not.toHaveBeenCalled();

    commitDebit({ ...account, points: 30, redeemedTotal: 100 });
    await command;
    await vi.waitFor(() => expect(soundboardService.play).toHaveBeenCalledExactlyOnceWith(sound, expect.any(Function), { allowLocalFallback: false }));
    expect(loyaltyRepo.adjust).toHaveBeenCalledOnce();
    expect(twitchChat.send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('"Water break" für 100 Punkte eingelöst! Rest: 30.'));
  });

  it("skips playback when a concurrent redemption leaves too few points", async () => {
    loyaltyRepo.adjust.mockRejectedValueOnce(new Error("insufficient points"));
    await runCommandForMessage(makeMessage("!redeem hydrate"));
    expect(twitchChat.send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Zu wenig Punkte"), { repeatKey: "insufficient:user-1" });
    expect(loyaltyRepo.refundShopSound).not.toHaveBeenCalled();
    expect(soundboardService.play).not.toHaveBeenCalled();
  });

  it.each([
    ["deleted sound", null, true],
    ["disabled sound", { ...sound, enabled: false }, true],
    ["missing file", sound, false],
  ] as const)("rejects a %s before charging points", async (_case, entry, fileExists) => {
    vi.mocked(soundsRepo.get).mockResolvedValueOnce(entry);
    vi.mocked(soundboardService.pathExists).mockResolvedValueOnce(fileExists);
    await runCommandForMessage(makeMessage("!redeem hydrate"));

    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("nicht verfügbar")));
    expect(loyaltyRepo.adjust).not.toHaveBeenCalled();
    expect(twitchChat.send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("keine Punkte abgezogen"));
    expect(soundboardService.play).not.toHaveBeenCalled();
  });

  it.each(["decoder", "cancelled"])("erstattet die konkrete Abbuchung einmal (%s)", async mode => {
    if (mode === "decoder") vi.mocked(soundboardService.play).mockRejectedValueOnce(new Error("decoder"));
    else vi.mocked(soundboardService.play).mockResolvedValueOnce(undefined);
    await runCommandForMessage(makeMessage("!redeem hydrate"));
    expect(loyaltyRepo.adjust).toHaveBeenCalledOnce();
    const debitId = loyaltyRepo.adjust.mock.calls[0]?.[4].ledgerId;
    expect(loyaltyRepo.refundShopSound).toHaveBeenCalledExactlyOnceWith("user-1", debitId, 100);
    expect(twitchChat.send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Punkte wurden erstattet"));
  });

  it("bestätigt eine fehlgeschlagene Erstattung nicht", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(soundboardService.play).mockRejectedValueOnce(new Error("decoder"));
    loyaltyRepo.refundShopSound.mockRejectedValueOnce(new Error("disk full"));
    await runCommandForMessage(makeMessage("!redeem hydrate"));
    expect(twitchChat.send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Erstattung ist unbestätigt"));
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Punktestand prüfen"));
  });

  it("löst auch eine Prämie ohne Sound normal ein", async () => {
    vi.mocked(settingsRepo.getAll).mockResolvedValue({ "community.loyalty.shop": [{ ...reward, soundId: "" }] });
    await runCommandForMessage(makeMessage("!redeem hydrate"));
    expect(twitchChat.send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Rest: 30"));
    expect(soundboardService.play).not.toHaveBeenCalled();
  });
});

describe("Eskalation und !permit in der Chat-Pipeline", () => {
  const rule = { id: "r1", kind: "length", enabled: true, action: "delete", params: { maxLength: 10 } } as const;

  it("nimmt die Maßnahme der Eskalationsleiter statt der Regel-Aktion", async () => {
    vi.mocked(moderationService.loadRules).mockResolvedValue([rule]);
    vi.mocked(moderationService.evaluate).mockReturnValue([
      { ruleId: "r1", kind: "length", reason: "zu lang", action: "delete" },
    ]);
    moderationService.loadEscalation.mockResolvedValue({ enabled: true, resetMinutes: 30, steps: [{ action: "delete" }] });
    moderationService.applyEscalation.mockReturnValue({ action: "timeout", timeoutSeconds: 600 });
    vi.mocked(twitchApi.timeoutUser).mockResolvedValue(undefined);

    await expect(moderateAndEnforce(makeMessage("viel zu lange nachricht", "spammer"))).resolves.toBe(true);

    expect(twitchApi.timeoutUser).toHaveBeenCalledWith("spammer", 600, "zu lang");
    expect(twitchApi.deleteChatMessage).not.toHaveBeenCalled();
  });

  it("fällt auf die Regel-Aktion zurück, wenn die Leiter nicht lesbar ist", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(moderationService.loadRules).mockResolvedValue([rule]);
    vi.mocked(moderationService.evaluate).mockReturnValue([
      { ruleId: "r1", kind: "length", reason: "zu lang", action: "delete" },
    ]);
    moderationService.loadEscalation.mockRejectedValue(new Error("kaputt"));
    vi.mocked(twitchApi.deleteChatMessage).mockResolvedValue(undefined);

    await moderateAndEnforce(makeMessage("viel zu lange nachricht", "spammer"));

    expect(twitchApi.deleteChatMessage).toHaveBeenCalled();
  });

  it("!permit gibt Links nur für gültige Namen frei", async () => {
    moderationService.loadLinkPermitSeconds.mockResolvedValue(90);
    await runCommandForMessage(makeMessage("!permit Anna", "mod-1", ["moderator"]));
    expect(moderationService.permitLinks).toHaveBeenCalledWith("Anna", 90);
    expect(twitchChat.send).toHaveBeenLastCalledWith("@Anna darf jetzt 90 Sekunden lang Links posten.");

    moderationService.permitLinks.mockClear();
    await runCommandForMessage(makeMessage("!permit /ban", "mod-1", ["moderator"]));
    expect(moderationService.permitLinks).not.toHaveBeenCalled();
    expect(twitchChat.send).toHaveBeenLastCalledWith(expect.stringContaining("Nutzung: !permit"));
  });

  it("!permit bleibt der Moderation vorbehalten", async () => {
    await runCommandForMessage(makeMessage("!permit Anna", "viewer-1"));
    expect(moderationService.permitLinks).not.toHaveBeenCalled();
  });
});

describe("getRulesCached — Negativ-Cache bei Lesefehlern (§06, Befund 11.11.)", () => {
  it("liest bei wiederholtem Fehler nur einmal pro TTL und überspringt die Moderation ehrlich", async () => {
    const broken = new Error('settings key "moderation.rules" does not hold a rule list');
    vi.mocked(moderationService.loadRules).mockRejectedValue(broken);

    for (let i = 0; i < 5; i += 1) {
      await expect(moderateAndEnforce(makeMessage(`spam ${i}`))).resolves.toBe(false);
    }

    expect(moderationService.loadRules).toHaveBeenCalledTimes(1);
    // Kein Regelbestand erfunden, keine Aktion ausgelöst.
    expect(moderationService.evaluate).not.toHaveBeenCalled();
    expect(twitchApi.deleteChatMessage).not.toHaveBeenCalled();
    expect(twitchApi.timeoutUser).not.toHaveBeenCalled();
    expect(twitchApi.banUser).not.toHaveBeenCalled();
  });

  it("liest nach Ablauf der TTL wieder (Fehler ist nicht dauerhaft zementiert)", async () => {
    vi.mocked(moderationService.loadRules).mockRejectedValue(new Error("defekt"));
    await moderateAndEnforce(makeMessage("eins"));
    await vi.advanceTimersByTimeAsync(9_000);
    await moderateAndEnforce(makeMessage("zwei"));
    expect(moderationService.loadRules).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_500); // > 10 s seit dem ersten Fehler
    await moderateAndEnforce(makeMessage("drei"));
    expect(moderationService.loadRules).toHaveBeenCalledTimes(2);
  });

  it("invalidateRulesCache() verwirft auch den Negativ-Cache (Reparatur wirkt sofort)", async () => {
    vi.mocked(moderationService.loadRules).mockRejectedValue(new Error("defekt"));
    await moderateAndEnforce(makeMessage("eins"));
    expect(moderationService.loadRules).toHaveBeenCalledTimes(1);

    invalidateRulesCache();
    vi.mocked(moderationService.loadRules).mockResolvedValue(RULES);
    await moderateAndEnforce(makeMessage("zwei"));
    expect(moderationService.loadRules).toHaveBeenCalledTimes(2);
  });

  it("der Positiv-Pfad bleibt gecacht (kein Read pro Nachricht)", async () => {
    await moderateAndEnforce(makeMessage("eins"));
    await moderateAndEnforce(makeMessage("zwei"));
    expect(moderationService.loadRules).toHaveBeenCalledTimes(1);
  });
});

describe("Befehls-Commit schreibt den Store gezielt fort (Befund 11.11.)", () => {
  it("vergibt fortlaufende Nummern an zwei gleichzeitige Zuschauer", async () => {
    useCommandsStore.setState({ items: [makeCommand()] });
    await Promise.all(["a", "b"].map(id => runCommandForMessage(makeMessage("!ping", id))));
    expect(twitchChat.send.mock.calls.map(call => call[0])).toEqual(["pong (42)", "pong (43)"]);
    expect(useCommandsStore.getState().items[0]?.count).toBe(43);
  });

  it("wartet mit der nächsten Chatnummer bis der laufende Timer gespeichert ist", async () => {
    useConnectionStore.getState().setTwitch("chat", "connected");
    useCommandsStore.setState({ items: [makeCommand({ timerEnabled: true, timerIntervalMinutes: 0 })] });
    let unlock!: () => void;
    const gate = new Promise<void>(resolve => { unlock = resolve; });
    commandsRepo.commitTimer.mockReturnValueOnce(gate);
    stopTimers = startCommandTimers();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(commandsRepo.commitTimer).toHaveBeenCalledOnce();
    const chat = runCommandForMessage(makeMessage("!ping", "viewer"));
    await vi.advanceTimersByTimeAsync(0);
    expect(twitchChat.send).toHaveBeenCalledOnce();
    unlock();
    await chat;
    expect(twitchChat.send.mock.calls.map(call => call[0])).toEqual(["pong (42)", "pong (43)"]);
    expect(useCommandsStore.getState().items[0]?.count).toBe(43);
  });

  it("erhöht nur den betroffenen Eintrag und liest die Tabelle NICHT neu", async () => {
    const command = makeCommand();
    useCommandsStore.setState({ items: [command, makeCommand({ id: "cmd-andere", name: "discord" })] });
    vi.mocked(commandsRepo.incrementCount).mockResolvedValue(undefined);

    await runCommandForMessage(makeMessage("!ping"));

    expect(twitchChat.send).toHaveBeenCalledWith("pong (42)");
    expect(commandsRepo.incrementCount).toHaveBeenCalledWith("cmd-ping");
    const items = useCommandsStore.getState().items;
    expect(items[0]?.count).toBe(42);
    expect(items[1]?.count).toBe(41); // anderer Befehl unverändert
    expect(commandsRepo.list).not.toHaveBeenCalled();
    expect(commandsRepo.listAliases).not.toHaveBeenCalled();
  });

  it("zählt mehrere Läufe relativ weiter (kein Überschreiben mit einem Snapshot-Stand)", async () => {
    useCommandsStore.setState({ items: [makeCommand()] });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    await runCommandForMessage(makeMessage("!ping", "user-1"));
    await runCommandForMessage(makeMessage("!ping", "user-2"));
    await runCommandForMessage(makeMessage("!ping", "user-3"));

    expect(commandsRepo.incrementCount).toHaveBeenCalledTimes(3);
    expect(useCommandsStore.getState().items[0]?.count).toBe(44);
    expect(commandsRepo.list).not.toHaveBeenCalled();
  });

  it("ändert den Zähler nicht, wenn der DB-Commit fehlschlägt (§06)", async () => {
    useCommandsStore.setState({ items: [makeCommand()] });
    vi.mocked(commandsRepo.incrementCount).mockRejectedValue(new Error("db locked"));

    await runCommandForMessage(makeMessage("!ping"));

    expect(twitchChat.send).toHaveBeenCalledTimes(1); // Versand fand statt
    expect(useCommandsStore.getState().items[0]?.count).toBe(41); // kein Schein-Zähler
  });

  it("ändert den Zähler nicht, wenn der Versand fehlschlägt (§12: kein Commit)", async () => {
    useCommandsStore.setState({ items: [makeCommand()] });
    vi.mocked(twitchChat.send).mockImplementation(() => {
      throw new Error("not connected");
    });

    await runCommandForMessage(makeMessage("!ping"));

    expect(commandsRepo.incrementCount).not.toHaveBeenCalled();
    expect(useCommandsStore.getState().items[0]?.count).toBe(41);
  });
});

describe("Timer-Commit schreibt den Store gezielt fort (Befund 11.11.)", () => {
  it("übernimmt count + timerLastRunAt aus dem DB-Commit ohne Voll-Reload", async () => {
    const timer = makeCommand({
      id: "cmd-timer",
      name: "reminder",
      response: "denk dran",
      count: 7,
      timerEnabled: true,
      timerIntervalMinutes: 0,
      timerInitialDelayMinutes: 0,
      timerLastRunAt: null,
    });
    useCommandsStore.setState({ items: [timer] });
    useConnectionStore.getState().setTwitch("chat", "connected");
    twitchAuth.loadConfig.mockRejectedValue(new Error("keine Konfiguration"));
    stopTimers = startCommandTimers();
    await vi.advanceTimersByTimeAsync(15_000);
    for (let i = 0; i < 30; i += 1) await Promise.resolve();

    expect(twitchChat.send).toHaveBeenCalledWith("denk dran");
    expect(commandsRepo.commitTimer).toHaveBeenCalledExactlyOnceWith(timer.id, BASE_MS + 15_000);
    expect(commandsRepo.update).not.toHaveBeenCalled();
    const item = useCommandsStore.getState().items[0];
    expect(item?.count).toBe(8);
    expect(item?.timerLastRunAt).toBe(BASE_MS + 15_000);
    expect(commandsRepo.list).not.toHaveBeenCalled();
    expect(commandsRepo.listAliases).not.toHaveBeenCalled();
  });

  it("committet nicht, wenn der Versand scheitert (Retry-Semantik §12)", async () => {
    const timer = makeCommand({
      id: "cmd-timer2",
      name: "reminder2",
      response: "text",
      timerEnabled: true,
      timerIntervalMinutes: 0,
    });
    useCommandsStore.setState({ items: [timer] });
    useConnectionStore.getState().setTwitch("chat", "connected");
    twitchAuth.loadConfig.mockRejectedValue(new Error("keine Konfiguration"));
    twitchChat.send.mockImplementation(() => {
      throw new Error("not connected");
    });

    stopTimers = startCommandTimers();
    await vi.advanceTimersByTimeAsync(15_000);
    for (let i = 0; i < 30; i += 1) await Promise.resolve();

    expect(twitchChat.send).toHaveBeenCalledWith("text");
    expect(commandsRepo.commitTimer).not.toHaveBeenCalled();
    expect(commandsRepo.update).not.toHaveBeenCalled();
    expect(useCommandsStore.getState().items[0]?.count).toBe(timer.count);
  });
});

it("Timer erreicht die Startfrist und behält die nächste Fälligkeit nach Scheduler-Neustart", async () => {
  let row = makeCommand({
    id: "scheduled", response: "Timer", timerEnabled: true,
    timerInitialDelayMinutes: 1, timerIntervalMinutes: 1, timerRandomDelayMinutes: 1,
  });
  useConnectionStore.getState().setTwitch("chat", "connected");
  useCommandsStore.setState({ items: [row] });
  commandsRepo.commitTimer.mockImplementation(async (_id: string, at: number) => {
    row = { ...row, count: row.count + 1, timerLastRunAt: at };
  });
  twitchAuth.loadConfig.mockResolvedValue({ channelName: "channel" });
  stopTimers = startCommandTimers();

  await vi.advanceTimersByTimeAsync(74_999);
  expect(twitchChat.send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(twitchChat.send).toHaveBeenCalledExactlyOnceWith("Timer");
  const firstRun = row.timerLastRunAt ?? 0;
  const next = getCommandTimerDecision(row, firstRun + 60_000);
  expect(next).toEqual({ due: false, reason: "random-delay", nextEarliestMs: firstRun + 119_222 });

  stopTimers();
  stopTimers = startCommandTimers();
  expect(getCommandTimerDecision(row, firstRun + 90_000)).toEqual(next);
  await vi.advanceTimersByTimeAsync(119_999);
  expect(twitchChat.send).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(twitchChat.send).toHaveBeenCalledTimes(2);
  expect(row.timerLastRunAt).toBe(firstRun + 120_000);
});

/* ── Befund 13.11.: Live-only-Gatter dürfen die Chat-Auslösung nicht sperren ── */

describe("Timer-Gatter wirken nur im Timer-Pfad (§12, Befund 13.11.)", () => {
  it("ein Befehl mit Live-only-Timer antwortet offline weiterhin per Chat", async () => {
    streamState.live = false;
    useCommandsStore.setState({
      items: [makeCommand({ timerEnabled: true, timerOnlyWhenLive: true })],
    });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    await runCommandForMessage(makeMessage("!ping"));

    // Vor dem Fix blockierte canRunCommand mit reason "not-live" — derselbe
    // Pfad, den die Chat-Auslösung benutzt: ein interaktiver Befehl war tot.
    expect(twitchChat.send).toHaveBeenCalledWith("pong (42)");
    expect(commandsRepo.incrementCount).toHaveBeenCalledWith("cmd-ping");
  });

  it("zu wenig Chat-Aktivität (timerMinChatMessages) blockiert ebenfalls nicht die Chat-Auslösung", async () => {
    streamState.live = true; // nur das Aktivitäts-Gatter soll prüfen
    useCommandsStore.setState({
      items: [makeCommand({ timerEnabled: true, timerMinChatMessages: 5 })],
    });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    await runCommandForMessage(makeMessage("!ping")); // chatCounts ist leer (0 < 5)

    expect(twitchChat.send).toHaveBeenCalledWith("pong (42)");
  });

  it("Rolle und Cooldown bleiben auf dem Chat-Pfad wirksam (nur die Timer-Gatter fallen weg)", async () => {
    useCommandsStore.setState({
      items: [
        makeCommand({
          timerEnabled: true,
          timerOnlyWhenLive: true,
          userLevel: "moderator",
          cooldownSeconds: 30,
        }),
      ],
    });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    await runCommandForMessage(makeMessage("!ping", "viewer")); // Rollen: everyone
    expect(twitchChat.send).not.toHaveBeenCalled();

    await runCommandForMessage(makeMessage("!ping", "mod-1", ["moderator"]));
    expect(twitchChat.send).toHaveBeenCalledTimes(1);

    // Cooldown desselben Nutzers: zweiter Aufruf sofort → abgelehnt, still.
    await runCommandForMessage(makeMessage("!ping", "mod-1", ["moderator"]));
    expect(twitchChat.send).toHaveBeenCalledTimes(1);
  });

  it("der Timer-Pfad bleibt offline gesperrt (Gatter gilt weiterhin für Timer)", async () => {
    streamState.live = false;
    useCommandsStore.setState({
      items: [
        makeCommand({
          id: "cmd-timer-live",
          name: "reminder",
          response: "denk dran",
          timerEnabled: true,
          timerOnlyWhenLive: true,
          timerIntervalMinutes: 0,
        }),
      ],
    });
    useConnectionStore.getState().setTwitch("chat", "connected");
    twitchAuth.loadConfig.mockRejectedValue(new Error("keine Konfiguration"));

    stopTimers = startCommandTimers();
    await vi.advanceTimersByTimeAsync(60_000);
    for (let i = 0; i < 30; i += 1) await Promise.resolve();

    expect(twitchChat.send).not.toHaveBeenCalled();
    expect(commandsRepo.update).not.toHaveBeenCalled();
  });
});

/* ── Vorlagenwerte {game}/{title}/{viewers} ───────────────────────────── */

function streamInfo(patch: { live: boolean; title?: string; gameName?: string; viewerCount?: number | null }) {
  return {
    live: patch.live,
    startedAtMs: patch.live ? 1_700_000_000_000 : null,
    title: patch.title ?? "",
    gameName: patch.gameName ?? "",
    viewerCount: patch.viewerCount ?? null,
  };
}

describe("Vorlagenwerte {game}/{title}/{viewers} aus der Stream-Info (§12)", () => {
  /**
   * Der Stream-Info-Cache lebt im Modul (60-s-TTL, kein Reload pro Nachricht).
   * Jede Szene startet deshalb eine Stunde später als die vorige — sonst läge
   * beim Testbeginn noch ein Treffer aus der vorigen Szene im Cache.
   */
  let sceneSlot = 0;
  beforeEach(() => {
    sceneSlot += 1;
    vi.setSystemTime(new Date(BASE_MS + sceneSlot * 3_600_000));
  });

  it("füllt alle drei aus der echten Helix-Antwort", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getStreamInfo.mockResolvedValue(
      streamInfo({ live: true, title: "Nachtlauf", gameName: "Splatterhouse", viewerCount: 128 }),
    );
    useCommandsStore.setState({
      items: [makeCommand({ name: "stream", response: "{game}: {title} — {viewers} Viewer" })],
    });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    await runCommandForMessage(makeMessage("!stream"));

    expect(twitchApi.getStreamInfo).toHaveBeenCalledTimes(1);
    expect(twitchChat.send).toHaveBeenCalledWith("Splatterhouse: Nachtlauf — 128 Viewer");
  });

  it("0 Viewer ist ein Wert, kein fehlender Wert", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getStreamInfo.mockResolvedValue(streamInfo({ live: true, viewerCount: 0 }));
    useCommandsStore.setState({ items: [makeCommand({ name: "v", response: "Zuschauer: {viewers}" })] });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    await runCommandForMessage(makeMessage("!v"));

    expect(twitchChat.send).toHaveBeenCalledWith("Zuschauer: 0");
  });

  it("ein Cache-Fenster bedient mehrere Nachrichten (kein Helix-Call pro Befehl)", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getStreamInfo.mockResolvedValue(
      streamInfo({ live: true, gameName: "Splatterhouse", title: "Nachtlauf", viewerCount: 12 }),
    );
    useCommandsStore.setState({ items: [makeCommand({ name: "v", response: "{viewers}" })] });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    await runCommandForMessage(makeMessage("!v", "user-1"));
    await runCommandForMessage(makeMessage("!v", "user-2"));
    await vi.advanceTimersByTimeAsync(30_000); // innerhalb der 60-s-TTL
    await runCommandForMessage(makeMessage("!v", "user-3"));

    expect(twitchApi.getStreamInfo).toHaveBeenCalledTimes(1);
    expect(twitchChat.send).toHaveBeenCalledTimes(3);
  });

  it("ein schneller Doppelaufruf desselben Nutzers antwortet nur einmal und teilt den einen Call", async () => {
    // Der Netzwerk-Await darf kein Cooldown-Fenster öffnen: zwei Nachrichten
    // dürfen nicht beide „noch nicht gelaufen" prüfen und dann doppelt antworten.
    useConnectionStore.getState().setTwitch("api", "connected");
    const deferred = { resolve: null as ((value: unknown) => void) | null };
    twitchApi.getStreamInfo.mockImplementation(
      () =>
        new Promise((resolve) => {
          deferred.resolve = resolve;
        }),
    );
    useCommandsStore.setState({
      items: [makeCommand({ name: "v", response: "{game}", cooldownSeconds: 30 })],
    });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    const erste = runCommandForMessage(makeMessage("!v", "user-1"));
    const zweite = runCommandForMessage(makeMessage("!v", "user-1"));
    deferred.resolve?.(streamInfo({ live: true, gameName: "Splatterhouse" }));
    await Promise.all([erste, zweite]);

    expect(twitchApi.getStreamInfo).toHaveBeenCalledTimes(1);
    expect(twitchChat.send).toHaveBeenCalledExactlyOnceWith("Splatterhouse");
  });

  it("nach der TTL wird neu gefragt, und ein Fehler liefert keine erfundenen Werte", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getStreamInfo.mockResolvedValue(
      streamInfo({ live: true, gameName: "Splatterhouse", title: "Nachtlauf", viewerCount: 12 }),
    );
    useCommandsStore.setState({ items: [makeCommand({ name: "v", response: "{game}" })] });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    await runCommandForMessage(makeMessage("!v", "user-1"));
    await vi.advanceTimersByTimeAsync(60_001);
    twitchApi.getStreamInfo.mockRejectedValue(new Error("HTTP 503"));
    await runCommandForMessage(makeMessage("!v", "user-2"));

    expect(twitchApi.getStreamInfo).toHaveBeenCalledTimes(2);
    expect(twitchChat.send).toHaveBeenNthCalledWith(1, "Splatterhouse");
    // Kein alter Stand und kein "undefined" — der Platzhalter bleibt stehen.
    expect(twitchChat.send).toHaveBeenNthCalledWith(2, "{game}");
  });

  it("offline gibt es keine Stream-Werte (kein Titel, keine Kategorie, keine Zahl)", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getStreamInfo.mockResolvedValue(streamInfo({ live: false }));
    useCommandsStore.setState({
      items: [makeCommand({ name: "v", response: "{game} · {title} · {viewers}" })],
    });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    await runCommandForMessage(makeMessage("!v"));

    expect(twitchChat.send).toHaveBeenCalledWith("{game} · {title} · {viewers}");
    expect(String(twitchChat.send.mock.calls[0]?.[0])).not.toMatch(/undefined|null|NaN/);
  });

  it("ohne verbundene API wird Stream-Info nicht abgefragt", async () => {
    // useConnectionStore wird pro Test zurückgesetzt — API ist nicht verbunden.
    useCommandsStore.setState({ items: [makeCommand({ name: "v", response: "{game} {viewers}" })] });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    await runCommandForMessage(makeMessage("!v"));

    expect(twitchApi.getStreamInfo).not.toHaveBeenCalled();
    expect(twitchChat.send).toHaveBeenCalledWith("{game} {viewers}");
  });

  it("Vorlagen ohne Stream-Platzhalter lösen keinen Helix-Call aus", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    useCommandsStore.setState({ items: [makeCommand()] }); // "pong ({count})"
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    await runCommandForMessage(makeMessage("!ping"));

    expect(twitchApi.getStreamInfo).not.toHaveBeenCalled();
  });

  it("der Timer-Pfad füllt dieselben Werte", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    useConnectionStore.getState().setTwitch("chat", "connected");
    twitchApi.getStreamInfo.mockResolvedValue(streamInfo({ live: true, gameName: "Splatterhouse", viewerCount: 7 }));
    twitchAuth.loadConfig.mockRejectedValue(new Error("keine Konfiguration"));
    const timer = makeCommand({
      id: "cmd-timer-stream",
      name: "streamtimer",
      response: "{game} — {viewers}",
      timerEnabled: true,
      timerIntervalMinutes: 0,
    });
    useCommandsStore.setState({ items: [timer] });

    stopTimers = startCommandTimers();
    await vi.advanceTimersByTimeAsync(15_000);
    for (let i = 0; i < 30; i += 1) await Promise.resolve();

    expect(twitchChat.send).toHaveBeenCalledWith("Splatterhouse — 7");
  });
});

/* ── Eingebauter !vote (§16, V2 rebuild/06:22) ────────────────────────── */

function makePoll(patch: Partial<Poll> = {}): Poll {
  return {
    id: "poll-1",
    question: "Pizza oder Curry?",
    status: "running",
    createdAtMs: 1_700_000_000_000,
    options: [
      { index: 0, label: "Pizza", votes: 1 },
      { index: 1, label: "Curry", votes: 3 },
    ],
    ...patch,
  };
}

describe("!vote zählt Stimmen laufender lokaler Umfragen (§16)", () => {
  /**
   * Der !vote-Cooldown (5 s pro Nutzer) lebt im Modul. Ohne versetzte Uhr pro
   * Szene wäre derselbe Zuschauer der vorigen Szene noch gesperrt — die Tests
   * würden sich gegenseitig stumm deaktivieren (genau das Verhalten, das der
   * Cooldown-Test zeigt).
   */
  let voteSceneSlot = 0;
  beforeEach(() => {
    voteSceneSlot += 1;
    vi.setSystemTime(new Date(BASE_MS + voteSceneSlot * 60_000));
  });

  it("nimmt die 1-basierte Chat-Nummer und bestätigt die Option im Chat", async () => {
    useCommandsStore.setState({ items: [] }); // kein Datenbank-Befehl „vote"
    pollsService.list.mockResolvedValue([makePoll()]);
    pollsService.vote.mockResolvedValue(makePoll({ options: [
      { index: 0, label: "Pizza", votes: 1 },
      { index: 1, label: "Curry", votes: 4 },
    ] }));

    await runCommandForMessage(makeMessage("!vote 2", "viewer-7"));

    expect(pollsService.vote).toHaveBeenCalledWith("poll-1", "viewer-7", 1);
    expect(twitchChat.send).toHaveBeenCalledWith("Stimme gezählt: Curry");
  });

  it("antwortet die Nutzung, wenn die Nummer fehlt", async () => {
    pollsService.list.mockResolvedValue([makePoll()]);

    await runCommandForMessage(makeMessage("!vote", "viewer-7"));

    expect(pollsService.vote).not.toHaveBeenCalled();
    expect(twitchChat.send).toHaveBeenCalledWith("So geht’s: !vote <1-2>", { repeatKey: "vote-usage" });
  });

  it("lehnt Nummern außerhalb des Bereichs und Nicht-Zahlen ehrlich ab", async () => {
    pollsService.list.mockResolvedValue([makePoll()]);

    for (const input of ["!vote 0", "!vote 3", "!vote zwei", "!vote 1x", "!vote 1.5"]) {
      twitchChat.send.mockClear();
      await runCommandForMessage(makeMessage(input, `user-${input}`));
      expect(twitchChat.send, input).toHaveBeenCalledWith("Diese Option gibt es nicht — wähle eine Zahl von 1 bis 2.", { repeatKey: "vote-bad-option" });
    }
    expect(pollsService.vote).not.toHaveBeenCalled();
  });

  it("sagt ehrlich, wenn keine Umfrage läuft", async () => {
    pollsService.list.mockResolvedValue([makePoll({ id: "poll-alt", status: "closed" })]);

    await runCommandForMessage(makeMessage("!vote 1", "viewer-7"));

    expect(pollsService.vote).not.toHaveBeenCalled();
    expect(twitchChat.send).toHaveBeenCalledWith("Gerade läuft keine Umfrage.", { repeatKey: "vote-no-poll" });
  });

  it("lässt eine offizielle Twitch-Umfrage unberührt: kein Zählen, keine Fehlantwort", async () => {
    pollsService.list.mockResolvedValue([makePoll({ id: "poll-twitch", twitchId: "tw-1" })]);

    await runCommandForMessage(makeMessage("!vote 1", "viewer-7"));

    expect(pollsService.vote).not.toHaveBeenCalled();
    expect(twitchChat.send).not.toHaveBeenCalled();
  });

  it("zählt weiter die lokale Umfrage, wenn daneben eine offizielle läuft", async () => {
    pollsService.list.mockResolvedValue([makePoll({ id: "poll-twitch", twitchId: "tw-1" }), makePoll({ id: "poll-lokal" })]);
    pollsService.vote.mockResolvedValue(makePoll({ id: "poll-lokal" }));

    await runCommandForMessage(makeMessage("!vote 1", "viewer-7"));

    expect(pollsService.vote).toHaveBeenCalledWith("poll-lokal", "viewer-7", 0);
  });

  it("bei mehreren laufenden Umfragen zählt die neueste (listPolls ist DESC sortiert)", async () => {
    pollsService.list.mockResolvedValue([makePoll({ id: "poll-neu" }), makePoll({ id: "poll-alt" })]);
    pollsService.vote.mockResolvedValue(makePoll({ id: "poll-neu" }));

    await runCommandForMessage(makeMessage("!vote 1", "viewer-7"));

    expect(pollsService.vote).toHaveBeenCalledWith("poll-neu", "viewer-7", 0);
  });

  it("meldet einen Schreibfehler als Misserfolg, nicht als Erfolg", async () => {
    pollsService.list.mockResolvedValue([makePoll()]);
    pollsService.vote.mockRejectedValue(new Error("poll \"poll-1\" is no longer running — vote was not counted"));

    await runCommandForMessage(makeMessage("!vote 1", "viewer-7"));

    expect(twitchChat.send).toHaveBeenCalledWith("Deine Stimme konnte nicht gezählt werden.", { repeatKey: "vote-failed" });
    expect(String(twitchChat.send.mock.calls[0]?.[0])).not.toMatch(/no longer running|poll-1/);
  });

  it("blockiert den zweiten Aufruf desselben Nutzers im Cooldown (Policy läuft über core)", async () => {
    pollsService.list.mockResolvedValue([makePoll()]);
    pollsService.vote.mockResolvedValue(makePoll());

    await runCommandForMessage(makeMessage("!vote 1", "viewer-7"));
    await runCommandForMessage(makeMessage("!vote 2", "viewer-7"));
    await runCommandForMessage(makeMessage("!vote 2", "viewer-8"));

    expect(pollsService.vote).toHaveBeenCalledTimes(2); // einmal je Nutzer
    expect(twitchChat.send).toHaveBeenCalledTimes(2); // Cooldown-Ablehnung bleibt still
  });

  it("eine Befehlszeile mit dem Namen vote verdrängt den eingebauten Handler (keine Doppel-Ausführung)", async () => {
    useCommandsStore.setState({
      items: [makeCommand({ id: "cmd-vote", name: "vote", response: "Antwort aus der Datenbank" })],
    });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    await runCommandForMessage(makeMessage("!vote 1", "viewer-7"));

    expect(pollsService.list).not.toHaveBeenCalled();
    expect(pollsService.vote).not.toHaveBeenCalled();
    expect(twitchChat.send).toHaveBeenCalledWith("Antwort aus der Datenbank");
  });

  it("ein Alias auf einen anderen Befehl beansprucht den Namen !vote ebenfalls", async () => {
    useCommandsStore.setState({
      items: [makeCommand({ id: "cmd-umfrage", name: "umfrage", response: "Umfrage-Antwort" })],
      aliases: [{ id: "alias-1", alias: "vote", commandId: "cmd-umfrage" }],
    });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    await runCommandForMessage(makeMessage("!vote", "viewer-7"));

    expect(pollsService.list).not.toHaveBeenCalled();
    expect(twitchChat.send).toHaveBeenCalledWith("Umfrage-Antwort");
  });
});

describe("Built-in-Befehle ({points}, {top}, {game}, {coinflip})", () => {
  it("!points / !punkte liefert den Punktestand aus loyaltyRepo (oder 0 ohne Konto) und bleibt bei Fehler literal", async () => {
    useCommandsStore.setState({
      items: [
        makeCommand({
          id: "cmd-points",
          name: "points",
          origin: "builtin",
          response: "@{user}, du hast {points} Punkte.",
        }),
      ],
      aliases: [{ id: "alias-punkte", alias: "punkte", commandId: "cmd-points" }],
    });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    loyaltyRepo.getAccount.mockResolvedValueOnce({
      userId: "user-p1",
      displayName: "Zuschauer",
      points: 250,
      earnedTotal: 250,
      redeemedTotal: 0,
      updatedAtMs: 1,
    });
    await runCommandForMessage(makeMessage("!punkte", "user-p1"));
    expect(twitchChat.send).toHaveBeenLastCalledWith("@Zuschauer, du hast 250 Punkte.");

    loyaltyRepo.getAccount.mockResolvedValueOnce(null);
    await runCommandForMessage(makeMessage("!points", "user-p2"));
    expect(twitchChat.send).toHaveBeenLastCalledWith("@Zuschauer, du hast 0 Punkte.");

    loyaltyRepo.getAccount.mockRejectedValueOnce(new Error("db read error"));
    await runCommandForMessage(makeMessage("!points", "user-p3"));
    expect(twitchChat.send).toHaveBeenLastCalledWith("@Zuschauer, du hast {points} Punkte.");
  });

  it("!top formatiert Top-5-Konten mit Punkten, meldet leere Liste ehrlich und bricht bei DB-Fehler ab", async () => {
    useCommandsStore.setState({
      items: [
        makeCommand({
          id: "cmd-top",
          name: "top",
          origin: "builtin",
          response: "Top-Punkte: {top}",
          cooldownSeconds: 10,
        }),
      ],
    });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    loyaltyRepo.listTop.mockResolvedValueOnce([
      { userId: "1", displayName: "Alice", points: 500, earnedTotal: 500, redeemedTotal: 0, updatedAtMs: 1 },
      { userId: "2", displayName: "{user}", points: 300, earnedTotal: 300, redeemedTotal: 0, updatedAtMs: 1 },
    ]);
    await runCommandForMessage(makeMessage("!top", "user-top-1"));
    expect(twitchChat.send).toHaveBeenLastCalledWith("Top-Punkte: 1. Alice (500), 2. {user} (300)");

    // Zweiter Aufruf desselben Nutzers im Cooldown bleibt still und liest nichts.
    await runCommandForMessage(makeMessage("!top", "user-top-1"));
    expect(twitchChat.send).toHaveBeenCalledTimes(1);
    expect(loyaltyRepo.listTop).toHaveBeenCalledExactlyOnceWith(5);

    loyaltyRepo.listTop.mockResolvedValueOnce([]);
    await runCommandForMessage(makeMessage("!top", "user-top-2"));
    expect(twitchChat.send).toHaveBeenLastCalledWith("Noch keine Punkte vergeben.");

    loyaltyRepo.listTop.mockRejectedValueOnce(new Error("sqlite busy"));
    await runCommandForMessage(makeMessage("!top", "user-top-3"));
    expect(twitchChat.send).toHaveBeenCalledTimes(2);
    expect(commandsRepo.incrementCount).toHaveBeenCalledTimes(2);
  });

  it("!game (builtin) meldet Offline-Fallback, liefert Live-Spiel und verhindert Platzhalter-Injektion", async () => {
    useCommandsStore.setState({
      items: [
        makeCommand({
          id: "cmd-game",
          name: "game",
          origin: "builtin",
          response: "Aktuelles Spiel: {game}",
        }),
        makeCommand({
          id: "cmd-echo",
          name: "echo",
          origin: "custom",
          response: "{text} -> {coinflip}",
        }),
      ],
    });
    commandsRepo.incrementCount.mockResolvedValue(undefined);

    // Offline / nicht verbunden -> Builtin-Hinweis statt „Aktuelles Spiel: {game}“
    streamState.live = false;
    await runCommandForMessage(makeMessage("!game", "user-g1"));
    expect(twitchChat.send).toHaveBeenLastCalledWith(
      "Aktuell ist kein Spiel gesetzt (Stream offline oder nicht verbunden).",
    );

    // Live + verbundene Helix-API -> echtes Spiel (TTL-Cache sicher ablaufen lassen)
    vi.setSystemTime(new Date(BASE_MS + 20 * 3_600_000));
    streamState.live = true;
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getStreamInfo.mockResolvedValueOnce({
      live: true,
      startedAtMs: BASE_MS,
      gameName: "Stardew Valley",
      title: "Farm",
      viewerCount: 12,
    });
    await runCommandForMessage(makeMessage("!game", "user-g2"));
    expect(twitchChat.send).toHaveBeenLastCalledWith("Aktuelles Spiel: Stardew Valley");

    // Coinflip + Injection-Schutz ({text} darf {coinflip} nicht doppelt expandieren)
    const rngSpy = vi.spyOn(crypto, "getRandomValues").mockImplementation((arr) => {
      if (arr instanceof Uint32Array) arr[0] = 2; // gerade -> Kopf
      return arr;
    });
    await runCommandForMessage(makeMessage("!echo {coinflip}", "user-g3"));
    expect(twitchChat.send).toHaveBeenLastCalledWith("{coinflip} -> Kopf");
    rngSpy.mockRestore();
  });
});

describe("eingebaute Aktions-Befehle & Bot-Schutz (Option B/C/D)", () => {
  it("wertet Bot-Schutz auch bei leerer Regelliste aus", async () => {
    moderationService.loadRules.mockResolvedValueOnce([]);
    moderationService.loadBotProtection.mockResolvedValueOnce({
      enabled: true,
      windowSeconds: 15,
      minUniqueUsers: 3,
      action: "timeout",
      timeoutSeconds: 120,
    });
    moderationService.evaluateBotBurst.mockReturnValueOnce({
      ruleId: "bot-protection",
      kind: "blacklist",
      action: "timeout",
      timeoutSeconds: 120,
      reason: "Bot-Burst erkannt",
    });
    twitchApi.timeoutUser.mockResolvedValueOnce(undefined);
    moderationService.recordAction.mockResolvedValueOnce({
      id: "log-1",
      atMs: BASE_MS,
      displayName: "Zuschauer",
      action: "timeout",
      success: true,
    });

    await expect(moderateAndEnforce(makeMessage("buy viewers", "spammer-1"))).resolves.toBe(true);
    expect(twitchApi.timeoutUser).toHaveBeenCalledWith("spammer-1", 120, "Bot-Burst erkannt");
  });

  it("wartet auf den Bot-Wellen-Befund, bevor die Chat-Pipeline fortfährt", async () => {
    moderationService.loadRules.mockResolvedValueOnce([]);
    const config = {
      enabled: true,
      windowSeconds: 15,
      minUniqueUsers: 3,
      action: "timeout",
      timeoutSeconds: 120,
      maxAccountAgeDays: 7,
      minTextSimilarityPercent: 90,
    };
    moderationService.loadBotProtection.mockResolvedValueOnce(config);
    moderationService.evaluateBotBurst.mockResolvedValueOnce(null).mockResolvedValueOnce({
      ruleId: "bot-protection",
      kind: "blacklist",
      action: "timeout",
      timeoutSeconds: 120,
      reason: "Bot-Burst erkannt",
    });
    const msg = makeMessage("buy viewers", "spammer-1");
    await expect(moderateAndEnforce(msg)).resolves.toBe(false);
    expect(moderationService.evaluateBotBurst).toHaveBeenCalledWith(
      expect.objectContaining({ userId: msg.userId, channelId: msg.channelId, provider: "twitch" }),
      config,
    );
    expect(twitchApi.timeoutUser).not.toHaveBeenCalled();
    expect(moderationService.recordAction).not.toHaveBeenCalled();

    await expect(moderateAndEnforce(msg)).resolves.toBe(true);
    expect(twitchApi.timeoutUser).toHaveBeenCalledExactlyOnceWith("spammer-1", 120, "Bot-Burst erkannt");
    expect(moderationService.recordAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "timeout", success: true }),
    );
  });

  it("führt für YouTube-Nachrichten keinen Twitch-Bot-Schutz aus", async () => {
    moderationService.loadRules.mockResolvedValueOnce([]);
    const msg = { ...makeMessage("buy viewers"), provider: "youtube" as const };
    await expect(moderateAndEnforce(msg)).resolves.toBe(false);
    expect(moderationService.loadBotProtection).not.toHaveBeenCalled();
    expect(twitchApi.timeoutUser).not.toHaveBeenCalled();
  });

  it("verarbeitet !watchtime, !roulette, !duell/!accept und !redeem", async () => {
    loyaltyRepo.getAccount.mockResolvedValue({
      userId: "user-1",
      displayName: "Zuschauer",
      points: 200,
      earnedTotal: 200,
      redeemedTotal: 0,
      updatedAtMs: 1,
    });
    await runCommandForMessage(makeMessage("!watchtime", "user-1"));
    expect(twitchChat.send).toHaveBeenLastCalledWith(expect.stringContaining("200 Punkte"));
    expect(twitchChat.send).toHaveBeenLastCalledWith(expect.stringContaining("seit 0,0 Std."));

    const randSpy = vi.spyOn(Math, "random").mockReturnValue(0.1);
    loyaltyRepo.adjust.mockResolvedValueOnce({
      userId: "user-1",
      displayName: "Zuschauer",
      points: 250,
      earnedTotal: 250,
      redeemedTotal: 0,
      updatedAtMs: 2,
    });
    await runCommandForMessage(makeMessage("!roulette 50", "user-1"));
    expect(loyaltyRepo.adjust).toHaveBeenCalledWith("user-1", 50, "roulette", "Zuschauer", { atLeast: 50 });
    expect(twitchChat.send).toHaveBeenLastCalledWith(expect.stringContaining("gewinnt 50 Punkte"));

    const challMsg: NormalizedChatMessage = {
      ...makeMessage("!duell @Gegner 30", "u-chall"),
      displayName: "Herausforderer",
    };
    const targetMsg: NormalizedChatMessage = {
      ...makeMessage("!accept", "id-gegner"),
      displayName: "Gegner",
    };
    await runCommandForMessage(challMsg);
    expect(twitchChat.send).toHaveBeenLastCalledWith(expect.stringContaining("@Gegner"));
    await runCommandForMessage(targetMsg);
    expect(loyaltyRepo.settleDuel).toHaveBeenCalledExactlyOnceWith(
      { userId: "u-chall", displayName: "Herausforderer" }, { userId: "id-gegner", displayName: "Gegner" }, 30,
    );
    randSpy.mockRestore();

    loyaltyService.redeemShopItem.mockResolvedValueOnce({
      ok: true,
      item: { id: "s1", code: "hydrate", title: "Wasser trinken", cost: 100, enabled: true },
      balance: 100,
    });
    await runCommandForMessage(makeMessage("!redeem hydrate", "user-1"));
    expect(twitchChat.send).toHaveBeenLastCalledWith(expect.stringContaining("Wasser trinken"));
  });

  it("verarbeitet Mod-/Stream-Befehle (!so, !clip, !marker, !replay, !raid, !unraid)", async () => {
    twitchApi.sendShoutout.mockResolvedValueOnce(undefined);
    await runCommandForMessage(makeMessage("!so @ViewerChannel", "mod-1", ["moderator"]));
    expect(triggerShoutoutOverlay).toHaveBeenCalledWith("ViewerChannel");
    expect(twitchApi.sendShoutout).toHaveBeenCalledWith("ViewerChannel");
    expect(twitchChat.send).toHaveBeenLastCalledWith(expect.stringContaining("twitch.tv/ViewerChannel"));

    triggerShoutoutOverlay.mockClear();
    twitchApi.sendShoutout.mockClear();
    const { TwitchUserNotFoundError } = await import("@/services/twitch/api");
    twitchApi.getUserId.mockRejectedValueOnce(new TwitchUserNotFoundError("niemand"));
    await runCommandForMessage(makeMessage("!so niemand", "mod-1", ["moderator"]));
    expect(twitchChat.send).toHaveBeenLastCalledWith("@Zuschauer Den Kanal „niemand“ gibt es nicht.", { repeatKey: "so-unknown" });
    expect(triggerShoutoutOverlay).not.toHaveBeenCalled();
    expect(twitchApi.sendShoutout).not.toHaveBeenCalled();

    twitchApi.createClip.mockResolvedValueOnce({
      id: "TestClip",
      editUrl: "https://clips.twitch.tv/TestClip/edit",
      url: "https://clips.twitch.tv/TestClip",
    });
    await runCommandForMessage(makeMessage("!clip", "user-1"));
    expect(triggerClipReplayOverlay).toHaveBeenCalledWith("https://clips.twitch.tv/TestClip", "Zuschauer");
    expect(twitchChat.send).toHaveBeenLastCalledWith("@Zuschauer Clip erstellt: https://clips.twitch.tv/TestClip");

    twitchApi.createStreamMarker.mockResolvedValueOnce({ id: "m1", positionSeconds: 120 });
    await runCommandForMessage(makeMessage("!marker Bossfight", "mod-1", ["moderator"]));
    expect(twitchApi.createStreamMarker).toHaveBeenCalledWith("Bossfight");
    expect(twitchChat.send).toHaveBeenLastCalledWith(expect.stringContaining("Bossfight"));

    obsClient.saveReplayBuffer.mockResolvedValueOnce(undefined);
    await runCommandForMessage(makeMessage("!replay", "mod-1", ["moderator"]));
    expect(obsClient.saveReplayBuffer).toHaveBeenCalledTimes(1);
    expect(twitchChat.send).toHaveBeenLastCalledWith(expect.stringContaining("Replay-Buffer gespeichert"));

    twitchApi.startRaid.mockResolvedValueOnce(undefined);
    await runCommandForMessage(makeMessage("!raid @PartnerStream", "mod-1", ["moderator"]));
    expect(twitchApi.startRaid).toHaveBeenCalledWith("PartnerStream");
    expect(twitchChat.send).toHaveBeenLastCalledWith(expect.stringContaining("PartnerStream"));

    twitchApi.cancelRaid.mockResolvedValueOnce(undefined);
    await runCommandForMessage(makeMessage("!unraid", "mod-1", ["moderator"]));
    expect(twitchApi.cancelRaid).toHaveBeenCalledTimes(1);
    expect(twitchChat.send).toHaveBeenLastCalledWith("Aktiver Raid abgebrochen.");
  });
});

describe("eingebaute Aktionsbefehle: Missbrauchsschutz", () => {
  it("liefert Standard-Cooldowns für Befehle, die jeder nutzen darf", () => {
    const defaults = resolveBuiltinPolicies(undefined);
    expect(defaults.clip.cooldownSeconds).toBeGreaterThanOrEqual(30);
    for (const key of ["roulette", "duell", "redeem", "watchtime"] as const) {
      expect(defaults[key].cooldownSeconds).toBeGreaterThanOrEqual(10);
    }
  });

  it("verspielt bei parallelen !roulette all nicht dasselbe Guthaben zweimal", async () => {
    let points = 100;
    loyaltyRepo.getAccount.mockImplementation(async () => ({
      userId: "user-race",
      displayName: "Zuschauer",
      points,
      earnedTotal: 100,
      redeemedTotal: 0,
      updatedAtMs: 1,
    }));
    loyaltyRepo.adjust.mockImplementation(async (_id: string, delta: number) => {
      await Promise.resolve();
      points += delta;
      return { userId: "user-race", displayName: "Zuschauer", points, earnedTotal: 100, redeemedTotal: 0, updatedAtMs: 2 };
    });
    vi.spyOn(Math, "random").mockReturnValue(0.9); // Verlust

    await Promise.all([
      runCommandForMessage(makeMessage("!roulette all", "user-race")),
      runCommandForMessage(makeMessage("!roulette all", "user-race")),
    ]);

    expect(loyaltyRepo.adjust).toHaveBeenCalledTimes(1);
    expect(points).toBe(0);
  });

  it("entfernt führende Chat-Befehlszeichen aus Bot-Antworten mit Zuschauertext", async () => {
    useCommandsStore.setState({
      items: [makeCommand({ name: "echo", response: "{text}", userLevel: "everyone" })],
    });
    commandsRepo.incrementCount.mockResolvedValue(undefined);
    await runCommandForMessage(makeMessage("!echo /ban jemand", "viewer-echo"));
    expect(twitchChat.send).toHaveBeenLastCalledWith("ban jemand");
  });
});

describe("Befehlsvariablen und Standardbefehle", () => {
  const useCommand = (patch: Partial<CommandWithTimer>) => {
    useCommandsStore.setState({ items: [makeCommand({ userLevel: "everyone", ...patch })] });
    commandsRepo.incrementCount.mockResolvedValue(undefined);
  };

  it("füllt {touser} mit dem ersten Argument und {random} mit einer Zahl von 1 bis 100", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    useCommand({ name: "wuerfel", response: "{touser} würfelt {random}" });
    await runCommandForMessage(makeMessage("!wuerfel @Anna", "viewer-a"));
    expect(twitchChat.send).toHaveBeenLastCalledWith("Anna würfelt 51");
  });

  it("nimmt ohne Argument den Absender als {touser}", async () => {
    useCommand({ name: "hi", response: "Hallo {touser}" });
    const msg: NormalizedChatMessage = { ...makeMessage("!hi", "viewer-b"), displayName: "Bea" };
    await runCommandForMessage(msg);
    expect(twitchChat.send).toHaveBeenLastCalledWith("Hallo Bea");
  });

  it("rechnet {followage} aus dem Twitch-Follow-Datum", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getFollowedSince.mockResolvedValue(BASE_MS - 400 * 86_400_000);
    useCommand({ name: "followage", response: "folgt seit {followage}", origin: "builtin" });
    await runCommandForMessage(makeMessage("!followage", "viewer-f"));
    expect(twitchApi.getFollowedSince).toHaveBeenCalledWith("viewer-f");
    expect(twitchChat.send).toHaveBeenLastCalledWith(expect.stringMatching(/folgt seit 1 Jahr, \d+ Monat/));
  });

  it("sagt ehrlich, wenn der Zuschauer nicht folgt oder die Abfrage scheitert", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    useCommand({ name: "followage", response: "folgt seit {followage}", origin: "builtin" });

    twitchApi.getFollowedSince.mockResolvedValueOnce(null);
    await runCommandForMessage(makeMessage("!followage", "viewer-n"));
    expect(twitchChat.send).toHaveBeenLastCalledWith(expect.stringContaining("noch nicht"));

    vi.spyOn(console, "warn").mockImplementation(() => {});
    twitchApi.getFollowedSince.mockRejectedValueOnce(new Error("403"));
    await runCommandForMessage(makeMessage("!followage", "viewer-e"));
    expect(twitchChat.send).toHaveBeenLastCalledWith(expect.stringContaining("nicht abrufbar"));
  });

  it("antwortet bei !uptime offline mit dem Offline-Hinweis statt mit einem leeren Platzhalter", async () => {
    streamState.live = false;
    streamState.uptimeMs = null;
    useCommand({ name: "uptime", response: "Der Stream läuft seit {uptime}.", origin: "builtin" });
    await runCommandForMessage(makeMessage("!uptime", "viewer-u"));
    expect(twitchChat.send).toHaveBeenLastCalledWith("Der Stream ist gerade offline.");
  });

  it("lässt !quote add nur Moderation zu und zeigt Zitate an", async () => {
    quotesRepo.add.mockResolvedValue({ id: "q1", number: 3, text: "Hi", addedBy: "Mod", game: "", createdAtMs: 0 });
    await runCommandForMessage(makeMessage("!quote add Hi", "viewer-q"));
    expect(quotesRepo.add).not.toHaveBeenCalled();
    expect(twitchChat.send).toHaveBeenLastCalledWith(expect.stringContaining("nur die Moderation"));

    await runCommandForMessage(makeMessage("!quote add Hi", "mod-q", ["moderator"]));
    expect(quotesRepo.add).toHaveBeenCalledWith(expect.objectContaining({ text: "Hi" }));
    expect(twitchChat.send).toHaveBeenLastCalledWith("Zitat #3 gespeichert.");

    quotesRepo.getByNumber.mockResolvedValue({ id: "q1", number: 3, text: "Hi", addedBy: "Mod", game: "", createdAtMs: 0 });
    await runCommandForMessage(makeMessage("!quote 3", "viewer-q2"));
    expect(twitchChat.send).toHaveBeenLastCalledWith("Zitat #3: „Hi“ (hinzugefügt von Mod)");
  });
});

describe("eingebaute Aktionsbefehle: einstellbare Regeln", () => {
  const policiesWith = (overrides: Record<string, unknown>) =>
    builtinPolicies.get.mockImplementation(async () => resolveBuiltinPolicies(overrides));

  it("ein Twitch-Fehler umgeht keine lokale Replay-Prüfung (Audit H2)", async () => {
    saveLocalClip.mockImplementation(realReplay.saveLocalClipIfEnabled);
    // !clip wartet nicht auf den lokalen Save: erst nach dessen Ende ist "nichts gespeichert" eine Aussage.
    const localSavesSettled = () => Promise.allSettled(saveLocalClip.mock.results.map((result) => result.value));
    twitchApi.createClip.mockRejectedValue(new Error("Twitch API 503"));

    // Standard: lokale Saves nur ab Moderation, Zuschauer erreichen OBS nicht.
    settingsGetAll.mockResolvedValue({ "obs.saveReplayOnClip": true });
    await runCommandForMessage(makeMessage("!clip", "viewer-h2-a"));
    await localSavesSettled();
    expect(obsClient.saveReplayBuffer).not.toHaveBeenCalled();

    // Für alle freigegeben, aber die Platzreserve ist unterschritten.
    settingsGetAll.mockResolvedValue({ "obs.saveReplayOnClip": true, "obs.replayOnClipMinRole": "everyone" });
    obsClient.request.mockImplementation(async (type: string) =>
      type === "GetStats" ? { availableDiskSpace: 10 } : { outputActive: true },
    );
    await runCommandForMessage(makeMessage("!clip", "viewer-h2-b"));
    await localSavesSettled();
    expect(obsClient.request).toHaveBeenCalledWith("GetStats");
    expect(obsClient.saveReplayBuffer).not.toHaveBeenCalled();

    // Genug Platz: viele Zuschauer, ein Save.
    await vi.advanceTimersByTimeAsync(REPLAY_CHAT_INTERVAL_MS);
    obsClient.request.mockImplementation(async (type: string) =>
      type === "GetStats" ? { availableDiskSpace: 500_000 } : { outputActive: true },
    );
    await Promise.all(Array.from({ length: 10 }, (_, i) => runCommandForMessage(makeMessage("!clip", `viewer-h2-many-${i}`))));
    await localSavesSettled();
    expect(obsClient.saveReplayBuffer).toHaveBeenCalledTimes(1);
  });

  it("!replay und !clip teilen sich das Zeitfenster, die Ablehnung nennt keinen internen Fehler", async () => {
    await runCommandForMessage(makeMessage("!replay", "mod-a", ["moderator"]));
    await runCommandForMessage(makeMessage("!var", "mod-b", ["moderator"]));
    expect(obsClient.saveReplayBuffer).toHaveBeenCalledTimes(1);
    expect(twitchChat.send).toHaveBeenLastCalledWith("@Zuschauer Replay fehlgeschlagen: Replays sind kurz gesperrt, bitte gleich noch einmal versuchen.");
  });

  it("reicht die Rollen des Absenders an die lokale Replay-Prüfung weiter", async () => {
    twitchApi.createClip.mockResolvedValueOnce({ id: "c", editUrl: "https://clips.twitch.tv/x/edit", url: "https://clips.twitch.tv/x" });
    await runCommandForMessage(makeMessage("!clip", "vip-roles", ["everyone", "vip"]));
    expect(saveLocalClip).toHaveBeenCalledExactlyOnceWith(["everyone", "vip"]);
  });

  it("speichert den lokalen OBS-Clip auch dann, wenn Twitch den Clip ablehnt", async () => {
    twitchApi.createClip.mockRejectedValueOnce(new Error("Twitch API 503"));
    saveLocalClip.mockResolvedValueOnce({ kind: "saved" });

    await runCommandForMessage(makeMessage("!clip", "viewer-clip"));

    expect(saveLocalClip).toHaveBeenCalledTimes(1);
    expect(triggerClipReplayOverlay).not.toHaveBeenCalled();
    expect(twitchChat.send).toHaveBeenLastCalledWith("@Zuschauer Clip konnte nicht erstellt werden: Bitte später noch einmal versuchen.", { repeatKey: "clip-failed:general" });
  });

  it("lässt Standardregeln unverändert: Zuschauer dürfen !clip, aber kein !marker", async () => {
    twitchApi.createClip.mockResolvedValue({ id: "c", editUrl: "https://clips.twitch.tv/x/edit", url: "https://clips.twitch.tv/x" });
    await runCommandForMessage(makeMessage("!clip", "viewer-default"));
    expect(twitchApi.createClip).toHaveBeenCalledTimes(1);
    await runCommandForMessage(makeMessage("!marker Test", "viewer-default"));
    expect(twitchApi.createStreamMarker).not.toHaveBeenCalled();
  });

  it("ein ausgeschalteter Befehl bleibt still und führt nichts aus", async () => {
    policiesWith({ clip: { enabled: false } });
    await runCommandForMessage(makeMessage("!clip", "viewer-off"));
    expect(twitchApi.createClip).not.toHaveBeenCalled();
    expect(twitchChat.send).not.toHaveBeenCalled();
  });

  it("eine gesenkte Mindestrolle erlaubt den Befehl auch Zuschauern", async () => {
    policiesWith({ marker: { userLevel: "everyone" } });
    twitchApi.createStreamMarker.mockResolvedValue({ id: "m", positionSeconds: 1 });
    await runCommandForMessage(makeMessage("!marker Boss", "viewer-low"));
    expect(twitchApi.createStreamMarker).toHaveBeenCalledWith("Boss");
  });

  it("eine erhöhte Mindestrolle sperrt Moderatoren, aber nicht den Broadcaster", async () => {
    policiesWith({ raid: { userLevel: "broadcaster" } });
    twitchApi.startRaid.mockResolvedValue(undefined);
    await runCommandForMessage(makeMessage("!raid @Freund", "mod-high", ["moderator"]));
    expect(twitchApi.startRaid).not.toHaveBeenCalled();
    await runCommandForMessage(makeMessage("!raid @Freund", "boss-high", ["broadcaster"]));
    expect(twitchApi.startRaid).toHaveBeenCalledWith("Freund");
  });

  it("der Cooldown gilt pro Zuschauer und zählt ab dem Aufruf", async () => {
    policiesWith({ clip: { cooldownSeconds: 30 } });
    twitchApi.createClip.mockResolvedValue({ id: "c", editUrl: "https://clips.twitch.tv/x/edit", url: "https://clips.twitch.tv/x" });
    await runCommandForMessage(makeMessage("!clip", "viewer-cd-a"));
    await runCommandForMessage(makeMessage("!clip", "viewer-cd-a"));
    expect(twitchApi.createClip).toHaveBeenCalledTimes(1);
    await runCommandForMessage(makeMessage("!clip", "viewer-cd-b"));
    expect(twitchApi.createClip).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date(BASE_MS + 31_000));
    await runCommandForMessage(makeMessage("!clip", "viewer-cd-a"));
    expect(twitchApi.createClip).toHaveBeenCalledTimes(3);
  });

  it("Aliase teilen die Regel ihres Hauptbefehls", async () => {
    policiesWith({ marker: { enabled: false }, shoutout: { enabled: false } });
    await runCommandForMessage(makeMessage("!kapitel Test", "mod-alias", ["moderator"]));
    await runCommandForMessage(makeMessage("!chapter Test", "mod-alias", ["moderator"]));
    await runCommandForMessage(makeMessage("!shoutout @Freund", "mod-alias", ["moderator"]));
    expect(twitchApi.createStreamMarker).not.toHaveBeenCalled();
    expect(triggerShoutoutOverlay).not.toHaveBeenCalled();
  });

  it("!vote nutzt dieselben Regeln: ausgeschaltet bleibt es still", async () => {
    policiesWith({ vote: { enabled: false } });
    pollsService.list.mockResolvedValue([]);
    await runCommandForMessage(makeMessage("!vote 1", "viewer-vote"));
    expect(pollsService.list).not.toHaveBeenCalled();
    expect(twitchChat.send).not.toHaveBeenCalled();
  });
});

describe("öffentliche Antworten nennen keine Interna (Audit N1)", () => {
  const MARKER = "GEHEIM-MARKER 192.168.0.7";
  const helix = (status: number) => new TwitchApiError(status, JSON.stringify({ message: MARKER }));
  const mod = (text: string) => runCommandForMessage(makeMessage(text, "boss-n1", ["broadcaster"]));
  const lastReply = () => String(twitchChat.send.mock.calls.at(-1)?.[0]);

  beforeEach(() => {
    vi.spyOn(toast, "error").mockImplementation(() => "command-error");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  it.each([
    ["!clip", "createClip", "@Zuschauer Clip konnte nicht erstellt werden: Bitte später noch einmal versuchen."],
    ["!marker Boss", "createStreamMarker", "@Zuschauer Marker fehlgeschlagen: Bitte später noch einmal versuchen."],
    ["!raid @Freund", "startRaid", "Raid-Aktion fehlgeschlagen: Bitte später noch einmal versuchen."],
    ["!unraid", "cancelRaid", "Raid-Aktion fehlgeschlagen: Bitte später noch einmal versuchen."],
  ] as const)("%s: der Chat bekommt einen eigenen Satz, den Grund sieht nur die Streamerin", async (text, method, expected) => {
    twitchApi[method].mockRejectedValueOnce(helix(500));
    await mod(text);
    expect(lastReply()).toBe(expected);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(MARKER));
    expect(triggerClipReplayOverlay).not.toHaveBeenCalled();
  });

  it.each([
    ["!clip", "createClip", 404, "Der Stream ist gerade nicht live."],
    ["!clip", "createClip", 429, "Zu viele Anfragen, bitte gleich noch einmal versuchen."],
    ["!marker", "createStreamMarker", 404, "Marker gehen nur im laufenden Stream mit aktivierter Aufzeichnung."],
    ["!raid @Freund", "startRaid", 409, "Es läuft bereits ein Raid."],
    ["!unraid", "cancelRaid", 404, "Gerade ist kein Raid geplant."],
  ] as const)("%s (%s, HTTP %i) nennt den passenden Satz aus der festen Liste", async (text, method, status, sentence) => {
    twitchApi[method].mockRejectedValueOnce(helix(status));
    await mod(text);
    expect(lastReply().endsWith(`: ${sentence}`)).toBe(true);
    expect(lastReply()).not.toContain("GEHEIM");
  });

  it("!replay verschweigt auch OBS-Fehler und den Plattenstand", async () => {
    obsClient.saveReplayBuffer.mockRejectedValueOnce(new Error(MARKER));
    await mod("!replay");
    expect(lastReply()).toBe("@Zuschauer Replay fehlgeschlagen: Bitte später noch einmal versuchen.");
    expect(toast.error).toHaveBeenLastCalledWith(expect.stringContaining(MARKER));

    resetReplayGuard();
    obsClient.request.mockImplementation(async () => ({ availableDiskSpace: 10 }));
    await mod("!replay");
    expect(lastReply()).toBe("@Zuschauer Replay fehlgeschlagen: Bitte später noch einmal versuchen.");
    expect(toast.error).toHaveBeenLastCalledWith(expect.stringContaining("Speicherplatz"));
  });

  it("!replay nennt eine fehlende OBS-Verbindung beim Namen", async () => {
    obsClient.isConnected.mockReturnValueOnce(false);
    await mod("!replay");
    expect(lastReply()).toBe("@Zuschauer Replay fehlgeschlagen: OBS ist gerade nicht verbunden.");
    expect(toast.error).toHaveBeenLastCalledWith("!replay fehlgeschlagen: OBS ist gerade nicht verbunden.");
  });

  it("ein gesperrtes Replay-Zeitfenster erzeugt keinen Hinweis bei der Streamerin", async () => {
    await mod("!replay");
    await mod("!replay");
    expect(lastReply()).toContain("kurz gesperrt");
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("erst prüfen, dann nachschlagen (Audit M5)", () => {
  const RESPONSE = "{followage} {points} {top}";
  const lookups = () =>
    twitchApi.getFollowedSince.mock.calls.length + loyaltyRepo.getAccount.mock.calls.length + loyaltyRepo.listTop.mock.calls.length;
  const use = (patch: Partial<CommandWithTimer>) => {
    useCommandsStore.setState({ items: [makeCommand({ id: "cmd-m5", name: "info", response: RESPONSE, ...patch })], aliases: [] });
  };

  beforeEach(() => {
    useConnectionStore.getState().setTwitch("api", "connected");
    commandsRepo.incrementCount.mockResolvedValue(undefined);
    twitchApi.getFollowedSince.mockResolvedValue(1);
    loyaltyRepo.getAccount.mockResolvedValue(null);
    loyaltyRepo.listTop.mockResolvedValue([]);
  });

  it.each([
    ["ausgeschaltet", { enabled: false }],
    ["nur für die Moderation", { userLevel: "moderator" as const }],
  ])("%s: keine Abfrage, keine Antwort", async (_label, patch) => {
    use(patch);
    await runCommandForMessage(makeMessage("!info", "viewer-m5"));
    expect(lookups()).toBe(0);
    expect(twitchChat.send).not.toHaveBeenCalled();
  });

  it("in der Abklingzeit: keine weitere Abfrage", async () => {
    use({ cooldownSeconds: 60 });
    await runCommandForMessage(makeMessage("!info", "viewer-cool"));
    const first = lookups();
    expect(first).toBeGreaterThan(0);
    await runCommandForMessage(makeMessage("!info", "viewer-cool"));
    expect(lookups()).toBe(first);
    expect(twitchChat.send).toHaveBeenCalledTimes(1);
  });

  it("zwei gleichzeitige Eingaben desselben Zuschauers ergeben eine Abfrage und eine Antwort", async () => {
    use({ cooldownSeconds: 0 });
    await Promise.all([
      runCommandForMessage(makeMessage("!info", "viewer-twice")),
      runCommandForMessage(makeMessage("!info", "viewer-twice")),
    ]);
    expect(twitchApi.getFollowedSince).toHaveBeenCalledTimes(1);
    expect(twitchChat.send).toHaveBeenCalledTimes(1);
    // Danach ist die Reservierung wieder frei.
    await runCommandForMessage(makeMessage("!info", "viewer-twice"));
    expect(twitchChat.send).toHaveBeenCalledTimes(2);
  });

  it("verschiedene Zuschauer blockieren einander nicht, und ein Fehler gibt die Reservierung frei", async () => {
    use({ cooldownSeconds: 0 });
    await Promise.all([
      runCommandForMessage(makeMessage("!info", "viewer-x")),
      runCommandForMessage(makeMessage("!info", "viewer-y")),
    ]);
    expect(twitchChat.send).toHaveBeenCalledTimes(2);

    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    loyaltyRepo.listTop.mockRejectedValueOnce(new Error("sqlite busy"));
    await runCommandForMessage(makeMessage("!info", "viewer-x"));
    await runCommandForMessage(makeMessage("!info", "viewer-x"));
    expect(twitchChat.send).toHaveBeenCalledTimes(3);
  });
});

describe("Absagen werden zusammengefasst (Audit M13)", () => {
  const lastSend = () => twitchChat.send.mock.calls.at(-1) as unknown[];

  it("!accept ohne Herausforderung trägt für alle Zuschauer dieselbe Kennung", async () => {
    await runCommandForMessage(makeMessage("!accept", "viewer-a1"));
    expect(lastSend()[1]).toEqual({ repeatKey: "duel-none" });
    await runCommandForMessage(makeMessage("!accept", "viewer-a2"));
    expect(lastSend()[1]).toEqual({ repeatKey: "duel-none" });
  });

  it("Nutzungshinweise gelten für alle, Absagen zum Kontostand je Zuschauer", async () => {
    loyaltyRepo.getAccount.mockResolvedValue(null);
    await runCommandForMessage(makeMessage("!roulette", "viewer-r1"));
    expect(lastSend()[1]).toEqual({ repeatKey: "roulette-usage" });
    await runCommandForMessage(makeMessage("!roulette 50", "viewer-r2"));
    expect(lastSend()[1]).toEqual({ repeatKey: "insufficient:viewer-r2" });
  });

  it("Ergebnisse gehen ohne Kennung raus", async () => {
    loyaltyRepo.getAccount.mockResolvedValue({ userId: "v", displayName: "Zuschauer", points: 100, earnedTotal: 100, redeemedTotal: 0, updatedAtMs: 1 });
    await runCommandForMessage(makeMessage("!duell Gegner 10", "viewer-d"));
    expect(lastSend()).toHaveLength(1);
  });
});

describe("Duelle (Audit M4)", () => {
  const account = (points: number) => ({ userId: "x", displayName: "x", points, earnedTotal: points, redeemedTotal: 0, updatedAtMs: 1 });
  const say = (text: string, userId: string, displayName: string) => runCommandForMessage({ ...makeMessage(text, userId), displayName });
  const sent = () => twitchChat.send.mock.calls.map((call) => call[0] as string);
  const last = () => sent().at(-1) ?? "";

  beforeEach(() => {
    loyaltyRepo.getAccount.mockResolvedValue(account(1000));
    vi.spyOn(Math, "random").mockReturnValue(0.1); // Herausforderer gewinnt
  });

  it("gilt nur für das Konto, das herausgefordert wurde, nicht für gleiche Namen", async () => {
    await say("!duell Gegner 30", "u-a", "Anna");
    await say("!accept", "id-anders", "Gegner");
    expect(last()).toContain("Keine offene Duell-Herausforderung");
    await say("!accept", "id-gegner", "GeGNer");
    expect(loyaltyRepo.settleDuel).toHaveBeenCalledExactlyOnceWith({ userId: "u-a", displayName: "Anna" }, { userId: "id-gegner", displayName: "GeGNer" }, 30);
  });

  it("deutet die erste Einladung nicht um, wenn eine zweite kommt", async () => {
    await say("!duell Gegner 30", "u-a", "Anna");
    await say("!duell Gegner 500", "u-b", "Ben");
    expect(last()).toContain("hat gerade schon eine offene Herausforderung");
    await say("!duell Jemand 500", "u-a", "Anna");
    expect(last()).toContain("Du hast schon eine offene Herausforderung");
    await say("!accept", "id-gegner", "Gegner");
    expect(loyaltyRepo.settleDuel).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ userId: "u-a" }), expect.objectContaining({ userId: "id-gegner" }), 30);
  });

  it("legt bei zwei gleichzeitigen Einladungen an dieselbe Person nur eine an", async () => {
    loyaltyRepo.getAccount.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return account(1000);
    });
    const both = Promise.all([say("!duell Gegner 30", "u-a", "Anna"), say("!duell Gegner 500", "u-b", "Ben")]);
    await vi.advanceTimersByTimeAsync(200);
    await both;
    expect(sent().filter((text) => text.includes("fordert"))).toHaveLength(1);
    expect(sent().filter((text) => text.includes("hat gerade schon"))).toHaveLength(1);
  });

  it("rechnet eine Annahme nur einmal ab", async () => {
    await say("!duell Gegner 30", "u-a", "Anna");
    await Promise.all([say("!accept", "id-gegner", "Gegner"), say("!accept", "id-gegner", "Gegner")]);
    expect(loyaltyRepo.settleDuel).toHaveBeenCalledTimes(1);
  });

  it("lässt Einladungen nach zwei Minuten verfallen", async () => {
    await say("!duell Gegner 30", "u-a", "Anna");
    await vi.advanceTimersByTimeAsync(121_000);
    await say("!accept", "id-gegner", "Gegner");
    expect(loyaltyRepo.settleDuel).not.toHaveBeenCalled();
    await say("!duell Gegner 40", "u-b", "Ben");
    expect(last()).toContain("fordert");
  });

  it("findet auch Anzeigenamen in anderer Schrift, wenn die Person schon geschrieben hat", async () => {
    await say("hallo", "id-jp", "さくら");
    await say("!duell @さくら 30", "u-a", "Anna");
    expect(twitchApi.getUserId).not.toHaveBeenCalled();
    await say("!accept", "id-jp", "さくら");
    expect(loyaltyRepo.settleDuel).toHaveBeenCalledTimes(1);
  });

  it("sagt, wenn es die Person nicht gibt oder Twitch nicht antwortet, und lädt dann nichts ein", async () => {
    const { TwitchUserNotFoundError } = await import("@/services/twitch/api");
    twitchApi.getUserId.mockRejectedValueOnce(new TwitchUserNotFoundError("niemand"));
    await say("!duell niemand 30", "u-a", "Anna");
    expect(last()).toContain("Diese Person kenne ich nicht");
    twitchApi.getUserId.mockRejectedValueOnce(new Error("offline"));
    await say("!duell Gegner 30", "u-a", "Anna");
    expect(last()).toContain("konnte gerade nicht");
    // Beliebiger Text hinter !duell kommt nie als Bot-Nachricht zurück in den Chat.
    await say("!duell www.boese.example/x 30", "u-a", "Anna");
    expect(last()).toContain("Diese Person kenne ich nicht");
    expect(sent().join(" ")).not.toContain("boese.example");
    await say("!accept", "id-gegner", "Gegner");
    expect(loyaltyRepo.settleDuel).not.toHaveBeenCalled();
  });

  it("erkennt ein Duell gegen sich selbst auch unter anderem Namen", async () => {
    twitchApi.getUserId.mockResolvedValueOnce("u-a");
    await say("!duell anderername 30", "u-a", "Anna");
    expect(last()).toContain("Nutzung: !duell");
  });

  it("fragt Twitch nicht, wenn die Einladung ohnehin nicht möglich ist", async () => {
    loyaltyRepo.getAccount.mockResolvedValue(account(10));
    await say("!duell Gegner 30", "u-a", "Anna");
    loyaltyRepo.getAccount.mockResolvedValue(account(1000));
    await say("!duell Gegner 30", "u-a", "Anna");
    twitchApi.getUserId.mockClear();
    await say("!duell Jemand 30", "u-a", "Anna");
    expect(twitchApi.getUserId).not.toHaveBeenCalled();
  });

  it("sagt das Duell ab, wenn eine Seite den Einsatz nicht mehr hat", async () => {
    await say("!duell Gegner 30", "u-a", "Anna");
    loyaltyRepo.settleDuel.mockResolvedValueOnce({ ok: false, uncovered: ["u-a"] });
    await say("!accept", "id-gegner", "Gegner");
    expect(last()).toContain("Anna hat nicht mehr genug Punkte");
    await say("!duell Gegner 30", "u-a", "Anna");
    loyaltyRepo.settleDuel.mockResolvedValueOnce({ ok: false, uncovered: ["id-gegner"] });
    loyaltyRepo.getAccount.mockResolvedValue(account(5));
    await say("!accept", "id-gegner", "Gegner");
    expect(last()).toContain("5");
    expect(sent().filter((text) => text.includes("besiegt"))).toEqual([]);
  });

  it("meldet keinen Sieg, wenn die Buchung scheitert", async () => {
    await say("!duell Gegner 30", "u-a", "Anna");
    loyaltyRepo.settleDuel.mockRejectedValueOnce(new Error("database is locked"));
    await say("!accept", "id-gegner", "Gegner");
    expect(last()).toContain("konnte gerade nicht");
    expect(sent().filter((text) => text.includes("besiegt"))).toEqual([]);
  });
});

describe("Roulette bei gleichzeitiger Ausgabe", () => {
  it("meldet zu wenig Punkte statt eines Gewinns, wenn der Einsatz inzwischen weg ist", async () => {
    loyaltyRepo.getAccount.mockResolvedValue({ userId: "u", displayName: "Zuschauer", points: 100, earnedTotal: 100, redeemedTotal: 0, updatedAtMs: 1 });
    loyaltyRepo.adjust.mockRejectedValueOnce(new Error("insufficient points: u (concurrent change), cannot apply 100"));
    vi.spyOn(Math, "random").mockReturnValue(0.1);
    await runCommandForMessage(makeMessage("!roulette all", "u"));
    expect(twitchChat.send).toHaveBeenCalledTimes(1);
    expect(twitchChat.send.mock.calls[0]?.[0]).not.toContain("gewinnt");
    expect(twitchChat.send.mock.calls[0]?.[1]).toEqual({ repeatKey: "insufficient:u" });
  });
});
