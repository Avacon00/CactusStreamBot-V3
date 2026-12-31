/**
 * twitchEventSub (§11, §4.9-Semantik): EventSub-WebSocket
 * (wss://eventsub.wss.twitch.tv — von der CSP connect-src erlaubt).
 *
 * Ablauf (Twitch-Protokoll): WS öffnen → session_welcome (session_id,
 * keepalive_timeout) → Abos per REST (helix/eventsub/subscriptions,
 * transport method "websocket") anlegen → notifications empfangen.
 * - Keepalive-Watchdog: bleibt eine Nachricht länger aus als Timeout+5s,
 *   gilt die Verbindung als tot → Reconnect mit Backoff.
 * - session_reconnect: Twitch nennt eine neue URL; der Client wechselt.
 * - revocation: BEGRENZTER Wiederanlauf (neue Session + alle Abos neu) mit
 *   Backoff und harter Obergrenze; danach ehrlicher error mit den widerrufenen
 *   Typen (nie stillschweigend tot, nie simulierter Erfolg, Befund 11.11.).
 * - Dedupe über metadata.message_id (§4.9; begrenzte FIFO-Liste — NUR
 *   innerhalb dieser Sitzung, ein App-Neustart verwirft das Seen-Set).
 * - Session-Generation wie in chat.ts: alte Sitzungen melden nichts mehr.
 * - Native Umfragen/Vorhersagen: begin/progress/lock/end laufen hier zu einem
 *   Snapshot zusammen (nativePollSnapshot/nativePredictionSnapshot), den der
 *   poll-prediction-Publisher mit den lokalen SQLite-Läufen mischt (§15/§16).
 * - channel.follow v2 braucht zusätzlich moderator_user_id; die ID kommt aus
 *   validateConnection (Token-Inhaber), nicht aus der Broadcaster-Konfiguration.
 *
 * Teilfehler bei der Abo-Anlage (z. B. fehlender Scope für EINEN Typ) führen
 * zu "degraded" mit Detail — nicht zu einem erfundenen Vollzustand (§07).
 * Alle Abo-Fehlschläge = "error".
 */

import type {
  ConnectionState,
  NativePollChoice,
  NativePredictionOutcome,
  TwitchEvent,
} from "@cactus/contracts";
import { twitchApi } from "./api";
import { TwitchApiError } from "./api-error";
import { grantedScopes } from "./scopes";
import type { TwitchStateListener } from "./types";

const EVENTSUB_URL = "wss://eventsub.wss.twitch.tv/ws";
const MAX_SUBSCRIPTION_RETRIES = 4;

/** Only the TLS endpoint also allowed by the desktop CSP. */
export function isTwitchEventSubUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.origin === "wss://eventsub.wss.twitch.tv" &&
      !url.username && !url.password && !value.includes("#");
  } catch {
    return false;
  }
}
const BACKOFF_START_MS = 1000;
const BACKOFF_MAX_MS = 30000;
const DEDUPE_LIMIT = 2000;
const WATCHDOG_MARGIN_MS = 5000;

/**
 * Wiederanlauf nach revocation (Befund 11.11.) — harte Obergrenze + Backoff:
 * ohne sie liefe entweder ein Endlos-Loop gegen einen dauerhaft entzogenen
 * Token, oder (wie vorher) gar nichts und die Events blieben bis zum
 * App-Neustart still tot.
 */
const REVOCATION_MAX_REBUILDS = 3;
const REVOCATION_BACKOFF_START_MS = 2000;
const REVOCATION_BACKOFF_MAX_MS = 30000;
/**
 * So lange muss eine wiederhergestellte Sitzung ohne weiteren Widerruf leben,
 * bevor das Wiederanlauf-Budget zurückgesetzt wird. Ein Reset direkt nach dem
 * Erfolg wäre wieder eine (langsame) Endlosschleife: Widerruf → Neubau →
 * Erfolg → Reset → Widerruf …
 */
const REVOCATION_STABLE_MS = 60_000;

/** Rechte je Abo-Gruppe: Twitch lässt für diese Abos das Lese- ODER das Verwaltungsrecht gelten. */
const POLL_SCOPES = ["channel:read:polls", "channel:manage:polls"] as const;
const PREDICTION_SCOPES = ["channel:read:predictions", "channel:manage:predictions"] as const;
const SHOUTOUT_SCOPES = ["moderator:read:shoutouts", "moderator:manage:shoutouts"] as const;
const SHIELD_SCOPES = ["moderator:read:shield_mode", "moderator:manage:shield_mode"] as const;
const UNBAN_REQUEST_SCOPES = ["moderator:read:unban_requests", "moderator:manage:unban_requests"] as const;

/**
 * Abonierte Typen + Versionen (Best-Effort-Stand; 400er der API melden sich als degraded-Detail ehrlich).
 * `conditionKey`: Feld für die eigene Kanal-ID in der Condition, Standard
 * `broadcaster_user_id`. channel.raid kennt dieses Feld NICHT, sondern nur
 * to_/from_broadcaster_user_id — deshalb zwei Abos, eines je Richtung
 * (Befund Generalprobe 16.11.2026: Twitch lehnte das Raid-Abo mit 400 ab).
 * `anyOf`: das Abo braucht EINES dieser Rechte (Lese- oder Verwaltungsrecht, laut Twitch-Doku je Abo-Typ).
 * Trägt das gespeicherte Token keines davon, wird das Abo gar nicht erst versucht: ein bewusst nicht
 * freigeschaltetes Recht ist kein Fehler und darf die Verbindung nicht auf „degraded“ setzen (Audit 07).
 */
