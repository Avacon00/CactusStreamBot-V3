/**
 * twitchChat (§11, §4.9-Semantik): IRC-Lesezugang über wss://irc-ws.chat.twitch.tv
 * (CSP connect-src erlaubt genau diesen Host).
 *
 * Eingebaute Garantien:
 * - Session-Generation: start()/stop() erhöhen den Zähler; Callbacks alter
 *   Sockets/Timer werden verworfen (keine verspäteten Ergebnisse, §4.9).
 * - Dedupe über die Provider-Message-ID (begrenztes FIFO-Set, 2000 Einträge).
 * - Reconnect mit Backoff 1s→30s; Erfolg (JOIN-Echo) setzt den Backoff zurück.
 * - STOP bei endgültigem Auth-Fehler (NOTICE „Login authentication failed" /
 *   „Improperly formatted auth"): Zustand error, kein Reconnect-Versuch mehr.
 * - PING/PONG-Keepalive (Twitch trennt sonst nach ~5 Minuten).
 *
 * Grenzen (ehrlich): Chat ist LESEN + eine send()-Methode; alle Sender teilen
 * sich dort ein Sendebudget (send-budget.ts), nichts wird gepuffert. Rollen/Bits
 * kommen aus Tags (normalize.ts, §11).
 */

import type { ChatRemoval, ConnectionState, NormalizedChatMessage } from "@cactus/contracts";
import { runtimeStrings } from "@/hooks/runtime-strings";
import { normalizeIrcMessage, normalizeIrcRemoval, parseIrcLine } from "./normalize";
import { createSendBudget, SEND_WINDOW_MS } from "./send-budget";
import type { TwitchStateListener } from "./types";

/**
 * Twitch-IRC über WebSocket. NICHT irc.chat.twitch.tv — der Host ist für
 * klassisches IRC (6697/TLS) und beantwortet einen WebSocket-Handshake mit 404;
 * der Chat hing dadurch dauerhaft in „Verbinde erneut" (Befund Generalprobe
 * 16.11.2026: irc.chat.twitch.tv → 404, irc-ws.chat.twitch.tv → 101).
 */
const IRC_URL = "wss://irc-ws.chat.twitch.tv:443";
const BACKOFF_START_MS = 1000;
const BACKOFF_MAX_MS = 30000;
const DEDUPE_LIMIT = 2000;

const AUTH_FAILURE_MARKERS = [
  "login authentication failed",
  "improperly formatted auth",
  "error logging in",
];

export interface TwitchChatConfig {
  accessToken: string;
  login: string;
  /** Kanal-Login (klein), ohne führendes '#'. */
  channelName: string;
}

export interface SendOptions {
  /** In der App von Hand geschrieben: zählt zum Limit, wird aber nie zurückgehalten. */
  manual?: boolean;
  /** Absagen und Hinweise: dieselbe Art höchstens einmal je Abstand (send-budget.ts). */
  repeatKey?: string;
}

/** Twitch zählt je Konto: Neuverbinden leert das Budget nicht, ein Kontowechsel schon. */
const sendBudget = createSendBudget();
let budgetLogin = "";
let limitNoticeAtMs = Number.NEGATIVE_INFINITY;

const messageListeners = new Set<(msg: NormalizedChatMessage) => void>();
const removalListeners = new Set<(removal: ChatRemoval) => void>();
const stateListeners = new Set<TwitchStateListener>();
const authFailureListeners = new Set<() => void>();

const seenIds = new Set<string>();
const seenOrder: string[] = [];

let generation = 0;
let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let currentCfg: TwitchChatConfig | null = null;
let stoppedByUser = false;
let authFailed = false;
let backoffMs = BACKOFF_START_MS;
/**
 * Eigene Chat-Identität aus GLOBALUSERSTATE/USERSTATE (Anzeigename, Farbe,
 * Badges) — für die lokale Einblendung gesendeter Nachrichten.
 */
let selfTags = new Map<string, string>();

function emitState(state: ConnectionState, detail?: string): void {
  for (const listener of stateListeners) {
    try {
      listener(state, detail);
    } catch (err) {
      console.warn("[twitchChat] state listener failed", err);
    }
  }
}

