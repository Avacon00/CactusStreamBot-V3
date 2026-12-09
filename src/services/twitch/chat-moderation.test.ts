/**
 * Moderation vor Veröffentlichung (Audit H1), durch den echten Weg: IRC-Zeile → twitchChat → twitchConnection →
 * Moderationsentscheidung → Chat-Feed → Fusion-Chat-Overlay und nachgelagerte Abonnenten (Befehle, TTS, Aktionen,
 * Songwünsche hängen alle an `subscribeChat`). Nur Socket, Datenbank und Helix sind Attrappen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NormalizedChatMessage } from "@cactus/contracts";
import type { PublisherContext } from "@/services/overlays/types";

const { settings, reads, twitchApi, executed, accountAges, recordRecapEventSafely } = vi.hoisted(() => ({
  settings: new Map<string, unknown>(),
  /** Zählt Settings-Reads; `slow` ahmt IPC nach: jede Antwort kommt in einem eigenen, späteren Schritt. */
  reads: { count: 0, slow: false },
  twitchApi: { banUser: vi.fn(), timeoutUser: vi.fn(), deleteChatMessage: vi.fn(), resolveBroadcasterId: vi.fn() },
  executed: vi.fn(async (_sql: string, _binds?: unknown[]) => undefined),
  accountAges: vi.fn<(ids: readonly string[]) => Promise<ReadonlyMap<string, number>>>(),
  recordRecapEventSafely: vi.fn(async () => true),
}));
vi.mock("@/services/database", () => ({
  settingsRepo: { getAll: async () => Object.fromEntries(settings), setMany: vi.fn() },
  getDb: async () => ({ execute: executed, select: async () => [] }),
  newId: () => crypto.randomUUID(),
}));
vi.mock("@/services/database/repositories/settings", () => ({
  settingsRepo: {
    getAll: async () => {
      const call = ++reads.count;
      if (reads.slow) await new Promise((resolve) => setTimeout(resolve, call));
      return Object.fromEntries(settings);
    },
    setMany: vi.fn(),
  },
}));
vi.mock("./api", () => ({ twitchApi }));
vi.mock("./user-age", () => ({ getTwitchAccountCreationTimes: accountAges }));
vi.mock("./eventsub", () => ({ twitchEventSub: { onState: vi.fn(), onEvent: vi.fn(() => () => undefined), start: vi.fn(), stop: vi.fn() } }));
vi.mock("@/services/community/recap", () => ({ recordRecapEventSafely }));

import { publishers } from "@/services/overlays/pub/chat";
import { invalidateRulesCache } from "@/services/moderation/gate";
import { resetBotBurstTracker, resetModerationRuntime } from "@/services/moderation";
import { useChatStore } from "@/stores/useChatStore";
import { twitchChat } from "./chat";
import { twitchConnection } from "./connection";

class IrcSocket {
  static last: IrcSocket;
  static OPEN = 1;
  readyState = IrcSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: unknown = null;
  onerror: unknown = null;
  send = vi.fn();
  close = vi.fn();
  constructor() {
    IrcSocket.last = this;
  }
}

const BLOCKED_RULE = { id: "r1", kind: "blacklist", enabled: true, action: "delete", params: { terms: ["verboten"] } };

let sequence = 0;
function privmsg(text: string, options: { id?: string; userId?: string; name?: string; badges?: string; extra?: string } = {}): string {
  sequence += 1;
  const { id = `m${sequence}`, userId = "42", name = "Viewer", badges = "", extra = "" } = options;
  return `@badges=${badges};display-name=${name};id=${id};room-id=100;user-id=${userId};tmi-sent-ts=${1000 + sequence}${extra} :v!v@v.tmi.twitch.tv PRIVMSG #me :${text}`;
}

const receive = (...lines: string[]): void => IrcSocket.last.onmessage!({ data: `${lines.join("\r\n")}\r\n` });
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const feed = (): string[] => useChatStore.getState().messages.map((message) => message.text);

const publish = vi.fn<PublisherContext["publish"]>();
const context: PublisherContext = { isPaired: () => true, publish } as unknown as PublisherContext;
const fusion = publishers.find((publisher) => publisher.id === "pub:fusion-chat")!;
const emotes = publishers.find((publisher) => publisher.id === "pub:emote-gigantify")!;
/** Zuletzt an OBS veröffentlichte Chattexte. */
function onObs(): string[] {
  const call = publish.mock.calls.filter(([route]) => route === "fusion-chat").at(-1);
  return ((call?.[1] as { messages: Array<{ text: string }> } | undefined)?.messages ?? []).map((m) => m.text);
}
const everythingSentToObs = (): string => JSON.stringify(publish.mock.calls);

