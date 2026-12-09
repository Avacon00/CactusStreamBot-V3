/** Lifecycle of the Twitch IRC, EventSub and Helix connections. */
import { isCommandEligible, isRemovedBy, type ConnectionState, type NormalizedChatMessage, type TwitchEvent } from "@cactus/contracts";
import { isIpcCallError } from "@/services/ipc";
import { screenChatMessage } from "@/services/moderation/gate";
import { useChatStore } from "@/stores/useChatStore";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { twitchApi } from "./api";
import { TwitchTokenRejected, twitchAuth } from "./auth";
import { twitchChat } from "./chat";
import { twitchEventSub } from "./eventsub";

const chatSubscribers = new Set<(msg: NormalizedChatMessage) => void>();
const eventSubscribers = new Set<(event: TwitchEvent) => void>();

const VALIDATE_INTERVAL_MS = 3_600_000;
const RETRY_INTERVAL_MS = 30_000;

let session: AbortController | null = null;
let validationTimer: ReturnType<typeof setTimeout> | undefined;
let manuallyStopped = false;
let ircConfig: { accessToken: string; login: string; channelName: string } | null = null;
let eventsChannelId: string | null = null;
/** Ein automatischer Neuversuch je gelungener Anmeldung — ein dauerhaft abgelehntes Token liefe sonst im Kreis. */
let chatLoginRetried = false;

function setPart(part: "chat" | "events" | "api", state: ConnectionState, detail?: string): void {
  useConnectionStore.getState().setTwitch(part, state, detail);
}

/* ---- Einmalige Verdrahtung (Module-Init; Stores sind reine Setter) ---- */

interface PendingChat {
  msg: NormalizedChatMessage;
  removed: boolean;
  /** Moderationsentscheidung; offen, solange `undefined`. */
  visible?: boolean;
}

/** Nachrichten in Eingangsreihenfolge, bis ihre Entscheidung feststeht. */
const pendingChat: PendingChat[] = [];
let flushQueued = false;

function deliverChat(msg: NormalizedChatMessage): void {
  useChatStore.getState().push(msg);
  for (const cb of chatSubscribers) {
    try {
      cb(msg);
    } catch (err) {
      console.warn("[twitchConnection] chat subscriber failed", err);
    }
  }
}

/**
 * Veröffentlicht alles, was am Kopf der Schlange entschieden ist, in EINEM synchronen Durchlauf. Ein eigener
 * Durchlauf je Nachricht ließe die Oberfläche je Nachricht neu zeichnen: Ein Paket mit 50 Zeilen blockierte so
 * mehrere Sekunden (Live-Test 27.11.2026).
 */
function flushChat(): void {
  flushQueued = false;
  let decided = 0;
  while (pendingChat[decided]?.visible !== undefined) decided += 1;
  for (const entry of pendingChat.splice(0, decided)) {
    if (!entry.visible || entry.removed) continue;
    try {
      deliverChat(entry.msg);
    } catch (err) {
      // Ein Fehler beim Veröffentlichen betrifft nur diese Nachricht, nie den weiteren Chat.
      console.warn("[twitchConnection] chat delivery failed", err);
    }
  }
}

twitchChat.onState((state, detail) => {
  if (state === "connected") chatLoginRetried = false;
  setPart("chat", state, detail);
});
twitchChat.onAuthFailure(() => {
  const rejected = ircConfig?.accessToken;
  if (!session || rejected === undefined || chatLoginRetried) return;
  chatLoginRetried = true;
  void recoverChatLogin(session, rejected);
});
twitchChat.onMessage((msg) => {
  // Erst entscheiden, dann veröffentlichen (Audit H1): Feed, Overlay und Abonnenten sehen nur Freigegebenes.
  // Eigene Echos und Systemhinweise sind keine Zuschauerbeiträge.
  const verdict = isCommandEligible(msg)
    ? screenChatMessage(msg).catch((err: unknown) => {
        console.warn("[twitchConnection] moderation failed, message withheld", err);
        return false;
      })
    : Promise.resolve(true);
  const entry: PendingChat = { msg, removed: false };
  pendingChat.push(entry);
  void verdict.then((visible) => {
    entry.visible = visible;
    if (flushQueued) return;
    flushQueued = true;
    // Mikrotask: Die übrigen Entscheidungen desselben Pakets sind bis dahin gefallen. Anders als ein Timer wird
    // er auch bei minimiertem Fenster nicht gedrosselt.
    queueMicrotask(flushChat);
  });
});
twitchChat.onRemoval((removal) => {
  for (const entry of pendingChat) {
    if (isRemovedBy(entry.msg, removal)) entry.removed = true;
  }
  useChatStore.getState().remove(removal);
});
twitchEventSub.onState((state, detail) => setPart("events", state, detail));
twitchEventSub.onEvent((event) => {
  for (const cb of eventSubscribers) {
    try {
      cb(event);
    } catch (err) {
      console.warn("[twitchConnection] event subscriber failed", err);
    }
  }
});

function setAll(state: ConnectionState, detail?: string): void {
  setPart("chat", state, detail);
  setPart("events", state, detail);
  setPart("api", state, detail);
}

function stopTransports(): void {
  if (ircConfig) twitchChat.stop();
  if (eventsChannelId) twitchEventSub.stop();
  ircConfig = null;
  eventsChannelId = null;
}

function endSession(): void {
  session?.abort();
  session = null;
  clearTimeout(validationTimer);
  validationTimer = undefined;
  stopTransports();
}

