/**
 * EventSub-Revocation (Befund 11.11.): begrenzter Wiederanlauf statt Sackgasse.
 *
 * Abgesichert wird die Semantik, die vorher fehlte:
 * - Ein Widerruf baut die Session neu auf und legt ALLE Abos erneut an
 *   (sonst bleiben Alerts/TTS/Resubs/Raids bis zum App-Neustart still tot).
 * - Die Obergrenze ist hart: danach ein erklärbarer error (welcher Typ
 *   widerrufen wurde) und KEIN weiterer Socket — kein Endlos-Loop gegen einen
 *   dauerhaft entzogenen Token, aber auch kein simulierter Erfolg.
 * - Der Generation-Guard gilt auch für den verspäteten Wiederanlauf: ein nach
 *   stop() feuernder Timer reaktiviert die beendete Sitzung nicht.
 * - Mehrere Widerrufe kurz hintereinander lösen genau EINEN Wiederanlauf aus.
 * - Eine stabil gebliebene Sitzung gibt das Budget wieder frei (ein transienter
 *   Widerruf ist nicht für den Rest der App-Lebensdauer „verbraucht").
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TWITCH_SUBSCRIPTION_TYPES,
  type ConnectionState,
  type TwitchEvent,
} from "@cactus/contracts";

const { helixFetch, validateConnection, checkPolicy, enqueue, grantedScopes } = vi.hoisted(() => ({
  helixFetch: vi.fn(), validateConnection: vi.fn(), checkPolicy: vi.fn(), enqueue: vi.fn(), grantedScopes: vi.fn(),
}));
// Gespeicherte Rechte des Tokens; `null` = unbekannt (dann werden wie bisher alle Abos versucht).
vi.mock("./scopes", () => ({ grantedScopes }));
vi.mock("@/services/tts", () => ({ ttsService: { checkPolicy, enqueue } }));

vi.mock("./api", () => ({
  twitchApi: { helixFetch, validateConnection },
}));

import {
  isTwitchEventSubUrl,
  mapEventSubNotification,
  nativePollSnapshot,
  nativePredictionSnapshot,
  twitchEventSub,
} from "./eventsub";
import { runTtsForResubscription } from "@/hooks/use-tts";
import { TwitchApiError } from "./api-error";

/** Minimaler WebSocket-Double: zählt Instanzen und nimmt Servernachrichten an. */
class FakeWebSocket {
  static instances: FakeWebSocket[] = [];

  url: string;
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  close(): void {
    this.closed = true;
  }

  /** Servernachricht einspielen (Envelope-Form wie im Twitch-Protokoll). */
  receive(
    messageType: string,
    payload: Record<string, unknown>,
    messageId?: string,
    timestamp?: string,
  ): void {
    this.onmessage?.({
      data: JSON.stringify({
        metadata: {
          message_type: messageType,
          message_id: messageId,
          ...(timestamp !== undefined ? { message_timestamp: timestamp } : {}),
        },
        payload,
      }),
    });
  }
}

const states: Array<{ state: ConnectionState; detail: string }> = [];
let unsubscribe: (() => void) | null = null;

function socketAt(index: number): FakeWebSocket {
  const ws = FakeWebSocket.instances[index];
  if (ws === undefined) throw new Error(`erwarteter Socket #${index} wurde nie geöffnet`);
  return ws;
}

function lastState(): { state: ConnectionState; detail: string } {
  const last = states.at(-1);
  if (last === undefined) throw new Error("kein Zustand gemeldet");
  return last;
}

function welcome(ws: FakeWebSocket, sessionId: string): void {
  ws.receive("session_welcome", { session: { id: sessionId, keepalive_timeout_seconds: 10 } });
}

function keepalive(ws: FakeWebSocket): void {
  ws.receive("session_keepalive", {});
}

function revocation(ws: FakeWebSocket, type: string, status = "authorization_revoked"): void {
  ws.receive("revocation", { subscription: { type, status } });
}

/**
 * Notification mit festem Zeitstempel einspielen. Die Snapshot-Funktionen
 * nehmen ihre Vergleichszeit als Parameter, aber atMs kommt aus diesem
 * Zeitstempel — ein fester Wert hält die Erwartungen lesbar.
 */
function notify(
  ws: FakeWebSocket,
  type: string,
  event: Record<string, unknown>,
  messageId: string,
  atIso = "2026-11-13T10:00:00.000Z",
): void {
  ws.receive("notification", { subscription: { type }, event }, messageId, atIso);
}

/** Alle von helixFetch angelegten Abo-Bodies (Reihenfolge = SUBSCRIPTIONS). */
function subscriptionBodies(): Array<{ type: string; condition: Record<string, string> }> {
  return helixFetch.mock.calls.map((call) => {
    const init = call[1] as { body: { type: string; condition: Record<string, string> } };
    return init.body;
  });
}

/** Microtasks leerlaufen lassen (createSubscriptions awaitet sequenziell). */
async function flush(rounds = 80): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

/** Sitzung öffnen, welcome einspielen und die Abo-Anlage abschließen lassen. */
async function startConnected(): Promise<FakeWebSocket> {
  twitchEventSub.start({ broadcasterUserId: "4242" });
  const ws = socketAt(FakeWebSocket.instances.length - 1);
  welcome(ws, `session-${FakeWebSocket.instances.length}`);
  await flush();
  return ws;
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.instances.length = 0;
  states.length = 0;
  helixFetch.mockReset();
  helixFetch.mockResolvedValue({ data: [] });
  // channel.follow v2 braucht moderator_user_id = Token-Inhaber (eventsub.ts).
  validateConnection.mockReset();
  validateConnection.mockResolvedValue({ login: "caster", userId: "7777" });
  grantedScopes.mockReset();
  grantedScopes.mockResolvedValue(null);
  vi.stubGlobal("WebSocket", FakeWebSocket);
  unsubscribe = twitchEventSub.onState((state, detail) => {
    states.push({ state, detail: detail ?? "" });
  });
});