const SUBSCRIPTIONS: ReadonlyArray<{ type: string; version: string; conditionKey?: string; anyOf?: readonly string[] }> = [
  { type: "stream.online", version: "1" },
  { type: "stream.offline", version: "1" },
  { type: "channel.follow", version: "2", anyOf: ["moderator:read:followers"] },
  { type: "channel.subscribe", version: "1", anyOf: ["channel:read:subscriptions"] },
  { type: "channel.subscription.message", version: "1", anyOf: ["channel:read:subscriptions"] },
  { type: "channel.subscription.gift", version: "1", anyOf: ["channel:read:subscriptions"] },
  { type: "channel.cheer", version: "1", anyOf: ["bits:read"] },
  {
    type: "channel.channel_points_custom_reward_redemption.add",
    version: "1",
    anyOf: ["channel:read:redemptions", "channel:manage:redemptions"],
  },
  { type: "channel.raid", version: "1", conditionKey: "to_broadcaster_user_id" },
  { type: "channel.raid", version: "1", conditionKey: "from_broadcaster_user_id" },
  { type: "channel.poll.begin", version: "1", anyOf: POLL_SCOPES },
  { type: "channel.poll.progress", version: "1", anyOf: POLL_SCOPES },
  { type: "channel.poll.end", version: "1", anyOf: POLL_SCOPES },
  { type: "channel.prediction.begin", version: "1", anyOf: PREDICTION_SCOPES },
  { type: "channel.prediction.progress", version: "1", anyOf: PREDICTION_SCOPES },
  { type: "channel.prediction.lock", version: "1", anyOf: PREDICTION_SCOPES },
  { type: "channel.prediction.end", version: "1", anyOf: PREDICTION_SCOPES },
  { type: "channel.ad_break.begin", version: "1", anyOf: ["channel:read:ads"] },
  { type: "channel.shoutout.create", version: "1", anyOf: SHOUTOUT_SCOPES },
  // Hype Train v1 ist von Twitch abgelöst (Changelog 2025-06-13), Twitch
  // lehnt v1 inzwischen mit 400 „invalid subscription type and version" ab
  // (Generalprobe 16.11.2026). v2: gleiche Felder level/total/goal.
  { type: "channel.hype_train.begin", version: "2", anyOf: ["channel:read:hype_train"] },
  { type: "channel.hype_train.progress", version: "2", anyOf: ["channel:read:hype_train"] },
  { type: "channel.hype_train.end", version: "2", anyOf: ["channel:read:hype_train"] },
  { type: "channel.shield_mode.begin", version: "1", anyOf: SHIELD_SCOPES },
  { type: "channel.shield_mode.end", version: "1", anyOf: SHIELD_SCOPES },
  { type: "automod.message.hold", version: "2", anyOf: ["moderator:manage:automod"] },
  { type: "automod.message.update", version: "2", anyOf: ["moderator:manage:automod"] },
  { type: "channel.unban_request.create", version: "1", anyOf: UNBAN_REQUEST_SCOPES },
  { type: "channel.unban_request.resolve", version: "1", anyOf: UNBAN_REQUEST_SCOPES },
];

/**
 * Subscription-Typen, deren EventSub-Condition neben `broadcaster_user_id`
 * zwingend `moderator_user_id` des autorisierten Token-Inhabers verlangt.
 */
const MODERATOR_CONDITION_TYPES = new Set<string>([
  "channel.follow",
  "channel.shoutout.create",
  "channel.shield_mode.begin",
  "channel.shield_mode.end",
  "automod.message.hold",
  "automod.message.update",
  "channel.unban_request.create",
  "channel.unban_request.resolve",
]);

export interface TwitchEventSubConfig {
  /** Broadcaster-User-ID für die Abo-Conditions (helixFetch holt Token/ClientId selbst). */
  broadcasterUserId: string;
}

const eventListeners = new Set<(event: TwitchEvent) => void>();
const stateListeners = new Set<TwitchStateListener>();

const seenIds = new Set<string>();
const seenOrder: string[] = [];

let generation = 0;
let socket: WebSocket | null = null;
let replacement: WebSocket | null = null;
let welcomeTimer: ReturnType<typeof setTimeout> | null = null;
// Die logische Sitzung bleibt beim Serverwechsel erhalten, auch wenn sich ihre ID ändert.
let session: { id: string } | null = null;
let subscriptionRetry: ReturnType<typeof setTimeout> | null = null;
// Twitch kann einen neuen Socket ohne aktives Abo noch vor dem Reset schließen.
let rateLimitedUntil = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
let currentCfg: TwitchEventSubConfig | null = null;
let stoppedByUser = false;
let backoffMs = BACKOFF_START_MS;
/** Letzter serverseitig genannter keepalive_timeout (Watchdog-Basis). */
let keepaliveTimeoutSec = 10;

/* Revocation-Wiederanlauf (Befund 11.11.) — Zähler/Timer pro Generation. */
let revocationTimer: ReturnType<typeof setTimeout> | null = null;
let revocationStableTimer: ReturnType<typeof setTimeout> | null = null;
let revocationRebuilds = 0;
let revocationBackoffMs = REVOCATION_BACKOFF_START_MS;
/** Widerrufene Subscription-Typen der laufenden Sitzung (error-Detail). */
const revokedTypes = new Set<string>();

/* ── Native Umfragen/Vorhersagen (Lauf-Spiegel der EventSub-Ereignisse) ──
 *
 * Warum hier: EventSub ist die einzige Quelle für native Twitch-Läufe — der
 * Transport sieht jede Notification und kann den Stand ohne Zusatz-Request
 * führen. Die Overlay-Seite (pub/community.ts) liest ihn über die
 * Snapshot-Funktionen und mischt ihn mit den lokalen SQLite-Läufen.
 *
 * Regeln:
 * - begin/progress/lock/end tragen den vollständigen Zustand in jeder
 *   Notification → der letzte Payload gewinnt, nichts wird addiert.
 * - Ein Payload mit anderer ID übernimmt den Platz (z. B. wenn der Beginn
 *   eines Laufs während eines Reconnects verloren ging und erst progress
 *   ihn wieder meldet).
 * - Ein beendeter Lauf bleibt NATIVE_RESULT_VISIBLE_MS sichtbar (Ergebnis
 *   ablesbar, wie der Renderer es verspricht) und verschwindet dann von
 *   selbst — geprüft wird beim Lesen, kein Timer nötig.
 * - start()/stop() löschen; ein Reconnect innerhalb derselben Generation
 *   löscht NICHT, sonst wäre ein laufender Poll nach jedem Keepalive-Fehler
 *   spurlos weg.
 */
const NATIVE_RESULT_VISIBLE_MS = 30_000;

interface NativeEngagementOption {
  label: string;
  votes: number;
}

/** Ein nativer Lauf im Overlay-Format (Poll und Prediction teilen die Form). */
export interface NativeEngagementSnapshot {
  id: string;
  title: string;
  /** Poll: running | completed | archived | terminated; Prediction: open | locked | resolved | canceled. */
  status: string;
  options: NativeEngagementOption[];
  /**
   * Geplantes Ende: Poll `ends_at`, Prediction `locks_at`. Nur gesetzt, wenn
   * die Payload es geliefert hat.
   */
  endsAtMs?: number;
  /** Zeitstempel der letzten Payload. */
  updatedAtMs: number;
}

interface NativeRun extends NativeEngagementSnapshot {
  /** gesetzt = beendet; null = läuft. */
  endedAtMs: number | null;
}