function scheduleValidation(controller: AbortController, delay: number): void {
  if (session !== controller) return;
  validationTimer = setTimeout(() => void validate(controller), delay);
}

async function validate(controller: AbortController): Promise<void> {
  const current = (): boolean => session === controller;
  const signal = controller.signal;
  try {
    const config = await twitchAuth.loadConfig();
    if (!current()) return;
    if (!config.enabled || !config.clientId) {
      endSession();
      setAll("not-configured", config.enabled ? "missing Twitch client ID" : "Twitch disabled");
      return;
    }

    let token = await twitchAuth.getValidAccessToken();
    if (!current()) return;
    if (!token) {
      endSession();
      setAll("not-configured", "missing Twitch access token — authenticate under Settings → Accounts");
      return;
    }

    let identity: Awaited<ReturnType<typeof twitchAuth.validateAccessToken>>;
    try {
      identity = await twitchAuth.validateAccessToken(token, config.clientId, signal);
    } catch (err) {
      if (!current() || !(err instanceof TwitchTokenRejected)) throw err;
      stopTransports();
      setAll("checking", "refreshing Twitch access token");
      token = await twitchAuth.refreshAccessToken();
      if (!current()) return;
      identity = await twitchAuth.validateAccessToken(token, config.clientId, signal);
    }
    if (!current()) return;

    const channelName = config.channelName || identity.login;
    if (!/^[a-z0-9_]+$/.test(channelName)) {
      endSession();
      setAll("error", "invalid Twitch channel login");
      return;
    }
    const credentialsChanged = ircConfig?.accessToken !== token || ircConfig.login !== identity.login;
    if (credentialsChanged || ircConfig?.channelName !== channelName) {
      ircConfig = { accessToken: token, login: identity.login, channelName };
      twitchChat.start(ircConfig);
    }

    let activeChannel: string | undefined;
    try {
      const broadcasterUserId = await twitchApi.resolveBroadcasterId(channelName, identity);
      if (!current()) return;
      if (credentialsChanged || eventsChannelId !== broadcasterUserId) {
        eventsChannelId = broadcasterUserId;
        twitchEventSub.start({ broadcasterUserId });
      }
      activeChannel = channelName;
      scheduleValidation(controller, VALIDATE_INTERVAL_MS);
    } catch (err) {
      if (!current()) return;
      if (eventsChannelId) twitchEventSub.stop();
      eventsChannelId = null;
      setPart("events", "error", err instanceof Error ? err.message : String(err));
      scheduleValidation(controller, RETRY_INTERVAL_MS);
    }
    useConnectionStore.getState().setTwitchIdentity(identity.login, activeChannel);
  } catch (err) {
    if (!current()) return;
    const detail = err instanceof Error ? err.message : String(err);
    if (err instanceof TwitchTokenRejected || (isIpcCallError(err) && err.kind === "locked")) {
      endSession();
      setAll("error", detail);
      return;
    }
    setPart("api", "error", detail);
    if (!ircConfig) setPart("chat", "error", detail);
    if (!eventsChannelId) setPart("events", "error", detail);
    scheduleValidation(controller, RETRY_INTERVAL_MS);
  }
}

/**
 * Der Chat meldet sich mit dem Token an, das beim Start galt. Ist es inzwischen ungültig, bliebe er sonst bis zur
 * stündlichen Prüfung stumm, auch wenn die App längst ein neues hat (Live-Probe 08.12.2026).
 */
async function recoverChatLogin(controller: AbortController, rejected: string): Promise<void> {
  try {
    // Liegt noch das abgelehnte Token im Tresor, erst erneuern; sonst hat das schon eine API-Anfrage getan.
    if ((await twitchAuth.getValidAccessToken()) === rejected) await twitchAuth.refreshAccessToken();
  } catch (err) {
    console.warn("[twitchConnection] token refresh after chat rejection failed", err);
  }
  if (session !== controller) return;
  // validate() meldet das Chat-Netz neu an und wiederholt bei Netzfehlern selbst.
  clearTimeout(validationTimer);
  ircConfig = null;
  await validate(controller);
}

export const twitchConnection = {
  async start(): Promise<void> {
    endSession();
    manuallyStopped = false;
    chatLoginRetried = false;
    const controller = new AbortController();
    session = controller;
    setAll("checking");
    await validate(controller);
  },

  async startIfIdle(): Promise<void> {
    if (!session && !manuallyStopped) await twitchConnection.start();
  },

  async retryAfterUnlock(): Promise<void> {
    if (!manuallyStopped && useConnectionStore.getState().twitch.api.state !== "connected") {
      await twitchConnection.start();
    }
  },

  stop(): void {
    manuallyStopped = true;
    endSession();
    setAll("disconnected", "stopped");
  },

  isRunning(): boolean {
    return session !== null;
  },

  /** Chat-Abonnement für die Hooks-Schicht (Befehle/Loyalty, §4.9). */
  subscribeChat(cb: (msg: NormalizedChatMessage) => void): () => void {
    chatSubscribers.add(cb);
    return () => chatSubscribers.delete(cb);
  },

  /** Event-Abonnement für die Hooks-Schicht (TTS/Alerts/Recap, §4.9). */
  subscribeEvents(cb: (event: TwitchEvent) => void): () => void {
    eventSubscribers.add(cb);
    return () => eventSubscribers.delete(cb);
  },
};