/** true = neu (nicht gesehen); begrenzt das Set FIFO auf DEDUPE_LIMIT. */
function rememberId(id: string): boolean {
  if (seenIds.has(id)) return false;
  seenIds.add(id);
  seenOrder.push(id);
  while (seenOrder.length > DEDUPE_LIMIT) {
    const oldest = seenOrder.shift();
    if (oldest !== undefined) seenIds.delete(oldest);
  }
  return true;
}

function emitMessage(msg: NormalizedChatMessage): void {
  for (const listener of messageListeners) {
    try {
      listener(msg);
    } catch (err) {
      console.warn("[twitchChat] message listener failed", err);
    }
  }
}

function emitRemoval(removal: ChatRemoval): void {
  for (const listener of removalListeners) {
    try {
      listener(removal);
    } catch (err) {
      console.warn("[twitchChat] removal listener failed", err);
    }
  }
}

function clearReconnectTimer(): void {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect(gen: number): void {
  if (gen !== generation || stoppedByUser || authFailed) return;
  emitState("reconnecting", `retry in ${Math.round(backoffMs / 1000)}s`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (gen !== generation || stoppedByUser || authFailed) return;
    connect(gen);
  }, backoffMs);
  backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
}

function closeSocketQuietly(): void {
  const old = socket;
  socket = null;
  if (old) {
    // Listener abklemmen: ein Close durch uns ist kein Verbindungsabbruch.
    old.onopen = null;
    old.onmessage = null;
    old.onerror = null;
    old.onclose = null;
    try {
      old.close();
    } catch {
      /* Socket bereits tot — irrelevant */
    }
  }
}

function sendRaw(ws: WebSocket, line: string): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(line);
  }
}

function processLine(line: string, gen: number): void {
  if (line.trim() === "") return;

  // Keepalive: Twitch-PING beantwortet der Client, sonst Trennung.
  if (line.startsWith("PING")) {
    if (socket) sendRaw(socket, "PONG :twitch.tv");
    return;
  }

  const parsed = parseIrcLine(line);
  if (parsed === null) return;

  if (parsed.command === "RECONNECT" && gen === generation && !stoppedByUser && !authFailed) {
    // Gleicher Kanal: Sendebudget und Deduplizierung bleiben erhalten.
    generation += 1;
    clearReconnectTimer();
    closeSocketQuietly();
    connect(generation);
    return;
  }

  if (parsed.command === "NOTICE" || parsed.command === "ERROR") {
    const text = ((parsed.trailing ?? "") + " " + parsed.params.join(" ")).toLowerCase();
    if (AUTH_FAILURE_MARKERS.some((marker) => text.includes(marker))) {
      // Endgültiger Auth-Fehler: STOP statt Endlos-Reconnect (§4.9).
      authFailed = true;
      emitState("error", "Twitch chat login failed — token ungültig (Settings → Accounts)");
      closeSocketQuietly();
      for (const listener of authFailureListeners) listener();
      return;
    }
    // Andere NOTICEs (z. B. Msgs-Flood-Hinweise) sind Systeminfo.
    const noticeMsg = normalizeIrcMessage(
      { ...parsed, command: "USERNOTICE" },
      currentCfg?.channelName ?? "",
    );
    if (noticeMsg && gen === generation && rememberId(noticeMsg.messageId)) {
      emitMessage({ ...noticeMsg, isSystem: true });
    }
    return;
  }

  if (gen !== generation) return; // verspätetes Ergebnis einer alten Sitzung

  if (parsed.command === "GLOBALUSERSTATE" || parsed.command === "USERSTATE") {
    for (const [key, value] of parsed.tags) selfTags.set(key, value);
    return;
  }

  // JOIN-Echo = Kanal betreten → echt verbunden. Geprüft wird der KANAL aus den
  // IRC-Params, nicht der Nick (Befund 11.11.): Der Nick im Echo ist der Login
  // des Tokens. Gehört das Token einem anderen Konto als dem eingestellten
  // Kanal — die Accounts-UI lässt genau das zu —, wurde "connected" nie
  // erreicht: Der Indikator hing auf "checking" und use-commands.ts blockierte
  // damit dauerhaft ALLE Befehls-Timer (chat.state !== "connected" → return).
  if (parsed.command === "JOIN") {
    const cfg = currentCfg;
    const joined = parsed.params[0]?.toLowerCase();
    if (cfg !== null && joined === `#${cfg.channelName.toLowerCase()}`) {
      backoffMs = BACKOFF_START_MS;
      emitState("connected", `#${cfg.channelName}`);
      return;
    }
  }

  const removal = normalizeIrcRemoval(parsed, currentCfg?.channelName ?? "");
  if (removal !== null) {
    emitRemoval(removal);
    return;
  }

  const msg = normalizeIrcMessage(parsed, currentCfg?.channelName ?? "");
  if (msg === null) return;
  if (!rememberId(msg.messageId)) return; // Dedupe über Provider-ID (§4.9)
  emitMessage(msg);
}