let nativePoll: NativeRun | null = null;
let nativePrediction: NativeRun | null = null;

function snapshotOf(run: NativeRun | null, nowMs: number): NativeEngagementSnapshot | null {
  if (run === null) return null;
  if (run.endedAtMs !== null && nowMs - run.endedAtMs > NATIVE_RESULT_VISIBLE_MS) return null;
  // Bewusst Feld für Feld: endedAtMs ist intern (Sichtbarkeitsfenster) und
  // gehört nicht in den Overlay-Payload.
  return {
    id: run.id,
    title: run.title,
    status: run.status,
    options: run.options,
    ...(run.endsAtMs !== undefined ? { endsAtMs: run.endsAtMs } : {}),
    updatedAtMs: run.updatedAtMs,
  };
}

/** Aktueller nativer Umfrage-Lauf; null wenn keiner läuft (oder Ergebnis veraltet). */
export function nativePollSnapshot(nowMs: number = Date.now()): NativeEngagementSnapshot | null {
  return snapshotOf(nativePoll, nowMs);
}

/** Aktueller nativer Prediction-Lauf; null wenn keiner läuft (oder Ergebnis veraltet). */
export function nativePredictionSnapshot(
  nowMs: number = Date.now(),
): NativeEngagementSnapshot | null {
  return snapshotOf(nativePrediction, nowMs);
}

function clearNativeRuns(): void {
  nativePoll = null;
  nativePrediction = null;
}

/**
 * Lauf-Spiegel aus einer gemappten Notification aktualisieren. Nur die Poll-/Prediction-Typen
 * berühren ihn; alle anderen Events bleiben wirkungslos.
 */
function trackNativeRun(event: TwitchEvent): void {
  switch (event.subscriptionType) {
    case "channel.poll.begin":
    case "channel.poll.progress":
      nativePoll = {
        id: event.pollId,
        title: event.title,
        status: "running",
        options: event.choices.map((choice) => ({ label: choice.title, votes: choice.votes })),
        ...(event.endsAtMs !== undefined ? { endsAtMs: event.endsAtMs } : {}),
        updatedAtMs: event.atMs,
        endedAtMs: null,
      };
      return;
    case "channel.poll.end":
      nativePoll = {
        id: event.pollId,
        title: event.title,
        status: event.status,
        options: event.choices.map((choice) => ({ label: choice.title, votes: choice.votes })),
        updatedAtMs: event.atMs,
        endedAtMs: event.endedAtMs ?? event.atMs,
      };
      return;
    case "channel.prediction.begin":
    case "channel.prediction.progress":
      nativePrediction = {
        id: event.predictionId,
        title: event.title,
        status: "open",
        options: event.outcomes.map((outcome) => ({
          label: outcome.title,
          votes: outcome.channelPoints,
        })),
        ...(event.locksAtMs !== undefined ? { endsAtMs: event.locksAtMs } : {}),
        updatedAtMs: event.atMs,
        endedAtMs: null,
      };
      return;
    case "channel.prediction.lock":
      nativePrediction = {
        id: event.predictionId,
        title: event.title,
        status: "locked",
        options: event.outcomes.map((outcome) => ({
          label: outcome.title,
          votes: outcome.channelPoints,
        })),
        updatedAtMs: event.atMs,
        endedAtMs: null,
      };
      return;
    case "channel.prediction.end":
      nativePrediction = {
        id: event.predictionId,
        title: event.title,
        status: event.status,
        options: event.outcomes.map((outcome) => ({
          label: outcome.title,
          votes: outcome.channelPoints,
        })),
        updatedAtMs: event.atMs,
        endedAtMs: event.endedAtMs ?? event.atMs,
      };
      return;
    default:
      return;
  }
}

function emitState(state: ConnectionState, detail?: string): void {
  for (const listener of stateListeners) {
    try {
      listener(state, detail);
    } catch (err) {
      console.warn("[twitchEventSub] state listener failed", err);
    }
  }
}

function emitEvent(event: TwitchEvent): void {
  for (const listener of eventListeners) {
    try {
      listener(event);
    } catch (err) {
      console.warn("[twitchEventSub] event listener failed", err);
    }
  }
}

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

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" && value !== "" ? value : fallback;
}