afterEach(() => {
  unsubscribe?.();
  unsubscribe = null;
  twitchEventSub.stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/**
 * Zahl der Abos HART geschrieben (16): wer SUBSCRIPTIONS ändert, muss diese
 * Zahl und die Typenliste bewusst anpassen — ein Ablesen von
 * SUBSCRIPTIONS.length würde die Erwartung tautologisch machen.
 */
const EXPECTED_SUBSCRIPTION_COUNT = 28; // channel.raid je Richtung ein Abo (16.11.2026)

describe("twitchEventSub Abos und Conditions (§11)", () => {
  it("legt genau die vertraglich aufgelisteten Typen an, mit der jeweils von Twitch verlangten Kanal-Condition", async () => {
    await startConnected();
    const bodies = subscriptionBodies();
    expect(bodies).toHaveLength(EXPECTED_SUBSCRIPTION_COUNT);
    // channel.raid zweimal: eingehend (to_) und ausgehend (from_).
    const expectedTypes = [...TWITCH_SUBSCRIPTION_TYPES].flatMap((type) =>
      type === "channel.raid" ? [type, type] : [type],
    );
    expect(bodies.map((b) => b.type)).toEqual(expectedTypes);
    for (const body of bodies) {
      if (body.type === "channel.raid") continue;
      expect(body.condition.broadcaster_user_id).toBe("4242");
    }
    // Twitch kennt bei channel.raid KEIN broadcaster_user_id (400 „Field
    // validation for from_broadcaster_user_id failed", Generalprobe 16.11.2026).
    expect(bodies.filter((b) => b.type === "channel.raid").map((b) => b.condition)).toEqual([
      { to_broadcaster_user_id: "4242" },
      { from_broadcaster_user_id: "4242" },
    ]);
  });

  it("setzt bei channel.follow v2 die moderator_user_id des Token-Inhabers", async () => {
    await startConnected();
    const follow = subscriptionBodies().find((b) => b.type === "channel.follow");
    // v2 ohne moderator_user_id antwortet mit 400 — das Abo wäre tot, bevor
    // ein Event laufen konnte (Follow-Alert/Recap still verloren).
    expect(follow?.condition).toEqual({
      broadcaster_user_id: "4242",
      moderator_user_id: "7777",
    });
    // ...und die Follow-Identität wird nur EINMAL geholt, nicht pro Abo.
    expect(validateConnection).toHaveBeenCalledTimes(1);
  });

  it("meldet channel.follow ehrlich als Fehlschlag, wenn keine Token-Identität zu holen ist", async () => {
    validateConnection.mockRejectedValue(new Error("no access token stored — not connected"));
    await startConnected();
    const detail = lastState();
    expect(detail.state).toBe("degraded");
    expect(detail.detail).toContain("channel.follow: moderator_user_id unavailable");
    expect(detail.detail).toContain("20/28 subscriptions");
    // Alle gescheiterten Typen stehen in der Anzeige, nicht nur der erste.
    expect(detail.detail).toContain("failed: channel.follow, channel.shoutout.create");
    // Kein Request für moderator_user_id-pflichtige Abos: Bedingung wäre unvollständig.
    expect(subscriptionBodies().some((b) => b.type === "channel.follow")).toBe(false);
    expect(subscriptionBodies().some((b) => b.type === "automod.message.hold")).toBe(false);
  });
});

/** Rechte der Erstanmeldung (Audit 07): Chat, Kanalpunkte und die Lese-Rechte der Basis-Ereignisse. */
const BASE_SCOPES = [
  "chat:read",
  "chat:edit",
  "channel:read:redemptions",
  "channel:read:subscriptions",
  "bits:read",
  "moderator:read:followers",
  "channel:read:hype_train",
  "channel:read:ads",
];

describe("twitchEventSub Abos nach erteilten Rechten (Audit 07)", () => {
  it("legt mit den Basisrechten nur die Abos an, die sie tragen, und meldet connected statt degraded", async () => {
    grantedScopes.mockResolvedValue(BASE_SCOPES);
    await startConnected();
    const types = subscriptionBodies().map((b) => b.type);
    // Moderation, AutoMod, Entbann-Anfragen, Shield, Shoutouts, Umfragen und Vorhersagen brauchen mehr Rechte.
    expect(types).toHaveLength(14);
    for (const skipped of [
      "channel.poll.begin",
      "channel.prediction.end",
      "channel.shoutout.create",
      "channel.shield_mode.begin",
      "automod.message.hold",
      "channel.unban_request.create",
    ]) {
      expect(types).not.toContain(skipped);
    }
    for (const kept of ["stream.online", "channel.follow", "channel.subscribe", "channel.cheer", "channel.hype_train.end", "channel.ad_break.begin"]) {
      expect(types).toContain(kept);
    }
    // Ein bewusst nicht freigegebenes Recht ist kein Fehler.
    expect(lastState()).toEqual({ state: "connected", detail: "14 subscriptions" });
  });

  it("nimmt für Umfragen, Shoutouts und Shield-Mode wahlweise das Lese- oder das Verwaltungsrecht", async () => {
    grantedScopes.mockResolvedValue([...BASE_SCOPES, "channel:read:polls", "moderator:read:shoutouts", "moderator:manage:shield_mode"]);
    await startConnected();
    const types = subscriptionBodies().map((b) => b.type);
    expect(types).toEqual(expect.arrayContaining(["channel.poll.begin", "channel.poll.end", "channel.shoutout.create", "channel.shield_mode.end"]));
    expect(types).not.toContain("channel.prediction.begin");
    expect(types).not.toContain("automod.message.hold");
    expect(types).toHaveLength(14 + 3 + 1 + 2);
  });

  it("legt alle Abos an, wenn die Rechte unbekannt sind (Altbestand ohne gespeicherte Liste)", async () => {
    grantedScopes.mockResolvedValue(null);
    await startConnected();
    expect(subscriptionBodies()).toHaveLength(EXPECTED_SUBSCRIPTION_COUNT);
    expect(lastState().detail).toBe(`${EXPECTED_SUBSCRIPTION_COUNT} subscriptions`);
  });

  it("meldet einen Fehlschlag unter den versuchten Abos weiterhin als degraded mit der richtigen Zählung", async () => {
    grantedScopes.mockResolvedValue(BASE_SCOPES);
    helixFetch.mockImplementation(async (_path: string, init: { body: { type: string } }) => {
      if (init.body.type === "channel.cheer") throw new Error("Twitch API 403: Missing scope");
      return { data: [] };
    });
    await startConnected();
    expect(lastState().state).toBe("degraded");
    expect(lastState().detail).toContain("13/14 subscriptions — failed: channel.cheer");
  });

  it("liest die Rechte nach einem Widerruf neu und legt dann auch die neu freigegebenen Abos an", async () => {
    grantedScopes.mockResolvedValue(BASE_SCOPES);
    const first = await startConnected();
    expect(subscriptionBodies()).toHaveLength(14);

    // Die Streamerin schaltet Moderation frei; der Neuaufbau muss die neuen Rechte sehen.
    grantedScopes.mockResolvedValue([...BASE_SCOPES, "moderator:manage:automod", "moderator:manage:shield_mode"]);
    revocation(first, "channel.subscribe");
    await vi.advanceTimersByTimeAsync(2_000);
    welcome(socketAt(1), "session-neu");
    await flush();
    const types = subscriptionBodies().slice(14).map((b) => b.type);
    expect(types).toContain("automod.message.hold");
    expect(types).toContain("channel.shield_mode.begin");
    expect(types).not.toContain("channel.poll.begin");
  });
});

describe("twitchEventSub revocation-Wiederanlauf (§11, Befund 11.11.)", () => {
  it("baut nach einem Widerruf eine neue Session und abonniert erneut", async () => {
    const first = await startConnected();
    expect(lastState()).toEqual({
      state: "connected",
      detail: `${EXPECTED_SUBSCRIPTION_COUNT} subscriptions`,
    });
    expect(helixFetch).toHaveBeenCalledTimes(EXPECTED_SUBSCRIPTION_COUNT);

    revocation(first, "channel.subscribe");
    expect(lastState().state).toBe("reconnecting");
    expect(lastState().detail).toContain("channel.subscribe");
    expect(lastState().detail).toContain("attempt 1/3");

    await vi.advanceTimersByTimeAsync(2_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    const second = socketAt(1);
    expect(first.closed).toBe(true); // alte Session darf nicht offen bleiben

    welcome(second, "session-neu");
    await flush();
    expect(lastState()).toEqual({
      state: "connected",
      detail: `${EXPECTED_SUBSCRIPTION_COUNT} subscriptions`,
    });
    expect(helixFetch).toHaveBeenCalledTimes(EXPECTED_SUBSCRIPTION_COUNT * 2);
    // Die neue Session-ID muss in den Transport — sonst landen die Abos
    // weiterhin auf der toten Sitzung.
    const lastCall = helixFetch.mock.calls.at(-1)?.[1] as { body: { transport: { session_id: string } } };
    expect(lastCall.body.transport.session_id).toBe("session-neu");
  });

  it("stoppt nach 3 Wiederanläufen mit erklärbarem error und öffnet keinen weiteren Socket", async () => {
    const first = await startConnected();
    revocation(first, "channel.cheer");
    await vi.advanceTimersByTimeAsync(2_000);
    const second = socketAt(1);
    welcome(second, "s2");
    await flush();

    revocation(second, "channel.raid");
    await vi.advanceTimersByTimeAsync(4_000);
    const third = socketAt(2);
    welcome(third, "s3");
    await flush();

    revocation(third, "stream.online");
    await vi.advanceTimersByTimeAsync(8_000);
    const fourth = socketAt(3);
    welcome(fourth, "s4");
    await flush();
    expect(FakeWebSocket.instances).toHaveLength(4);

    // Budget erschöpft → ehrlicher error statt weiterem Versuch.
    revocation(fourth, "channel.follow");
    const error = lastState();
    expect(error.state).toBe("error");
    expect(error.detail).toContain("channel.follow");
    expect(error.detail).toContain("3 attempts");
    // Die früher widerrufenen Typen bleiben im Detail sichtbar.
    expect(error.detail).toContain("channel.cheer");

    // Kurz warten (unterhalb des Keepalive-Watchdogs): es darf kein Socket folgen.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeWebSocket.instances).toHaveLength(4);
    expect(lastState().state).toBe("error");
  });

  it("reaktiviert eine gestoppte Sitzung nicht durch einen verspäteten Wiederanlauf", async () => {
    const first = await startConnected();
    revocation(first, "channel.subscribe");
    expect(FakeWebSocket.instances).toHaveLength(1);

    twitchEventSub.stop();
    states.length = 0;
    await vi.advanceTimersByTimeAsync(20_000);

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(states).toEqual([]); // eine tote Sitzung meldet nichts mehr
  });

  it("löst bei mehreren Widerrufen gleichzeitig nur EINEN Wiederanlauf aus", async () => {
    const first = await startConnected();
    // authorization_revoked trifft real ALLE Abos — die Meldungen kommen
    // kurz hintereinander auf demselben Socket an.
    revocation(first, "stream.online");
    revocation(first, "stream.offline");
    revocation(first, "channel.follow");
    expect(states.filter((s) => s.state === "reconnecting")).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it("gibt das Wiederanlauf-Budget nach einer stabilen Sitzung wieder frei", async () => {
    const first = await startConnected();
    revocation(first, "channel.subscribe");
    await vi.advanceTimersByTimeAsync(2_000);
    const second = socketAt(1);
    welcome(second, "s2");
    await flush();
    expect(lastState().state).toBe("connected");

    // 60 s stabil halten (Keepalives verhindern den Watchdog-Reconnect):
    // ein transienter Widerruf darf das Budget nicht dauerhaft verbrauchen.
    for (let i = 0; i < 6; i += 1) {
      await vi.advanceTimersByTimeAsync(10_000);
      keepalive(second);
    }
    expect(FakeWebSocket.instances).toHaveLength(2);

    revocation(second, "channel.raid");
    expect(lastState().state).toBe("reconnecting");
    expect(lastState().detail).toContain("attempt 1/3"); // Budget war zurückgesetzt
  });
});

it("EventSub abonniert Re-Subs und übergibt den Originaltext an die TTS-Regeln", async () => {
  checkPolicy.mockReset().mockReturnValueOnce({ allowed: true }).mockReturnValueOnce({ allowed: false });
  enqueue.mockReset();
  const listener = vi.fn((event: TwitchEvent) => {
    if (event.subscriptionType === "channel.subscription.message") runTtsForResubscription(event);
  });
  const stop = twitchEventSub.onEvent(listener);
  try {
    const socket = await startConnected();
    expect(helixFetch).toHaveBeenCalledWith("eventsub/subscriptions", expect.objectContaining({
      body: expect.objectContaining({ type: "channel.subscription.message", condition: { broadcaster_user_id: "4242" } }),
    }));
    socket.receive("notification", {
      subscription: { type: "channel.subscription.message" },
      event: { user_id: "user-2", user_login: "viewer", message: { text: "Danke für den Stream" } },
    }, "resub-first");
    expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      subscriptionType: "channel.subscription.message", userId: "user-2", userName: "viewer", message: "Danke für den Stream",
    }));
    expect(checkPolicy).toHaveBeenCalledWith({ source: "resub", senderRoles: ["subscriber"], senderUserId: "user-2" });
    expect(enqueue).toHaveBeenCalledExactlyOnceWith({
      source: "resub", route: "local-preview", text: "Danke für den Stream",
      requestedBy: { userId: "user-2", displayName: "viewer" },
    });
    socket.receive("notification", {
      subscription: { type: "channel.subscription.message" },
      event: { user_id: "user-2", user_login: "viewer", message: { text: "Zweite Nachricht" } },
    }, "resub-second");
    expect(checkPolicy).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

describe("twitchEventSub Geschenk-Abo und Resub-Fakten (§11/§16)", () => {
  it("abonniert channel.subscription.gift mit broadcaster-Bedingung", async () => {
    await startConnected();
    const gift = subscriptionBodies().find((b) => b.type === "channel.subscription.gift");
    expect(gift?.condition).toEqual({ broadcaster_user_id: "4242" });
  });

  it("mappt Stückzahl, Tier und kumulierte Gaben des Geschenk-Abos", async () => {
    const events: TwitchEvent[] = [];
    const stop = twitchEventSub.onEvent((event) => events.push(event));
    try {
      const socket = await startConnected();
      notify(
        socket,
        "channel.subscription.gift",
        {
          user_id: "1234",
          user_login: "cool_user",
          broadcaster_user_id: "4242",
          total: 5,
          tier: "2000",
          cumulative_total: 284,
          is_anonymous: false,
        },
        "gift-1",
        "2026-11-13T10:00:00.000Z",
      );
      expect(events[0]).toEqual({
        eventId: "gift-1",
        subscriptionType: "channel.subscription.gift",
        atMs: Date.parse("2026-11-13T10:00:00.000Z"),
        userId: "1234",
        userName: "cool_user",
        tier: "2000",
        count: 5,
        cumulativeTotal: 284,
        isAnonymous: false,
      });
      expect(events).toHaveLength(1);
    } finally {
      stop();
    }
  });

  it("erfindet keinen Namen für eine anonyme Gabe und kein Tier, wenn keines kam", async () => {
    const events: TwitchEvent[] = [];
    const stop = twitchEventSub.onEvent((event) => events.push(event));
    try {
      const socket = await startConnected();
      notify(
        socket,
        "channel.subscription.gift",
        { user_id: null, user_login: null, total: 2, is_anonymous: true },
        "gift-2",
        "2026-11-13T10:00:00.000Z",
      );
      const gift = events[0];
      expect(gift).toEqual({
        eventId: "gift-2",
        subscriptionType: "channel.subscription.gift",
        atMs: Date.parse("2026-11-13T10:00:00.000Z"),
        userId: "",
        userName: "anonymous",
        count: 2,
        isAnonymous: true,
      });
    } finally {
      stop();
    }
  });

  it("liefert eine Gabe ohne Stückzahl nicht aus (nichts erfinden)", async () => {
    const events: TwitchEvent[] = [];
    const stop = twitchEventSub.onEvent((event) => events.push(event));
    try {
      const socket = await startConnected();
      notify(socket, "channel.subscription.gift", { user_id: "1", total: 0 }, "gift-3");
      expect(events).toEqual([]);
    } finally {
      stop();
    }
  });

  it("mappt Monate und Tier der Resub-Nachricht an den TTS-/Recap-Pfad", async () => {
    const events: TwitchEvent[] = [];
    const stop = twitchEventSub.onEvent((event) => events.push(event));
    try {
      const socket = await startConnected();
      notify(
        socket,
        "channel.subscription.message",
        {
          user_id: "user-2",
          user_login: "viewer",
          tier: "3000",
          cumulative_months: 14,
          duration_months: 1,
          streak_months: 3,
          message: { text: "Dabei seit 14 Monaten" },
        },
        "resub-map-1",
        "2026-11-13T10:00:00.000Z",
      );
      expect(events[0]).toEqual({
        eventId: "resub-map-1",
        subscriptionType: "channel.subscription.message",
        atMs: Date.parse("2026-11-13T10:00:00.000Z"),
        userId: "user-2",
        userName: "viewer",
        message: "Dabei seit 14 Monaten",
        tier: "3000",
        cumulativeMonths: 14,
        durationMonths: 1,
        streakMonths: 3,
      });
    } finally {
      stop();
    }
  });

  it("lässt Tier und Monate weg, wenn Twitch sie nicht sendet (streak null = Opt-Out)", async () => {
    const events: TwitchEvent[] = [];
    const stop = twitchEventSub.onEvent((event) => events.push(event));
    try {
      const socket = await startConnected();
      notify(
        socket,
        "channel.subscription.message",
        {
          user_id: "user-2",
          user_login: "viewer",
          cumulative_months: 7,
          duration_months: 1,
          streak_months: null,
          message: { text: "Monate ohne Opt-out-Angabe" },
        },
        "resub-map-2",
        "2026-11-13T10:00:00.000Z",
      );
      expect(events[0]).toEqual({
        eventId: "resub-map-2",
        subscriptionType: "channel.subscription.message",
        atMs: Date.parse("2026-11-13T10:00:00.000Z"),
        userId: "user-2",
        userName: "viewer",
        message: "Monate ohne Opt-out-Angabe",
        cumulativeMonths: 7,
        durationMonths: 1,
      });
    } finally {
      stop();
    }
  });
});

describe("twitchEventSub native Umfragen und Predictions (§15/§16)", () => {
  const POLL = {
    id: "poll-1",
    title: "Pizza oder Sushi?",
    choices: [
      { id: "c1", title: "Pizza", votes: 3 },
      { id: "c2", title: "Sushi", votes: 1 },
    ],
  };
  const PREDICTION = {
    id: "pred-1",
    title: "Schafft er den Run?",
    outcomes: [
      { id: "o1", title: "Ja", users: 4, channel_points: 400 },
      { id: "o2", title: "Nein", users: 1, channel_points: 100 },
    ],
  };

  it("baut aus begin/progress/end einen Lauf und lässt das Ergebnis auslaufen", async () => {
    const socket = await startConnected();
    expect(nativePollSnapshot(0)).toBeNull();

    notify(socket, "channel.poll.begin", { ...POLL, ends_at: "2026-11-13T10:05:00.000Z" }, "p-1", "2026-11-13T10:00:00.000Z");
    expect(nativePollSnapshot(Date.parse("2026-11-13T10:00:30.000Z"))).toEqual({
      id: "poll-1",
      title: "Pizza oder Sushi?",
      status: "running",
      options: [
        { label: "Pizza", votes: 3 },
        { label: "Sushi", votes: 1 },
      ],
      endsAtMs: Date.parse("2026-11-13T10:05:00.000Z"),
      updatedAtMs: Date.parse("2026-11-13T10:00:00.000Z"),
    });

    // progress: derselbe Lauf, höhere Stimmen — nichts wird addiert.
    notify(
      socket,
      "channel.poll.progress",
      { ...POLL, choices: [{ id: "c1", title: "Pizza", votes: 9 }, { id: "c2", title: "Sushi", votes: 4 }] },
      "p-2",
      "2026-11-13T10:02:00.000Z",
    );
    expect(nativePollSnapshot(Date.parse("2026-11-13T10:02:30.000Z"))?.options[0]?.votes).toBe(9);

    // end: Ende-Status aus der Payload, Ergebnis bleibt 30 s sichtbar.
    notify(
      socket,
      "channel.poll.end",
      { ...POLL, status: "completed", ended_at: "2026-11-13T10:05:00.000Z" },
      "p-3",
      "2026-11-13T10:05:00.000Z",
    );
    const ended = nativePollSnapshot(Date.parse("2026-11-13T10:05:20.000Z"));
    expect(ended?.status).toBe("completed");
    expect(ended?.endsAtMs).toBeUndefined();
    expect(nativePollSnapshot(Date.parse("2026-11-13T10:05:31.000Z"))).toBeNull();
  });

  it("folgt dem Zustandswechsel einer Prediction: open, locked, resolved", async () => {
    const socket = await startConnected();
    notify(socket, "channel.prediction.begin", PREDICTION, "d-1", "2026-11-13T10:00:00.000Z");
    expect(nativePredictionSnapshot(Date.parse("2026-11-13T10:00:01.000Z"))?.status).toBe("open");

    notify(socket, "channel.prediction.lock", PREDICTION, "d-2", "2026-11-13T10:01:00.000Z");
    const locked = nativePredictionSnapshot(Date.parse("2026-11-13T10:01:01.000Z"));
    expect(locked?.status).toBe("locked");
    // votes = gesetzte Kanalpunkte (wie bei der lokalen Prediction).
    expect(locked?.options).toEqual([
      { label: "Ja", votes: 400 },
      { label: "Nein", votes: 100 },
    ]);

    // Der Endstatus kommt aus der Payload (resolved | canceled), nicht aus
    // einem von der App erfundenen Wort.
    notify(
      socket,
      "channel.prediction.end",
      { ...PREDICTION, status: "resolved", winning_outcome_id: "o1" },
      "d-3",
      "2026-11-13T10:05:00.000Z",
    );
    expect(nativePredictionSnapshot(Date.parse("2026-11-13T10:05:01.000Z"))?.status).toBe("resolved");
    expect(nativePredictionSnapshot(Date.parse("2026-11-13T10:05:31.000Z"))).toBeNull();
  });

  it("übernimmt einen Lauf, dessen Beginn im Reconnect verloren ging", async () => {
    const socket = await startConnected();
    notify(socket, "channel.poll.progress", POLL, "p-10", "2026-11-13T10:00:00.000Z");
    expect(nativePollSnapshot(Date.parse("2026-11-13T10:00:01.000Z"))?.id).toBe("poll-1");

    // Ein Lauf mit anderer ID verdrängt den alten (nie zwei Läufe auf einer Route).
    notify(socket, "channel.poll.begin", { ...POLL, id: "poll-2" }, "p-11", "2026-11-13T10:01:00.000Z");
    expect(nativePollSnapshot(Date.parse("2026-11-13T10:01:01.000Z"))?.id).toBe("poll-2");
  });

  it("wirft native Läufe bei start() und stop() weg, aber nicht bei einem Reconnect", async () => {
    const first = await startConnected();
    notify(first, "channel.poll.begin", POLL, "p-20", "2026-11-13T10:00:00.000Z");
    expect(nativePollSnapshot(Date.parse("2026-11-13T10:00:01.000Z"))).not.toBeNull();

    // Reconnect derselben Sitzung: der laufende Poll darf nicht verschwinden.
    first.onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1_000);
    const second = socketAt(1);
    welcome(second, "session-neu");
    await flush();
    expect(nativePollSnapshot(Date.parse("2026-11-13T10:00:01.000Z"))?.id).toBe("poll-1");

    // Neuer Start (andere Sitzung/Konfiguration) löscht den Spiegel.
    twitchEventSub.start({ broadcasterUserId: "4242" });
    expect(nativePollSnapshot(Date.parse("2026-11-13T10:00:01.000Z"))).toBeNull();

    notify(socketAt(2), "channel.prediction.begin", PREDICTION, "d-20", "2026-11-13T10:00:00.000Z");
    expect(nativePredictionSnapshot(Date.parse("2026-11-13T10:00:01.000Z"))).not.toBeNull();
    twitchEventSub.stop();
    expect(nativePredictionSnapshot(Date.parse("2026-11-13T10:00:01.000Z"))).toBeNull();
  });
});

describe("mapEventSubNotification — erweiterte Events (Option C)", () => {
  it("mappt ad_break.begin, shoutout.create, hype_train.begin und shield_mode.begin", () => {
    const adBreak = mapEventSubNotification("ev-ad", 1000, "channel.ad_break.begin", {
      duration_seconds: 90,
      is_automatic: false,
      started_at: "2026-11-14T18:00:00Z",
    });
    expect(adBreak).toMatchObject({
      subscriptionType: "channel.ad_break.begin",
      durationSeconds: 90,
      isAutomatic: false,
    });

    const shoutout = mapEventSubNotification("ev-so", 2000, "channel.shoutout.create", {
      to_broadcaster_user_id: "999",
      to_broadcaster_user_name: "FriendChannel",
      viewer_count: 42,
    });
    expect(shoutout).toMatchObject({
      subscriptionType: "channel.shoutout.create",
      toUserId: "999",
      toUserName: "FriendChannel",
      viewerCount: 42,
    });

    const hype = mapEventSubNotification("ev-ht", 3000, "channel.hype_train.begin", {
      level: 3,
      total: 1500,
      goal: 2000,
    });
    expect(hype).toMatchObject({
      subscriptionType: "channel.hype_train.begin",
      level: 3,
      total: 1500,
      goal: 2000,
    });

    const timed = mapEventSubNotification("ev-ht2", 3000, "channel.hype_train.progress", {
      id: "train-1",
      level: 2,
      total: 1600,
      progress: 600,
      goal: 1000,
      expires_at: "2026-11-20T20:00:00Z",
    });
    expect(timed).toMatchObject({ trainId: "train-1", total: 1600, progress: 600, expiresAtMs: Date.parse("2026-11-20T20:00:00Z") });
    expect(hype).not.toHaveProperty("expiresAtMs");

    const shield = mapEventSubNotification("ev-sm", 4000, "channel.shield_mode.begin", {
      moderator_user_name: "ModAlice",
    });
    expect(shield).toMatchObject({
      subscriptionType: "channel.shield_mode.begin",
      moderatorUserName: "ModAlice",
    });

    const hold = mapEventSubNotification("ev-am1", 5000, "automod.message.hold", {
      message_id: "msg-9",
      user_id: "u-9",
      user_name: "Chatter",
      reason: "automod",
      automod: { category: "aggression", level: 2 },
      message: { text: "bad text" },
    });
    expect(hold).toMatchObject({
      subscriptionType: "automod.message.hold",
      messageId: "msg-9",
      userName: "Chatter",
      text: "bad text",
      reason: "aggression",
      level: 2,
    });

    const update = mapEventSubNotification("ev-am2", 6000, "automod.message.update", {
      message_id: "msg-9",
      user_id: "u-9",
      user_name: "Chatter",
      status: "approved",
      moderator_user_name: "ModAlice",
    });
    expect(update).toMatchObject({
      subscriptionType: "automod.message.update",
      messageId: "msg-9",
      status: "approved",
      moderatorUserName: "ModAlice",
    });

    const unbanReq = mapEventSubNotification("ev-ub1", 7000, "channel.unban_request.create", {
      id: "req-1",
      user_id: "u-5",
      user_name: "BannedUser",
      text: "Sorry, won't happen again",
    });
    expect(unbanReq).toMatchObject({
      subscriptionType: "channel.unban_request.create",
      requestId: "req-1",
      userName: "BannedUser",
      text: "Sorry, won't happen again",
    });

    const unbanResolve = mapEventSubNotification("ev-ub2", 8000, "channel.unban_request.resolve", {
      id: "req-1",
      user_id: "u-5",
      user_name: "BannedUser",
      status: "approved",
      resolution_text: "Welcome back",
    });
    expect(unbanResolve).toMatchObject({
      subscriptionType: "channel.unban_request.resolve",
      requestId: "req-1",
      status: "approved",
      resolutionText: "Welcome back",
    });
  });
});

describe("channel.raid — Richtung (Generalprobe 16.11.2026)", () => {
  it("markiert den Raid als ausgehend, wenn from = eigener Kanal", () => {
    twitchEventSub.start({ broadcasterUserId: "4242" });
    try {
      const outgoing = mapEventSubNotification("r-out", 1, "channel.raid", {
        from_broadcaster_user_id: "4242",
        from_broadcaster_user_login: "ich",
        to_broadcaster_user_id: "999",
        to_broadcaster_user_login: "ziel",
        viewers: 12,
      });
      expect(outgoing).toMatchObject({ outgoing: true, toUserName: "ziel" });
      const incoming = mapEventSubNotification("r-in", 1, "channel.raid", {
        from_broadcaster_user_id: "999",
        from_broadcaster_user_login: "raider",
        to_broadcaster_user_id: "4242",
        to_broadcaster_user_login: "ich",
        viewers: 30,
      });
      expect(incoming).not.toHaveProperty("outgoing");
    } finally {
      twitchEventSub.stop();
    }
  });
});

describe("EventSub Reconnect-Ziele", () => {
  it("akzeptiert nur den sicheren EventSub-Endpunkt", () => {
    expect(isTwitchEventSubUrl("wss://eventsub.wss.twitch.tv/ws?challenge=abc")).toBe(true);
    expect(isTwitchEventSubUrl("wss://evil.example/ws")).toBe(false);
    expect(isTwitchEventSubUrl("wss://twitch.tv.evil.example/ws")).toBe(false);
    // Negative test fixture only, no connection or script execution.
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket
    expect(isTwitchEventSubUrl("ws://eventsub.wss.twitch.tv/ws")).toBe(false);
    expect(isTwitchEventSubUrl("kein url")).toBe(false);
  });
});

describe("Anzeigenamen (Live-Probe 08.12.2026)", () => {
  it("nutzt den Anzeigenamen von Twitch und fällt nur ohne ihn auf den Login zurück", () => {
    const map = (type: string, event: Record<string, unknown>) => mapEventSubNotification("ev-name", 1, type, event);
    expect(map("channel.follow", { user_id: "1", user_login: "raidrita", user_name: "RaidRita" })).toMatchObject({ userName: "RaidRita" });
    expect(map("channel.cheer", { user_id: "1", user_login: "bea", user_name: "BitsBea", bits: 5 })).toMatchObject({ userName: "BitsBea" });
    expect(map("channel.cheer", { user_id: null, user_login: null, user_name: null, bits: 5 })).toMatchObject({ userName: "anonymous" });
    expect(map("channel.raid", {
      from_broadcaster_user_id: "2", from_broadcaster_user_login: "sakura", from_broadcaster_user_name: "さくら",
      to_broadcaster_user_login: "ziel", to_broadcaster_user_name: "ZielKanal", viewers: 3,
    })).toMatchObject({ fromUserName: "さくら", toUserName: "ZielKanal" });
  });
});

describe("EventSub – Wechsel und Ratenbegrenzung", () => {
  function switchServer(old: FakeWebSocket): void {
    old.receive("session_reconnect", { session: { reconnect_url: "wss://eventsub.wss.twitch.tv/ws?test=1%2B2&token=a%3D" } });
  }

  it("empfängt bis zum Welcome auf dem alten Socket und übernimmt Abos und Deduplizierung", async () => {
    const old = await startConnected();
    const listener = vi.fn();
    const off = twitchEventSub.onEvent(listener);
    try {
      helixFetch.mockClear();
      const lateClose = old.onclose;
      switchServer(old);
      switchServer(old);
      expect(FakeWebSocket.instances).toHaveLength(2);
      expect(old.closed).toBe(false);
      notify(old, "stream.online", { type: "live" }, "first");
      expect(listener).toHaveBeenCalledOnce();
      const next = socketAt(1);
      expect(next.url).toBe("wss://eventsub.wss.twitch.tv/ws?test=1%2B2&token=a%3D");
      welcome(next, "switched");
      expect(old.closed).toBe(true);
      lateClose?.({ code: 1000 });
      notify(next, "stream.online", { type: "live" }, "first");
      notify(next, "stream.online", { type: "live" }, "second");
      await vi.advanceTimersByTimeAsync(2000);
      expect(listener).toHaveBeenCalledTimes(2);
      expect(helixFetch).not.toHaveBeenCalled();
      expect(FakeWebSocket.instances).toHaveLength(2);
      expect(lastState().state).toBe("connected");
    } finally {
      off();
    }
  });

  it.each(["close", "timeout"])("holt nach ausgefallener Übergabe eine frische Sitzung (%s)", async mode => {
    const old = await startConnected();
    switchServer(old);
    old.onclose?.({ code: 1006 });
    if (mode === "close") socketAt(1).onclose?.({ code: 1006 });
    else await vi.advanceTimersByTimeAsync(10_000);
    await vi.advanceTimersByTimeAsync(1100);
    welcome(socketAt(2), "fresh");
    await flush();
    expect(lastState().state).toBe("connected");
    expect(helixFetch).toHaveBeenCalledTimes(2 * EXPECTED_SUBSCRIPTION_COUNT);
  });

  it("wiederholt nach 429 nur das betroffene Abo, mit der übernommenen Sitzungs-ID", async () => {
    helixFetch.mockRejectedValueOnce(new TwitchApiError(429, "Rate limit"));
    const old = await startConnected();
    expect(lastState().state).toBe("degraded");
    switchServer(old);
    welcome(socketAt(1), "switched");
    await vi.advanceTimersByTimeAsync(1100);
    expect(helixFetch).toHaveBeenCalledTimes(EXPECTED_SUBSCRIPTION_COUNT + 1);
    expect(subscriptionBodies().at(-1)).toMatchObject({
      type: "stream.online", transport: { session_id: "switched" },
    });
    expect(lastState().state).toBe("connected");
  });

  it("wartet bis zum Twitch-Reset und bewahrt permanente Ablehnungen", async () => {
    helixFetch.mockRejectedValueOnce(new TwitchApiError(403, "Missing scope"))
      .mockRejectedValueOnce(new TwitchApiError(429, "Rate limit", Date.now() + 5000));
    await startConnected();
    await vi.advanceTimersByTimeAsync(4999);
    expect(helixFetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(500);
    expect(helixFetch).toHaveBeenCalledTimes(EXPECTED_SUBSCRIPTION_COUNT + 1);
    expect(lastState().state).toBe("degraded");
    expect(lastState().detail).toContain("27/28 subscriptions — failed: stream.online");
  });

  it("begrenzt erneute Versuche bei dauerhaftem HTTP 429", async () => {
    helixFetch.mockImplementation(async (_, init) => {
      if (init.body.type === "stream.online") throw new TwitchApiError(429, "Rate limit");
    });
    const ws = await startConnected();
    for (let i = 0; i < 12; i++) {
      keepalive(ws);
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(subscriptionBodies().filter(b => b.type === "stream.online")).toHaveLength(5);
    expect(lastState().state).toBe("degraded");
  });

  it("behält die Wartezeit auch bei einem Verbindungsabbruch ohne aktives Abo", async () => {
    helixFetch.mockRejectedValueOnce(new TwitchApiError(429, "Rate limit", Date.now() + 30_000));
    const ws = await startConnected();
    ws.onclose?.({ code: 4003 });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(helixFetch).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(500);
    welcome(socketAt(1), "fresh");
    await flush();
    expect(lastState().state).toBe("connected");
    expect(helixFetch).toHaveBeenCalledTimes(EXPECTED_SUBSCRIPTION_COUNT + 1);
  });

  it("der alte Watchdog bricht den Wechsel kurz vor seinem Ablauf nicht ab", async () => {
    const old = await startConnected();
    await vi.advanceTimersByTimeAsync(14_000);
    switchServer(old);
    await vi.advanceTimersByTimeAsync(1500);
    expect(old.closed).toBe(false);
    welcome(socketAt(1), "new");
    expect(old.closed).toBe(true);
    expect(socketAt(1).closed).toBe(false);
  });

  it("stoppt beide Sockets und offene Wiederholungen beim Abmelden", async () => {
    helixFetch.mockRejectedValueOnce(new TwitchApiError(429, "Rate limit"));
    const old = await startConnected();
    switchServer(old);
    twitchEventSub.stop();
    helixFetch.mockClear();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(old.closed && socketAt(1).closed).toBe(true);
    expect(helixFetch).not.toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(2);
  });
});

it("restricts reconnects to the configured EventSub origin", () => {
  expect(isTwitchEventSubUrl("wss://eventsub.wss.twitch.tv/ws?test=1%2B2&token=a%3D")).toBe(true);
  for (const address of ["wss://other.twitch.tv/ws", "wss://eventsub.wss.twitch.tv:8443/ws", "wss://user@eventsub.wss.twitch.tv/ws", "https://eventsub.wss.twitch.tv/ws"]) {
    expect(isTwitchEventSubUrl(address)).toBe(false);
  }
});