function connect(gen: number): void {
  selfTags = new Map(); // neue Sitzung/neues Konto: Identität neu von Twitch
  const cfg = currentCfg;
  if (cfg === null || gen !== generation) return;
  emitState("checking");

  let ws: WebSocket;
  try {
    ws = new WebSocket(IRC_URL);
  } catch (err) {
    emitState("error", err instanceof Error ? err.message : String(err));
    scheduleReconnect(gen);
    return;
  }
  socket = ws;

  ws.onopen = () => {
    if (gen !== generation) return;
    sendRaw(ws, "CAP REQ :twitch.tv/tags twitch.tv/commands");
    sendRaw(ws, `PASS oauth:${cfg.accessToken}`);
    sendRaw(ws, `NICK ${cfg.login}`);
    sendRaw(ws, `JOIN #${cfg.channelName.toLowerCase()}`);
  };
  ws.onmessage = (event: MessageEvent) => {
    if (gen !== generation) return;
    const raw = typeof event.data === "string" ? event.data : "";
    for (const line of raw.split("\r\n")) {
      if (gen !== generation || socket !== ws) break;
      processLine(line, gen);
    }
  };
  ws.onerror = () => {
    // Fehlerdetails liefert onclose; hier nichts erfinden (§07).
  };
  ws.onclose = (event: CloseEvent) => {
    if (gen !== generation || stoppedByUser || authFailed) return;
    socket = null;
    emitState("disconnected", `socket closed (${event.code})`);
    scheduleReconnect(gen);
  };
}

/** Broadcaster und Moderatoren haben bei Twitch das höhere Sendelimit (USERSTATE des eigenen Kontos). */
function hasRaisedLimit(cfg: TwitchChatConfig): boolean {
  if (cfg.login.toLowerCase() === cfg.channelName.toLowerCase()) return true;
  return selfTags.get("mod") === "1" || /(^|,)(broadcaster|moderator)\//.test(selfTags.get("badges") ?? "");
}

/** Einmal je Fenster sichtbar machen, dass der Bot gerade schweigt (§06). */
function noticeSendLimit(cfg: TwitchChatConfig, nowMs: number): void {
  if (nowMs - limitNoticeAtMs < SEND_WINDOW_MS) return;
  limitNoticeAtMs = nowMs;
  const notice = normalizeIrcMessage(
    { tags: new Map(), nick: "tmi.twitch.tv", command: "USERNOTICE", params: [`#${cfg.channelName}`], trailing: runtimeStrings().chatLimitNotice() },
    cfg.channelName,
  );
  if (notice !== null) emitMessage({ ...notice, isSystem: true });
}