/** Anzeigename, wie ihn der Chat zeigt („RaidRita“); der Login (`raidrita`) nur, wenn Twitch keinen liefert. */
function viewerName(event: Record<string, unknown>, fallback = ""): string {
  return str(event.user_name, str(event.user_login, fallback));
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** ISO-Zeitstamp → Epoch-ms; ungesetzt, wenn die Payload ihn nicht liefert. */
function timeMs(value: unknown): number | undefined {
  const parsed = Date.parse(str(value));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** Zahl nur übernehmen, wenn Twitch sie wirklich liefert (null bei Opt-Out). */
/** `expires_at` (ISO-8601) → Millisekunden; ungültig/fehlend → kein Feld. */
function hypeExpiry(value: unknown): { expiresAtMs?: number } {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? { expiresAtMs: ms } : {};
}

function optNum(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function optStr(value: unknown): string | undefined {
  const text = str(value);
  return text === "" ? undefined : text;
}

/** event.choices[] → Overlay-taugliche Auswahlpaare (unbrauchbare Einträge fallen weg). */
function pollChoices(value: unknown): NativePollChoice[] {
  if (!Array.isArray(value)) return [];
  const out: NativePollChoice[] = [];
  for (const raw of value) {
    if (typeof raw !== "object" || raw === null) continue;
    const choice = raw as Record<string, unknown>;
    const title = str(choice.title);
    const id = str(choice.id);
    if (id === "" && title === "") continue;
    out.push({ id, title, votes: num(choice.votes) });
  }
  return out;
}

/** event.outcomes[] — "votes" im Overlay sind die gesetzten Kanalpunkte. */
function predictionOutcomes(value: unknown): NativePredictionOutcome[] {
  if (!Array.isArray(value)) return [];
  const out: NativePredictionOutcome[] = [];
  for (const raw of value) {
    if (typeof raw !== "object" || raw === null) continue;
    const outcome = raw as Record<string, unknown>;
    const id = str(outcome.id);
    const title = str(outcome.title);
    if (id === "" && title === "") continue;
    out.push({
      id,
      title,
      users: num(outcome.users),
      channelPoints: num(outcome.channel_points),
    });
  }
  return out;
}

/** Gemeinsame Felder der drei channel.poll.-Payloads (Doku: identischer Poll-Körper). */
function pollCore(
  eventId: string,
  atMs: number,
  event: Record<string, unknown>,
): {
  eventId: string;
  atMs: number;
  broadcasterUserId: string;
  pollId: string;
  title: string;
  choices: NativePollChoice[];
  startedAtMs?: number;
  endsAtMs?: number;
  endedAtMs?: number;
} | null {
  const pollId = str(event.id);
  // Ohne ID lässt sich kein Lauf über begin/progress/end zusammenführen.
  if (pollId === "") return null;
  const startedAtMs = timeMs(event.started_at);
  const endsAtMs = timeMs(event.ends_at);
  const endedAtMs = timeMs(event.ended_at);
  return {
    eventId,
    atMs,
    broadcasterUserId: str(event.broadcaster_user_id),
    pollId,
    title: str(event.title),
    choices: pollChoices(event.choices),
    ...(startedAtMs !== undefined ? { startedAtMs } : {}),
    ...(endsAtMs !== undefined ? { endsAtMs } : {}),
    ...(endedAtMs !== undefined ? { endedAtMs } : {}),
  };
}

/** Gemeinsame Felder der vier channel.prediction.-Payloads. */
function predictionCore(
  eventId: string,
  atMs: number,
  event: Record<string, unknown>,
): {
  eventId: string;
  atMs: number;
  broadcasterUserId: string;
  predictionId: string;
  title: string;
  outcomes: NativePredictionOutcome[];
  startedAtMs?: number;
  locksAtMs?: number;
  lockedAtMs?: number;
  endedAtMs?: number;
} | null {
  const predictionId = str(event.id);
  if (predictionId === "") return null;
  const startedAtMs = timeMs(event.started_at);
  const locksAtMs = timeMs(event.locks_at);
  const lockedAtMs = timeMs(event.locked_at);
  const endedAtMs = timeMs(event.ended_at);
  return {
    eventId,
    atMs,
    broadcasterUserId: str(event.broadcaster_user_id),
    predictionId,
    title: str(event.title),
    outcomes: predictionOutcomes(event.outcomes),
    ...(startedAtMs !== undefined ? { startedAtMs } : {}),
    ...(locksAtMs !== undefined ? { locksAtMs } : {}),
    ...(lockedAtMs !== undefined ? { lockedAtMs } : {}),
    ...(endedAtMs !== undefined ? { endedAtMs } : {}),
  };
}

/** snake_case-Payload → TwitchEvent-Contract; null = unbekannt/unbrauchbar. */
export function mapEventSubNotification(
  eventId: string,
  atMs: number,
  subscriptionType: string,
  event: Record<string, unknown>,
): TwitchEvent | null {
  switch (subscriptionType) {
    case "stream.online": {
      // Contract kennt nur type:"live" — playlist/watch_party werden übersprungen.
      const kind = str(event.type, "live");
      if (kind !== "live") return null;
      const startedAtMs = Date.parse(str(event.started_at));
      return {
        eventId,
        subscriptionType,
        atMs,
        broadcasterUserId: str(event.broadcaster_user_id),
        type: "live",
        ...(Number.isFinite(startedAtMs) ? { startedAtMs } : {}),
      };
    }
    case "stream.offline":
      return {
        eventId,
        subscriptionType,
        atMs,
        broadcasterUserId: str(event.broadcaster_user_id),
      };
    case "channel.follow":
      return {
        eventId,
        subscriptionType,
        atMs,
        userId: str(event.user_id),
        userName: viewerName(event),
      };
    case "channel.subscribe":
      return {
        eventId,
        subscriptionType,
        atMs,
        userId: str(event.user_id),
        userName: viewerName(event),
        tier: str(event.tier, "1000"),
        isGift: event.is_gift === true,
      };
    case "channel.subscription.message": {
      const userId = str(event.user_id);
      const userName = viewerName(event);
      const message = str((event.message as Record<string, unknown> | undefined)?.text);
      if (!userId || !userName || !message.trim()) return null;
      // tier + Monate: bisher ungemappt → Recap "resub" ohne Monate, Alert ohne
      // Stufe. Alles optionale Felder: fehlt es in der Payload (oder Twitch
      // liefert null bei streak_months/Opt-Out), bleibt das Feld ungesetzt.
      const cumulativeMonths = optNum(event.cumulative_months);
      const durationMonths = optNum(event.duration_months);
      const streakMonths = optNum(event.streak_months);
      const tier = optStr(event.tier);
      return {
        eventId,
        subscriptionType,
        atMs,
        userId,
        userName,
        message,
        ...(tier !== undefined ? { tier } : {}),
        ...(cumulativeMonths !== undefined ? { cumulativeMonths } : {}),
        ...(durationMonths !== undefined ? { durationMonths } : {}),
        ...(streakMonths !== undefined ? { streakMonths } : {}),
      };
    }
    case "channel.subscription.gift": {
      // Anonyme Gaben: user_id/user_login sind null. userName fällt auf
      // "anonymous" wie bei channel.cheer — kein erfundener Name.
      const total = num(event.total);
      if (total <= 0) return null; // keine Gabe ohne Stückzahl
      const tier = optStr(event.tier);
      const cumulativeTotal = optNum(event.cumulative_total);
      return {
        eventId,
        subscriptionType,
        atMs,
        userId: str(event.user_id),
        userName: viewerName(event, "anonymous"),
        ...(tier !== undefined ? { tier } : {}),
        count: total,
        ...(cumulativeTotal !== undefined ? { cumulativeTotal } : {}),
        isAnonymous: event.is_anonymous === true,
      };
    }
    case "channel.cheer":
      return {
        eventId,
        subscriptionType,
        atMs,
        userId: str(event.user_id),
        userName: viewerName(event, "anonymous"),
        bits: num(event.bits),
        message: str(event.message),
      };
    case "channel.channel_points_custom_reward_redemption.add": {
      const reward =
        typeof event.reward === "object" && event.reward !== null
          ? (event.reward as Record<string, unknown>)
          : {};
      const statusRaw = str(event.status, "unfulfilled");
      const status =
        statusRaw === "fulfilled" || statusRaw === "canceled" ? statusRaw : "unfulfilled";
      const userInput = str(event.user_input);
      return {
        eventId,
        subscriptionType,
        atMs,
        id: str(event.id),
        userId: str(event.user_id),
        userName: viewerName(event),
        rewardId: str(reward.id),
        rewardTitle: str(reward.title),
        ...(userInput !== "" ? { userInput } : {}),
        status,
      };
    }
    case "channel.raid": {
      // to_broadcaster_user_login: bei ausgehenden Raids das Ziel (§15
      // raid-outgoing). Optional übernehmen — leere Werte bleiben weg.
      const toLogin = str(event.to_broadcaster_user_login);
      const fromUserId = str(event.from_broadcaster_user_id);
      const ownId = currentCfg?.broadcasterUserId ?? "";
      return {
        eventId,
        subscriptionType,
        atMs,
        ...(ownId !== "" && fromUserId === ownId ? { outgoing: true } : {}),
        fromUserId,
        fromUserName: str(event.from_broadcaster_user_name, str(event.from_broadcaster_user_login)),
        viewers: num(event.viewers),
        ...(toLogin !== "" ? { toUserName: str(event.to_broadcaster_user_name, toLogin) } : {}),
      };
    }
    case "channel.poll.begin": {
      const core = pollCore(eventId, atMs, event);
      if (core === null) return null;
      return { ...core, subscriptionType: "channel.poll.begin" };
    }
    case "channel.poll.progress": {
      const core = pollCore(eventId, atMs, event);
      if (core === null) return null;
      return { ...core, subscriptionType: "channel.poll.progress" };
    }
    case "channel.poll.end": {
      const core = pollCore(eventId, atMs, event);
      if (core === null) return null;
      // Status unverändert weiterreichen (completed | archived | terminated);
      // fehlt er, bleibt das Feld leer statt auf einen Wert gerettet zu werden.
      return { ...core, subscriptionType: "channel.poll.end", status: str(event.status) };
    }
    case "channel.prediction.begin": {
      const core = predictionCore(eventId, atMs, event);
      if (core === null) return null;
      return { ...core, subscriptionType: "channel.prediction.begin" };
    }
    case "channel.prediction.progress": {
      const core = predictionCore(eventId, atMs, event);
      if (core === null) return null;
      return { ...core, subscriptionType: "channel.prediction.progress" };
    }
    case "channel.prediction.lock": {
      const core = predictionCore(eventId, atMs, event);
      if (core === null) return null;
      return { ...core, subscriptionType: "channel.prediction.lock" };
    }
    case "channel.prediction.end": {
      const core = predictionCore(eventId, atMs, event);
      if (core === null) return null;
      const winningOutcomeId = optStr(event.winning_outcome_id);
      // Status unverändert weiterreichen (resolved | canceled).
      return {
        ...core,
        subscriptionType: "channel.prediction.end",
        status: str(event.status),
        ...(winningOutcomeId !== undefined ? { winningOutcomeId } : {}),
      };
    }
    case "channel.ad_break.begin": {
      const durationSeconds = num(event.duration_seconds);
      if (durationSeconds <= 0) return null;
      const startedAtMs = timeMs(event.started_at);
      return {
        eventId,
        subscriptionType: "channel.ad_break.begin",
        atMs,
        durationSeconds,
        isAutomatic: event.is_automatic === true,
        ...(startedAtMs !== undefined ? { startedAtMs } : {}),
      };
    }
    case "channel.shoutout.create": {
      const toUserId = str(event.to_broadcaster_user_id);
      const toUserName = str(event.to_broadcaster_user_name, str(event.to_broadcaster_user_login));
      if (!toUserName) return null;
      return {
        eventId,
        subscriptionType: "channel.shoutout.create",
        atMs,
        toUserId,
        toUserName,
        viewerCount: num(event.viewer_count),
      };
    }
    case "channel.hype_train.begin":
    case "channel.hype_train.progress":
    case "channel.hype_train.end": {
      const trainId = str(event.id);
      const progress = optNum(event.progress);
      return {
        eventId,
        subscriptionType,
        atMs,
        level: num(event.level, 1),
        total: num(event.total),
        ...(trainId ? { trainId } : {}),
        ...(progress !== undefined ? { progress } : {}),
        goal: num(event.goal),
        ...hypeExpiry(event.expires_at),
      };
    }
    case "channel.shield_mode.begin":
    case "channel.shield_mode.end": {
      return {
        eventId,
        subscriptionType,
        atMs,
        moderatorUserName: str(event.moderator_user_name, str(event.moderator_user_login)),
      };
    }
    case "automod.message.hold": {
      const messageId = str(event.message_id);
      if (!messageId) return null;
      const msgObj =
        typeof event.message === "object" && event.message !== null
          ? (event.message as Record<string, unknown>)
          : {};
      // Version 2 (die wir abonnieren): Kategorie und Stufe stecken in `automod`, `reason` nennt nur die Art.
      const automod =
        typeof event.automod === "object" && event.automod !== null
          ? (event.automod as Record<string, unknown>)
          : {};
      const level = optNum(automod.level);
      return {
        eventId,
        subscriptionType: "automod.message.hold",
        atMs,
        messageId,
        userId: str(event.user_id),
        userName: str(event.user_name, str(event.user_login)),
        text: str(msgObj.text),
        reason: str(automod.category, str(event.reason, "automod")),
        ...(level !== undefined ? { level } : {}),
      };
    }
    case "automod.message.update": {
      const messageId = str(event.message_id);
      if (!messageId) return null;
      const moderatorUserName = optStr(event.moderator_user_name) ?? optStr(event.moderator_user_login);
      return {
        eventId,
        subscriptionType: "automod.message.update",
        atMs,
        messageId,
        userId: str(event.user_id),
        userName: str(event.user_name, str(event.user_login)),
        status: str(event.status).toLowerCase(),
        ...(moderatorUserName !== undefined ? { moderatorUserName } : {}),
      };
    }
    case "channel.unban_request.create": {
      const requestId = str(event.id);
      if (!requestId) return null;
      return {
        eventId,
        subscriptionType: "channel.unban_request.create",
        atMs,
        requestId,
        userId: str(event.user_id),
        userName: str(event.user_name, str(event.user_login)),
        text: str(event.text),
      };
    }
    case "channel.unban_request.resolve": {
      const requestId = str(event.id);
      if (!requestId) return null;
      const resolutionText = optStr(event.resolution_text);
      const moderatorUserName = optStr(event.moderator_user_name) ?? optStr(event.moderator_user_login);
      return {
        eventId,
        subscriptionType: "channel.unban_request.resolve",
        atMs,
        requestId,
        userId: str(event.user_id),
        userName: str(event.user_name, str(event.user_login)),
        status: str(event.status).toLowerCase(),
        ...(resolutionText !== undefined ? { resolutionText } : {}),
        ...(moderatorUserName !== undefined ? { moderatorUserName } : {}),
      };
    }
    default:
      return null; // unbekannter Typ: nichts erfinden (§07)
  }
}

function clearTimers(): void {
  session = null;
  if (subscriptionRetry !== null) clearTimeout(subscriptionRetry);
  subscriptionRetry = null;
  if (welcomeTimer !== null) clearTimeout(welcomeTimer);
  welcomeTimer = null;
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (watchdogTimer !== null) {
    clearTimeout(watchdogTimer);
    watchdogTimer = null;
  }
  cancelRevocationTimers();
}

/**
 * Verwirft ausstehende Revocation-Timer. Wichtig gegen Doppel-Connects
 * (Befund 11.11.): ein pending Wiederanlauf PLUS ein regulärer Reconnect
 * würden zwei WebSockets öffnen — der zweite überschreibt `socket`, der erste
 * bliebe offen und legte dieselben Abos erneut an.
 */
function cancelRevocationTimers(): void {
  if (revocationTimer !== null) {
    clearTimeout(revocationTimer);
    revocationTimer = null;
  }
  if (revocationStableTimer !== null) {
    clearTimeout(revocationStableTimer);
    revocationStableTimer = null;
  }
}

function resetWatchdog(timeoutSeconds: number, gen: number): void {
  if (watchdogTimer !== null) clearTimeout(watchdogTimer);
  const ms = Math.max(1, timeoutSeconds) * 1000 + WATCHDOG_MARGIN_MS;
  watchdogTimer = setTimeout(() => {
    watchdogTimer = null;
    if (gen !== generation || stoppedByUser) return;
    // Keine Nachricht binnen Timeout+Margin → Verbindung gilt als tot.
    clearTimers(); // auch einen pending Wiederanlauf verwerfen (sonst Doppel-Connect)
    closeSocketQuietly();
    scheduleReconnect(gen, "keepalive timeout");
  }, ms);
}

function closeSocketQuietly(): void {
  const sockets = [socket, replacement];
  socket = replacement = null;
  for (const old of sockets) {
    if (!old) continue;
    old.onopen = null;
    old.onmessage = null;
    old.onerror = null;
    old.onclose = null;
    try {
      old.close();
    } catch {
      /* bereits tot */
    }
  }
}

function scheduleReconnect(gen: number, reason: string): void {
  if (gen !== generation || stoppedByUser) return;
  cancelRevocationTimers(); // regulärer Reconnect ersetzt einen pending Wiederanlauf
  const delay = Math.min(2_147_483_647, Math.max(backoffMs, rateLimitedUntil - Date.now()));
  emitState("reconnecting", `${reason} — retry in ${Math.ceil(delay / 1000)}s`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (gen !== generation || stoppedByUser) return;
    connect(gen, EVENTSUB_URL);
  }, delay);
  backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
}

/**
 * moderator_user_id für channel.follow v2: die User-ID des Token-Inhabers.
 * Ist der Broadcaster selbst autorisiert, ist das seine ID (die Doku erlaubt
 * das ausdrücklich); ist es ein Moderator, dessen ID. Bewusst nicht
 * `cfg.broadcasterUserId`, denn bei Autorisation durch einen Moderator für
 * einen fremden Kanal wäre die Broadcaster-ID als Moderator-ID unzulässig.
 * Gecastet pro Generation — validateConnection kostet einen HTTP-Call.
 */
let moderatorIdCache: string | null = null;

async function resolveFollowModeratorId(gen: number): Promise<{ id: string; error: string }> {
  if (moderatorIdCache !== null) return { id: moderatorIdCache, error: "" };
  try {
    const identity = await twitchApi.validateConnection();
    if (gen === generation) moderatorIdCache = identity.userId;
    return { id: identity.userId, error: "" };
  } catch (err) {
    return { id: "", error: err instanceof Error ? err.message : String(err) };
  }
}

/** Kurzliste der gescheiterten Typen für die Anzeige (ohne Fehlertexte). */
function failedTypes(failures: readonly string[]): string {
  return failures.map((f) => f.slice(0, f.indexOf(":") > 0 ? f.indexOf(":") : f.length)).join(", ");
}

/** Abos anlegen (sequenziell; helixFetch übernimmt 401-Refresh). */
async function createSubscriptions(active: { id: string }, gen: number): Promise<void> {
  const cfg = currentCfg;
  if (!cfg) return;
  const { broadcasterUserId } = cfg;
  const current = () => session === active && gen === generation && !stoppedByUser;
  const granted = await grantedScopes().catch(() => null);
  if (!current()) return;
  const eligible = SUBSCRIPTIONS.filter(sub =>
    granted === null || !sub.anyOf || sub.anyOf.some(scope => granted.includes(scope)));
  type Subscription = typeof eligible[number];
  // Pro Eintrag statt pro Typ: channel.raid hat zwei unabhängige Richtungen.
  const permanent: string[] = [];
  const retries = new Map<Subscription, number>();
  const attempted = eligible.length;

  async function register(batch: Subscription[]): Promise<void> {
    const retry: Subscription[] = [];
    const transient: string[] = [];
    let delay = 1000;
    for (const [index, sub] of batch.entries()) {
      if (!current()) return;
      const condition: Record<string, string> = { [sub.conditionKey ?? "broadcaster_user_id"]: broadcasterUserId };
      if (MODERATOR_CONDITION_TYPES.has(sub.type)) {
        const moderator = await resolveFollowModeratorId(gen);
        if (!current()) return;
        if (!moderator.id) {
          permanent.push(`${sub.type}: moderator_user_id unavailable (${moderator.error})`);
          continue;
        }
        condition.moderator_user_id = moderator.id;
      }
      try {
        await twitchApi.helixFetch<unknown>("eventsub/subscriptions", {
          method: "POST",
          body: {
            type: sub.type, version: sub.version, condition,
            transport: { method: "websocket", session_id: active.id },
          },
        });
      } catch (err) {
        const label = sub.conditionKey ? `${sub.type} (${sub.conditionKey})` : sub.type;
        const failure = `${label}: ${err instanceof Error ? err.message : String(err)}`;
        if (!current()) return;
        if (!(err instanceof TwitchApiError) || err.status !== 429) {
          permanent.push(failure);
          continue;
        }
        const attempt = retries.get(sub) ?? 0;
        if (attempt < MAX_SUBSCRIPTION_RETRIES) {
          retries.set(sub, attempt + 1);
          retry.push(sub);
          transient.push(failure);
          delay = Math.max(delay, 1000 * 2 ** attempt);
        } else {
          permanent.push(failure);
        }
        const reset = err.rateLimitResetMs ?? 0;
        if (reset > Date.now()) {
          rateLimitedUntil = reset + 250;
          delay = Math.max(delay, rateLimitedUntil - Date.now());
          // Noch nicht versuchte Abos warten mit, ohne einen Versuch zu verbrauchen.
          for (const pending of batch.slice(index + 1)) {
            retry.push(pending);
            transient.push(`${pending.type}: waiting for rate limit reset`);
          }
          break;
        }
      }
    }
    if (!current()) return;
    if (retry.length > 0) {
      subscriptionRetry = setTimeout(() => {
        subscriptionRetry = null;
        if (current()) void register(retry);
      }, Math.min(delay, 2_147_483_647));
    }
    const failures = [...permanent, ...transient];
    if (failures.length === 0) {
      backoffMs = BACKOFF_START_MS;
      armRevocationStability(gen);
      emitState("connected", `${attempted} subscriptions`);
    } else {
      console.warn("[eventsub] failed subscriptions:", failures);
      if (failures.length === attempted && !retry.length) {
        emitState("error", `all subscriptions failed — ${failures[0]}`);
      } else {
        emitState("degraded", `${attempted - failures.length}/${attempted} subscriptions — failed: ${failedTypes(failures)} — first error: ${failures[0]}`);
      }
    }
  }

  await register(eligible);
}

/**
 * Budget-Reset NUR nach einer stabilen Phase (Befund 11.11.): ohne die
 * Wartezeit wäre ein sofortiger Reset bei dauerhaft widerrufener Autorisation
 * eine langsame Endlosschleife (Widerruf → Neubau → Erfolg → Reset → …).
 * Erst mit dem Reset gilt die Widerruf-Liste als abgearbeitet — innerhalb
 * einer instabilen Phase sammelt sie die Typen, damit das error-Detail
 * erklärt, WELCHE Abos weggebrochen sind.
 */
function armRevocationStability(gen: number): void {
  if (revocationRebuilds === 0) return;
  if (revocationStableTimer !== null) clearTimeout(revocationStableTimer);
  revocationStableTimer = setTimeout(() => {
    revocationStableTimer = null;
    if (gen !== generation || stoppedByUser) return; // Guard vor dem Seiteneffekt
    revocationRebuilds = 0;
    revocationBackoffMs = REVOCATION_BACKOFF_START_MS;
    revokedTypes.clear();
  }, REVOCATION_STABLE_MS);
}

/** error-Detail bei ausgeschöpfter Obergrenze: WELCHE Typen widerrufen wurden. */
function revocationExhaustedDetail(lastType: string, lastStatus: string): string {
  const types = Array.from(revokedTypes).join(", ");
  return (
    `subscriptions revoked: ${types === "" ? lastType : types} (last: ${lastType}/${lastStatus}) — ` +
    `session rebuild stopped after ${REVOCATION_MAX_REBUILDS} attempts — ` +
    `reconnect Twitch (Settings → Accounts)`
  );
}

/**
 * Revocation (Befund 11.11.): Twitch kündigt EIN Abo (Callback-Fehler,
 * authorization_revoked, user_removed). Vorher blieb es beim error-Zustand —
 * die übrigen Abos derselben Sitzung waren damit ebenfalls ungekündigt tot und
 * Alerts/TTS/Resubs/Raids kamen bis zum App-Neustart still nicht mehr an,
 * während der Chat weiterlief (teilfunktionierender Bot).
 *
 * Reaktion: Session neu aufbauen und ALLE Abos erneut anlegen — begrenzt auf
 * REVOCATION_MAX_REBUILDS Versuche mit Backoff. Kein simulierter Erfolg: ist
 * das Budget verbraucht, bleibt ein erklärbarer error.
 */
function handleRevocation(gen: number, subType: string, subStatus: string): void {
  if (gen !== generation || stoppedByUser) return;
  if (revocationRebuilds >= REVOCATION_MAX_REBUILDS) {
    emitState("error", revocationExhaustedDetail(subType, subStatus));
    return;
  }
  // Mehrere Widerrufe kurz hintereinander (z. B. authorization_revoked für
  // ALLE Typen) → EIN Wiederanlauf, kein Timer-Stapel.
  if (revocationTimer !== null) return;

  const attempt = revocationRebuilds + 1;
  const delayMs = revocationBackoffMs;
  emitState(
    "reconnecting",
    `subscription revoked: ${subType} (${subStatus}) — rebuilding session in ` +
      `${Math.round(delayMs / 1000)}s (attempt ${attempt}/${REVOCATION_MAX_REBUILDS})`,
  );
  revocationTimer = setTimeout(() => {
    revocationTimer = null;
    // Guard nach dem await-Pendant (Timer) und vor JEDEM Seiteneffekt: ein
    // verspäteter Wiederanlauf darf eine inzwischen gestoppte oder neu
    // gestartete Sitzung nicht reaktivieren.
    if (gen !== generation || stoppedByUser) return;
    revocationRebuilds += 1;
    revocationBackoffMs = Math.min(revocationBackoffMs * 2, REVOCATION_BACKOFF_MAX_MS);
    clearTimers();
    closeSocketQuietly();
    connect(gen, EVENTSUB_URL); // neue Session → session_welcome → createSubscriptions
  }, delayMs);
}

function handleMessage(raw: string, gen: number, source: WebSocket): void {
  if (gen !== generation || stoppedByUser) return;
  let envelope: Record<string, unknown>;
  try {
    envelope = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return; // kein JSON = kein EventSub-Envelope; nichts erfinden
  }
  const metadata =
    typeof envelope.metadata === "object" && envelope.metadata !== null
      ? (envelope.metadata as Record<string, unknown>)
      : {};
  const payload =
    typeof envelope.payload === "object" && envelope.payload !== null
      ? (envelope.payload as Record<string, unknown>)
      : {};
  const messageType = str(metadata.message_type);

  if (source !== socket && (source !== replacement || messageType !== "session_welcome")) return;
  if (messageType === "session_welcome") {
    const sessionData =
      typeof payload.session === "object" && payload.session !== null
        ? (payload.session as Record<string, unknown>)
        : {};
    const sessionId = str(sessionData.id);
    if (!sessionId) {
      restartConnection(gen, "session_welcome without session id");
      return;
    }
    acceptWelcome(source, sessionId, num(sessionData.keepalive_timeout_seconds, 10), gen);
    return;
  }

  if (messageType === "session_keepalive") {
    // Idle-Bestätigung: Watchdog mit letztem bekannten Timeout zurücksetzen.
    resetWatchdog(keepaliveTimeoutSec, gen);
    return;
  }

  if (messageType === "session_reconnect") {
    const sessionData =
      typeof payload.session === "object" && payload.session !== null
        ? (payload.session as Record<string, unknown>)
        : {};
    const url = str(sessionData.reconnect_url);
    if (url === "") return;
    // Nur Twitch-Hosts: Die URL kommt aus der Nachricht, der WebSocket-Pfad sendet danach Tokens-nahe
    // Anfragen (Abos). Alles andere wird ignoriert; der Watchdog baut die Verbindung dann regulär neu auf.
    if (!isTwitchEventSubUrl(url)) return;
    // Twitch überträgt die Abos. Erst nach Welcome darf der alte Socket schließen.
    if (!replacement && session && revocationTimer === null) {
      // Während der Übergabe läuft eine eigene Welcome-Frist. Ein alter Watchdog
      // kurz vor Ablauf darf den gerade geöffneten Ersatz nicht trennen.
      if (watchdogTimer !== null) clearTimeout(watchdogTimer);
      watchdogTimer = null;
      connect(gen, url, true);
    }
    return;
  }

  if (messageType === "revocation") {
    const subscription =
      typeof payload.subscription === "object" && payload.subscription !== null
        ? (payload.subscription as Record<string, unknown>)
        : {};
    const subType = str(subscription.type, "?");
    const subStatus = str(subscription.status, "?");
    // Der Widerruf ist eine lebende Servernachricht → Watchdog zurücksetzen,
    // sonst meldet sich während des Wiederanlaufs zusätzlich "keepalive timeout".
    resetWatchdog(keepaliveTimeoutSec, gen);
    revokedTypes.add(subType);
    handleRevocation(gen, subType, subStatus);
    return;
  }

  if (messageType === "notification") {
    resetWatchdog(keepaliveTimeoutSec, gen);
    const messageId = str(metadata.message_id);
    if (messageId === "" || !rememberId(messageId)) return; // Dedupe (§4.9)
    const subscription =
      typeof payload.subscription === "object" && payload.subscription !== null
        ? (payload.subscription as Record<string, unknown>)
        : {};
    const event =
      typeof payload.event === "object" && payload.event !== null
        ? (payload.event as Record<string, unknown>)
        : {};
    const tsRaw = str(metadata.message_timestamp);
    const parsedTs = Date.parse(tsRaw);
    const atMs = Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : Date.now();
    const mapped = mapEventSubNotification(messageId, atMs, str(subscription.type), event);
    if (mapped === null) return;
    // Lauf-Spiegel der nativen Umfragen/Vorhersagen pflegen — vor dem Emittieren,
    // damit ein Publisher (5-Sekunden-Takt) denselben Stand sieht wie ein Abo.
    trackNativeRun(mapped);
    emitEvent(mapped);
  }
}

function restartConnection(gen: number, reason: string): void {
  clearTimers();
  closeSocketQuietly();
  scheduleReconnect(gen, reason);
}

function acceptWelcome(ws: WebSocket, id: string, timeout: number, gen: number): void {
  const switching = ws === replacement;
  if (!switching && session) return;
  if (welcomeTimer !== null) clearTimeout(welcomeTimer);
  welcomeTimer = null;
  keepaliveTimeoutSec = timeout;
  resetWatchdog(timeout, gen);
  if (switching && session) {
    const old = socket;
    socket = ws;
    replacement = null;
    session.id = id;
    if (old) {
      old.onmessage = old.onclose = old.onerror = null;
      old.close();
    }
    return;
  }
  session = { id };
  void createSubscriptions(session, gen);
}

function connect(gen: number, url: string, switching = false): void {
  if (gen !== generation || stoppedByUser) return;
  if (!switching) emitState("checking");

  let ws: WebSocket;
  try {
    if (!isTwitchEventSubUrl(url)) throw new Error("Invalid EventSub endpoint");
    const reconnect = new URL(url);
    // Component setters preserve Twitch's opaque reconnect data without changing the origin.
    const endpoint = new URL(EVENTSUB_URL);
    endpoint.pathname = reconnect.pathname;
    endpoint.search = reconnect.search;
    ws = new WebSocket(endpoint.href);
  } catch (err) {
    restartConnection(gen, err instanceof Error ? err.message : String(err));
    return;
  }
  if (switching) replacement = ws;
  else socket = ws;

  const live = () => gen === generation && !stoppedByUser && (ws === socket || ws === replacement);
  welcomeTimer = setTimeout(() => {
    if (live()) restartConnection(gen, "session_welcome timeout");
  }, 10_000);
  ws.onmessage = (event: MessageEvent) => {
    if (live() && typeof event.data === "string") handleMessage(event.data, gen, ws);
  };
  ws.onclose = (event: CloseEvent) => {
    if (!live()) return;
    if (ws === socket && replacement) {
      // Der Ersatz hat noch seine eigene Welcome-Frist.
      socket = null;
      if (watchdogTimer !== null) clearTimeout(watchdogTimer);
      watchdogTimer = null;
      return;
    }
    restartConnection(gen, `socket closed (${event.code})`);
  };
}

export const twitchEventSub = {
  /** Startet den EventSub-Transport; Zustände laufen über onState. */
  start(cfg: TwitchEventSubConfig): void {
    generation += 1;
    stoppedByUser = false;
    rateLimitedUntil = 0;
    backoffMs = BACKOFF_START_MS;
    // Neue Sitzung → frisches Wiederanlauf-Budget (Befund 11.11.).
    revocationRebuilds = 0;
    revocationBackoffMs = REVOCATION_BACKOFF_START_MS;
    revokedTypes.clear();
    // Neue Sitzung = neuer Token-Kontext: Moderator-ID-Cache und die
    // nativen Läufe dürfen nicht aus der alten Sitzung nachwirken.
    moderatorIdCache = null;
    clearNativeRuns();
    clearTimers();
    closeSocketQuietly();
    seenIds.clear();
    seenOrder.length = 0;
    currentCfg = { ...cfg };
    connect(generation, EVENTSUB_URL);
  },

  stop(): void {
    generation += 1;
    stoppedByUser = true;
    clearTimers(); // bricht auch einen ausstehenden Revocation-Wiederanlauf ab
    closeSocketQuietly();
    revokedTypes.clear();
    moderatorIdCache = null;
    clearNativeRuns();
    currentCfg = null;
  },

  onEvent(cb: (event: TwitchEvent) => void): () => void {
    eventListeners.add(cb);
    return () => eventListeners.delete(cb);
  },

  onState(cb: TwitchStateListener): () => void {
    stateListeners.add(cb);
    return () => stateListeners.delete(cb);
  },
};