let downstream: NormalizedChatMessage[] = [];
let unsubscribe: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", IrcSocket);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  settings.clear();
  settings.set("moderation.rules", [BLOCKED_RULE]);
  reads.count = 0;
  reads.slow = false;
  Object.values(twitchApi).forEach((mock) => mock.mockReset().mockResolvedValue(undefined));
  executed.mockClear();
  accountAges.mockReset().mockResolvedValue(new Map());
  publish.mockReset();
  invalidateRulesCache();
  resetModerationRuntime();
  resetBotBurstTracker();
  useChatStore.getState().clear();
  downstream = [];
  unsubscribe = twitchConnection.subscribeChat((message) => downstream.push(message));
  fusion.start(context);
  twitchChat.start({ accessToken: "t", login: "bot", channelName: "me" });
});

afterEach(() => {
  unsubscribe();
  fusion.stop();
  emotes.stop();
  twitchChat.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("gesperrter Text erreicht weder OBS noch nachgelagerte Verarbeitung", () => {
  it.each([
    ["erfolgreich", () => Promise.resolve(undefined)],
    ["verzögert (nie beantwortet)", () => new Promise<undefined>(() => undefined)],
    ["abgelehnt", () => Promise.reject(new Error("Twitch API 403"))],
  ])("Helix-Löschung %s", async (_label, helix) => {
    twitchApi.deleteChatMessage.mockImplementation(helix);
    receive(privmsg("das ist verboten hier", { id: "bad" }), privmsg("hallo zusammen", { userId: "7" }));
    await settle(600);

    expect(twitchApi.deleteChatMessage).toHaveBeenCalledExactlyOnceWith("bad");
    expect(feed()).toEqual(["hallo zusammen"]);
    expect(downstream.map((m) => m.text)).toEqual(["hallo zusammen"]);
    expect(onObs()).toEqual(["hallo zusammen"]);
    expect(everythingSentToObs()).not.toContain("verboten");
  });

  it("protokolliert das Ergebnis der Twitch-Maßnahme getrennt von der Sperre", async () => {
    twitchApi.deleteChatMessage.mockRejectedValue(new Error("Twitch API 403"));
    receive(privmsg("verboten"));
    await settle(10);
    const logged = executed.mock.calls.find(([sql]) => String(sql).includes("mod_log"));
    expect(logged?.[1]).toEqual(expect.arrayContaining(["delete", 0, "Twitch API 403"]));
    expect(recordRecapEventSafely).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
  });

  it("sperrt auch Cheers und Kanalpunkte-Texte aus dem Chat", async () => {
    receive(privmsg("verboten", { extra: ";bits=500" }), privmsg("verboten", { extra: ";custom-reward-id=abc" }));
    await settle(600);
    expect(downstream).toEqual([]);
    expect(feed()).toEqual([]);
  });

  it("lässt Moderation und eigene Bot-Nachrichten durch", async () => {
    receive(privmsg("verboten", { badges: "moderator/1" }));
    await settle();
    twitchChat.send("verboten, sagt der Bot");
    await settle();
    expect(feed()).toEqual(["verboten", "verboten, sagt der Bot"]);
    expect(twitchApi.deleteChatMessage).not.toHaveBeenCalled();
  });

  it("veröffentlicht die Zeilen eines Pakets in EINEM Durchlauf (sonst zeichnet die Oberfläche je Nachricht neu)", async () => {
    // Zusammenhängende Durchläufe zählen: die erste Änderung eröffnet einen, ein Mikrotask später ist er zu Ende.
    let runs = 0;
    let open = false;
    const stop = useChatStore.subscribe(() => {
      if (open) return;
      open = true;
      runs += 1;
      queueMicrotask(() => (open = false));
    });
    receive(privmsg("vorlauf")); // Regeln sind danach im Speicher, wie im laufenden Betrieb.
    await settle();
    runs = 0;

    receive(...Array.from({ length: 50 }, (_, i) => privmsg(i % 10 === 0 ? `verboten ${i}` : `paket ${i}`, { userId: String(i) })));
    await settle();
    stop();

    expect(feed()).toHaveLength(46);
    expect(feed().slice(1, 4)).toEqual(["paket 1", "paket 2", "paket 3"]);
    expect(downstream).toHaveLength(46);
    expect(runs).toBe(1);
  });

  it("liest nach Ablauf des Regel-Speichers nur einmal je Paket und bleibt bei einem Durchlauf", async () => {
    reads.slow = true;
    let runs = 0;
    let open = false;
    const stop = useChatStore.subscribe(() => {
      if (open) return;
      open = true;
      runs += 1;
      queueMicrotask(() => (open = false));
    });
    receive(...Array.from({ length: 50 }, (_, i) => privmsg(`kalt ${i}`, { userId: String(i) })));
    await settle(500);
    stop();

    expect(feed()).toHaveLength(50);
    expect(runs).toBe(1);
    // Regeln und Bot-Schutz je ein Read, nicht 100.
    expect(reads.count).toBe(2);
  });

  it("ein Fehler beim Veröffentlichen hält den weiteren Chat nicht an", async () => {
    const stop = useChatStore.subscribe((state) => {
      if (state.messages.at(-1)?.text === "kaputt") throw new Error("listener kaputt");
    });
    receive(privmsg("kaputt"));
    await settle();
    receive(privmsg("danach"));
    await settle();
    stop();
    expect(downstream.map((m) => m.text)).toContain("danach");
  });

  it("hält die Reihenfolge, auch wenn eine Entscheidung auf eine Twitch-Abfrage wartet", async () => {
    settings.set("moderation.botProtection", {
      enabled: true, windowSeconds: 30, minUniqueUsers: 2, action: "timeout", timeoutSeconds: 60, maxAccountAgeDays: 7,
    });
    let answer!: (ages: ReadonlyMap<string, number>) => void;
    accountAges.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    receive(
      privmsg("gleicher text", { userId: "1" }),
      privmsg("gleicher text", { userId: "2" }),
      privmsg("etwas anderes", { userId: "3" }),
    );
    await settle();
    expect(feed()).toEqual(["gleicher text"]);
    answer(new Map());
    await settle();
    expect(feed()).toEqual(["gleicher text", "gleicher text", "etwas anderes"]);
    expect(downstream.map((m) => m.userId)).toEqual(["1", "2", "3"]);
  });
});

describe("spätere Löschungen durch Twitch", () => {
  const clearMessage = (id: string) => `@login=v;room-id=100;target-msg-id=${id};tmi-sent-ts=9 :tmi.twitch.tv CLEARMSG #me :text`;
  const clearUser = (userId: string) => `@ban-duration=600;room-id=100;target-user-id=${userId};tmi-sent-ts=9 :tmi.twitch.tv CLEARCHAT #me :v`;
  const clearAll = "@room-id=100;tmi-sent-ts=9 :tmi.twitch.tv CLEARCHAT #me";

  it("CLEARMSG entfernt den freigegebenen Beitrag sofort aus Feed und Overlay", async () => {
    receive(privmsg("bleibt", { id: "keep" }), privmsg("kommt weg", { id: "gone" }));
    await settle(600);
    expect(onObs()).toEqual(["bleibt", "kommt weg"]);

    receive(clearMessage("gone"));
    await settle();
    expect(feed()).toEqual(["bleibt"]);
    expect(onObs()).toEqual(["bleibt"]);
  });

  it("entfernt auch bei Dauerverkehr ohne Veröffentlichungspause", async () => {
    receive(privmsg("kommt weg", { id: "gone" }));
    await settle(600);
    for (let i = 0; i < 5; i += 1) {
      receive(privmsg(`weiter ${i}`));
      await settle(100);
    }
    receive(clearMessage("gone"));
    await settle();
    expect(onObs()).not.toContain("kommt weg");
  });

  it("CLEARCHAT mit Nutzer-ID entfernt nur dessen Beiträge", async () => {
    receive(privmsg("a1", { userId: "1" }), privmsg("b", { userId: "2" }), privmsg("a2", { userId: "1" }));
    await settle(600);
    receive(clearUser("1"));
    await settle();
    expect(feed()).toEqual(["b"]);
    expect(onObs()).toEqual(["b"]);
  });

  it("CLEARCHAT ohne Ziel leert den Twitch-Feed, andere Plattformen bleiben", async () => {
    useChatStore.getState().pushBatch([{
      id: "youtube:1", provider: "youtube", channelId: "yt", messageId: "1", userId: "y", displayName: "Y",
      roles: ["everyone"], text: "von youtube", timestampMs: 1,
    }]);
    receive(privmsg("a", { userId: "1" }), privmsg("b", { userId: "2" }));
    await settle(600);
    twitchChat.send("bot");
    await settle();
    receive(clearAll);
    await settle();
    expect(feed()).toEqual(["von youtube"]);
    expect(onObs()).toEqual(["von youtube"]);
  });

  it("eine Löschung, die vor der Freigabe eintrifft, verhindert die Veröffentlichung", async () => {
    receive(privmsg("zu spät", { id: "pending" }), clearMessage("pending"), privmsg("auch weg", { userId: "9" }), clearUser("9"));
    await settle(600);
    expect(feed()).toEqual([]);
    expect(downstream).toEqual([]);
    expect(everythingSentToObs()).not.toContain("zu spät");
  });

  it("zeigt nach einer Löschung kein altes Emote erneut", async () => {
    emotes.start(context);
    receive(privmsg("Kappa", { extra: ";emotes=25:0-4" }), privmsg("kommt weg", { id: "gone" }));
    await settle(600);
    publish.mockClear();
    receive(clearMessage("gone"));
    await settle();
    expect(publish.mock.calls.filter(([route]) => route === "emote-gigantify")).toEqual([]);
  });
});