export const twitchChat = {
  /**
   * Startet den Chat-Transport. Wirft nicht bei Verbindungsproblemen —
   * Zustände laufen über onState (checking/connected/reconnecting/error).
   */
  start(cfg: TwitchChatConfig): void {
    generation += 1;
    stoppedByUser = false;
    authFailed = false;
    backoffMs = BACKOFF_START_MS;
    clearReconnectTimer();
    closeSocketQuietly();
    seenIds.clear();
    seenOrder.length = 0;
    currentCfg = cfg;
    if (cfg.login.toLowerCase() !== budgetLogin) {
      budgetLogin = cfg.login.toLowerCase();
      sendBudget.reset();
      limitNoticeAtMs = Number.NEGATIVE_INFINITY;
    }
    connect(generation);
  },

  /** Beendet den Transport endgültig (Generation-Guard killt Timer/Socket). */
  stop(): void {
    generation += 1;
    stoppedByUser = true;
    clearReconnectTimer();
    closeSocketQuietly();
    currentCfg = null;
  },

  /**
   * Sendet eine Chat-Nachricht (chat:edit-Scope). Automatische Antworten wirft
   * die Methode zurück, wenn das gemeinsame Sendebudget erschöpft ist oder
   * dieselbe Art von Hinweis gerade schon rausging; nichts wird gepuffert
   * (ehrlich, §07).
   */
  send(text: string, options: SendOptions = {}): void {
    const cfg = currentCfg;
    if (socket === null || cfg === null) {
      throw new Error("Twitch chat is not connected");
    }
    // Auch ein Socket in CONNECTING/CLOSING verwirft die Zeile still (sendRaw).
    // Die Aufrufer committen aber Cooldown + count, sobald send() nicht wirft
    // (use-commands.ts: „KEIN Commit bei Versandfehler") — die Antwort
    // verschwand also direkt nach einem Reconnect spurlos, während der Nutzer
    // für die volle Cooldown-Zeit gesperrt war (Befund 11.11.). Ehrlich werfen
    // statt still verwerfen (§06).
    if (socket.readyState !== WebSocket.OPEN) {
      throw new Error(`Twitch chat is not open (readyState ${socket.readyState})`);
    }
    const nowMs = Date.now();
    const manual = options.manual === true;
    const refusal = manual ? null : sendBudget.refusal(nowMs, hasRaisedLimit(cfg), options.repeatKey);
    if (refusal === "limit") {
      noticeSendLimit(cfg, nowMs);
      throw new Error("Twitch chat send limit reached — automatic reply held back");
    }
    if (refusal === "repeat") throw new Error("same notice sent moments ago — not repeated");
    const line = text.replace(/[\r\n]/g, " ");
    sendRaw(socket, `PRIVMSG #${cfg.channelName} :${line}`);
    sendBudget.record(nowMs, manual ? undefined : options.repeatKey);
    // Twitch echot dem sendenden Socket nichts — lokal einblenden (16.11.2026).
    const tags = new Map(selfTags);
    tags.delete("id"); // USERSTATE-id ist keine Nachrichten-ID ⇒ lokale Ersatz-ID
    tags.set("tmi-sent-ts", String(Date.now()));
    const echo = normalizeIrcMessage(
      // `/me` führt Twitch selbst aus; andere sehen nur den Text, die App zeigt ihn genauso.
      { tags, nick: cfg.login.toLowerCase(), command: "PRIVMSG", params: [`#${cfg.channelName}`], trailing: line.replace(/^\/me /i, "") },
      cfg.channelName,
    );
    if (echo !== null) emitMessage({ ...echo, isOwnEcho: true, ...(manual ? { isOwnInput: true } : {}) });
  },

  /** Abonnement normalisierter Nachrichten; gibt Unsubscribe zurück. */
  onMessage(cb: (msg: NormalizedChatMessage) => void): () => void {
    messageListeners.add(cb);
    return () => messageListeners.delete(cb);
  },

  /** Löschungen durch Twitch (CLEARMSG/CLEARCHAT); gibt Unsubscribe zurück. */
  onRemoval(cb: (removal: ChatRemoval) => void): () => void {
    removalListeners.add(cb);
    return () => removalListeners.delete(cb);
  },

  /** Twitch hat die Anmeldung abgelehnt; der Chat versucht es von sich aus nicht erneut. */
  onAuthFailure(cb: () => void): () => void {
    authFailureListeners.add(cb);
    return () => authFailureListeners.delete(cb);
  },

  /** Zustandsabonnement (ConnectionState + Detail); gibt Unsubscribe zurück. */
  onState(cb: TwitchStateListener): () => void {
    stateListeners.add(cb);
    return () => stateListeners.delete(cb);
  },
};
