/**
 * twitchApi (§11): Helix-REST-Client. Getrennter Zustand „api" — ein
 * gespeichertes Token ist kein Verbindungsnachweis; validateConnection()
 * prüft echt (oauth2/validate).
 *
 * - 401 → EIN Refresh-Versuch (twitchAuth.refreshAccessToken) → Retry;
 *   erneuter Fehlschlag wirft ehrlich (Neuautorisierung nötig).
 * - Fehlermeldungen enthalten Status + gekürzten Body, NIE Tokens/Keys (§10).
 * - listCustomRewards liefert die Metadaten für das Soundboard.
 *   bei Fehlern wirft der Service — die Seite zeigt Fehler + Retry (§06).
 */

import { AUTOMOD_CATEGORIES } from "@cactus/contracts";
import { settingsRepo } from "@/services/database";
import { TwitchApiError } from "./api-error";
import { DEFAULT_TWITCH_CLIENT_ID, normalizeChannelName, TwitchTokenRejected, twitchAuth } from "./auth";

const HELIX_BASE = "https://api.twitch.tv/helix";
let broadcaster: { login: string; id: string } | null = null;

/** Rohform eines Kanalpunkte-Rewards (Helix-DTO, nur genutzte Felder). */
interface HelixCustomReward {
  id?: unknown;
  title?: unknown;
  cost?: unknown;
  is_enabled?: unknown;
}

export interface CustomRewardSummary {
  id: string;
  title: string;
  cost?: number;
  isEnabled?: boolean;
}

export interface HelixUser {
  id: string;
  login: string;
  displayName: string;
}

export interface TwitchUnbanRequest {
  id: string;
  userId: string;
  userName: string;
  text: string;
  status: string;
  createdAtMs: number;
  resolutionText?: string;
}

export interface TwitchChannelInfo {
  title: string;
  gameId: string;
  gameName: string;
  tags: string[];
}

/** Ein genannter Twitch-Name existiert nicht; die Oberfläche übersetzt die Meldung anhand des Namens. */
export class TwitchUserNotFoundError extends Error {
  constructor(readonly login: string) {
    super(`Twitch channel "${login}" was not found`);
    this.name = "TwitchUserNotFoundError";
  }
}

/** Diese Funktion erlaubt Twitch nur dem Konto, dem der Kanal gehört. */
export class TwitchBroadcasterOnlyError extends Error {
  constructor() {
    super("only the channel account may do this");
    this.name = "TwitchBroadcasterOnlyError";
  }
}

export class TwitchNothingPinnedError extends Error {
  constructor() {
    super("no message is pinned");
    this.name = "TwitchNothingPinnedError";
  }
}

/** Twitch hat die Anfrage angenommen, die Nachricht aber nicht in den Chat gestellt. */
export class TwitchMessageDroppedError extends Error {
  constructor(readonly reason: string) {
    super(`Twitch did not send the message: ${reason}`);
    this.name = "TwitchMessageDroppedError";
  }
}

/** Twitch-Tag-Regeln: höchstens 10 Tags, je 1–25 Zeichen, nur Buchstaben und Ziffern. */
export const TWITCH_MAX_TAGS = 10;
export function isValidTwitchTag(tag: string): boolean {
  return /^[\p{L}\p{N}]{1,25}$/u.test(tag);
}

export interface TwitchCategory {
  id: string;
  name: string;
}

async function readConfig(): Promise<{ clientId: string; channelName: string }> {
  const all = await settingsRepo.getAll();
  const configured = typeof all["twitch.clientId"] === "string" ? (all["twitch.clientId"] as string).trim() : "";
  return {
    clientId: configured || DEFAULT_TWITCH_CLIENT_ID,
    channelName:
      typeof all["twitch.channelName"] === "string" ? (all["twitch.channelName"] as string) : "",
  };
}

interface HelixRequestOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  cache?: RequestCache;
  /** Passt dieser Ausdruck auf eine 401-Antwort, liegt es nicht am Token: weder erneuern noch wiederholen. */
  keepTokenOn401?: RegExp;
}

/** Bearer+Client-Id-Anfrage; `body` für POST/PUT/PATCH (JSON). */
async function helixRequest(
  path: string,
  accessToken: string,
  clientId: string,
  init?: HelixRequestOptions,
): Promise<Response> {
  return fetch(`${HELIX_BASE}/${path}`, {
    method: init?.method ?? "GET",
    signal: init?.signal ?? AbortSignal.timeout(15_000),
    ...(init?.cache !== undefined ? { cache: init.cache } : {}),
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Client-Id": clientId.trim(),
      ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}


/**
 * Helix expects the token owner as moderator and the configured channel as
 * broadcaster. Permission failures are recorded by the moderation service.
 */
async function moderationQuery(): Promise<string> {
  const broadcasterId = await twitchApi.resolveBroadcasterId();
  const { userId } = await twitchApi.validateConnection();
  return moderationParams({ broadcasterId, moderatorId: userId });
}

function moderationParams(target: { broadcasterId: string; moderatorId: string }): string {
  return new URLSearchParams({ broadcaster_id: target.broadcasterId, moderator_id: target.moderatorId }).toString();
}

/** Kanal-ID, wenn das angemeldete Konto der Kanal selbst ist; sonst antwortete Twitch mit 401. */
async function ownChannelId(): Promise<string> {
  const broadcasterId = await twitchApi.resolveBroadcasterId();
  const { userId } = await twitchApi.validateConnection();
  if (userId !== broadcasterId) throw new TwitchBroadcasterOnlyError();
  return broadcasterId;
}

export type TwitchRole = "moderator" | "vip";
export type TwitchSuspiciousStatus = "ACTIVE_MONITORING" | "RESTRICTED";
export type TwitchCommercial = { seconds: number; message: string; retryAfterSec: number };
export type TwitchMembers = { names: string[]; more: boolean };

const ROLE_PATHS: Record<TwitchRole, string> = { moderator: "moderation/moderators", vip: "channels/vips" };
const MEMBER_PAGE = 100;

/** Grenzen der Helix-Endpunkte für offizielle Umfragen und Vorhersagen. */
export const TWITCH_POLL_LIMITS = { title: 60, choiceTitle: 25, minChoices: 2, maxChoices: 5, minSeconds: 15, maxSeconds: 1800 } as const;
export const TWITCH_PREDICTION_LIMITS = { title: 45, outcomeTitle: 25, minOutcomes: 2, maxOutcomes: 10, minSeconds: 30, maxSeconds: 1800 } as const;

export type TwitchPollState = "ACTIVE" | "COMPLETED" | "TERMINATED" | "ARCHIVED" | "MODERATED" | "INVALID";
export type TwitchPredictionState = "ACTIVE" | "LOCKED" | "RESOLVED" | "CANCELED";

export interface TwitchPoll {
  id: string;
  title: string;
  status: TwitchPollState;
  choices: Array<{ id: string; title: string; votes: number }>;
}

export interface TwitchPrediction {
  id: string;
  title: string;
  status: TwitchPredictionState;
  winningOutcomeId?: string;
  outcomes: Array<{ id: string; title: string; users: number; channelPoints: number }>;
}

const POLL_STATES: readonly string[] = ["ACTIVE", "COMPLETED", "TERMINATED", "ARCHIVED", "MODERATED", "INVALID"];
const PREDICTION_STATES: readonly string[] = ["ACTIVE", "LOCKED", "RESOLVED", "CANCELED"];

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function parseTwitchPoll(body: { data?: unknown }): TwitchPoll {
  const raw = Array.isArray(body.data) ? (body.data[0] as Record<string, unknown> | undefined) : undefined;
  const id = text(raw?.id);
  const status = text(raw?.status);
  if (!raw || !id || !POLL_STATES.includes(status)) throw new Error("Twitch returned an unreadable poll");
  const choices = Array.isArray(raw.choices) ? (raw.choices as Array<Record<string, unknown>>) : [];
  return {
    id,
    title: text(raw.title),
    status: status as TwitchPollState,
    choices: choices.map((c) => ({ id: text(c.id), title: text(c.title), votes: count(c.votes) })),
  };
}

function parseTwitchPrediction(body: { data?: unknown }): TwitchPrediction {
  const raw = Array.isArray(body.data) ? (body.data[0] as Record<string, unknown> | undefined) : undefined;
  const id = text(raw?.id);
  const status = text(raw?.status);
  if (!raw || !id || !PREDICTION_STATES.includes(status)) throw new Error("Twitch returned an unreadable prediction");
  const outcomes = Array.isArray(raw.outcomes) ? (raw.outcomes as Array<Record<string, unknown>>) : [];
  const winner = text(raw.winning_outcome_id);
  return {
    id,
    title: text(raw.title),
    status: status as TwitchPredictionState,
    ...(winner ? { winningOutcomeId: winner } : {}),
    outcomes: outcomes.map((o) => ({
      id: text(o.id), title: text(o.title), users: count(o.users), channelPoints: count(o.channel_points),
    })),
  };
}

/** Eine abgelehnte Anfrage (401/403) fast immer: Scope fehlt oder Kanal ist kein Affiliate/Partner. */
function explainOfficialFailure(error: unknown, scope: string, affiliateOnly: boolean): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (/Twitch API (401|403)/.test(message)) {
    return new Error(
      `Twitch refused the request (${message}). Create the token again with the scope ${scope}` +
        (affiliateOnly ? "; predictions also require an Affiliate or Partner channel." : "."),
    );
  }
  return error instanceof Error ? error : new Error(message);
}

function checkLength(value: string, max: number, what: string): string {
  const trimmed = value.trim();
  if (trimmed === "") throw new Error(`${what} must not be empty`);
  if (trimmed.length > max) throw new Error(`${what} is limited to ${max} characters`);
  return trimmed;
}

export { AUTOMOD_CATEGORIES };

type AutoModCategory = typeof AUTOMOD_CATEGORIES[number];

export interface TwitchAutoModSettings {
  broadcasterId: string;
  moderatorId: string;
  overall: number | null;
  categories: Record<AutoModCategory, number>;
}

function isAutoModLevel(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 4;
}

function parseAutoModSettings(body: { data?: unknown }): TwitchAutoModSettings {
  const first: unknown = Array.isArray(body.data) ? body.data[0] : undefined;
  if (!first || typeof first !== "object") throw new Error("Twitch returned no AutoMod settings");
  const { broadcaster_id, moderator_id, overall_level, ...levels } = first as Record<string, unknown>;
  if (
    typeof broadcaster_id !== "string" || !broadcaster_id ||
    typeof moderator_id !== "string" || !moderator_id ||
    (overall_level !== null && !isAutoModLevel(overall_level)) ||
    !AUTOMOD_CATEGORIES.every((key) => isAutoModLevel(levels[key]))
  ) {
    throw new Error("Twitch returned incomplete AutoMod settings");
  }
  const categories = Object.fromEntries(AUTOMOD_CATEGORIES.map((key) => [key, levels[key]])) as TwitchAutoModSettings["categories"];
  return { broadcasterId: broadcaster_id, moderatorId: moderator_id, overall: overall_level, categories };
}

export type TwitchChatSettings = {
  slowMode: boolean;
  slowModeWaitSec: number | null;
  followerMode: boolean;
  subscriberMode: boolean;
  emoteMode: boolean;
};

/** Änderung der Chat-Einstellungen; Mindest-Folgezeit und Unique-Modus werden nur gesendet, nie angezeigt. */
export type TwitchChatPatch = Partial<TwitchChatSettings> & { followerModeDurationMin?: number; uniqueMode?: boolean };

export type TwitchAnnouncementColor = "primary" | "blue" | "green" | "orange" | "purple";

function parseChatSettings(raw: Record<string, unknown> | undefined): TwitchChatSettings {
  const wait = raw?.slow_mode_wait_time;
  return {
    slowMode: raw?.slow_mode === true,
    slowModeWaitSec: typeof wait === "number" ? wait : null,
    followerMode: raw?.follower_mode === true,
    subscriberMode: raw?.subscriber_mode === true,
    emoteMode: raw?.emote_mode === true,
  };
}

export const twitchApi = {
  async checkSetup(clientId: string, channelName: string, useStoredAccount: boolean, signal: AbortSignal): Promise<"client" | "channel"> {
    const token = useStoredAccount ? await twitchAuth.getValidAccessToken() : null;
    if (!token) {
      await twitchAuth.checkClientId(clientId, signal);
      return "client";
    }
    let accessToken = token;
    const identity = await twitchAuth.validateAccessToken(accessToken, clientId, signal).catch(async (error: unknown) => {
      if (!(error instanceof TwitchTokenRejected)) throw error;
      signal.throwIfAborted();
      accessToken = await twitchAuth.refreshAccessToken();
      signal.throwIfAborted();
      return twitchAuth.validateAccessToken(accessToken, clientId, signal);
    });
    const login = normalizeChannelName(channelName);
    if (login && login !== identity.login) {
      const response = await helixRequest(`users?login=${encodeURIComponent(login)}`, accessToken, clientId, { signal });
      if (!response.ok) throw new Error("Twitch channel lookup failed");
      const body = await response.json() as { data?: Array<{ id?: unknown }> };
      if (typeof body.data?.[0]?.id !== "string") throw new Error("Twitch channel was not found");
    }
    return "channel";
  },

  /**
   * Helix-GET/POST mit EINEM 401-Refresh-Retry. Wirft bei fehlender
   * Konfiguration/Token (ehrliche „nicht verbunden"-Meldungen).
   */
  async helixFetch<T>(
    path: string,
    init?: HelixRequestOptions,
  ): Promise<T> {
    const { clientId } = await readConfig();
    if (clientId === "") throw new Error("Twitch client ID is not configured");
    let token = await twitchAuth.getValidAccessToken();
    if (token === null) {
      throw new Error("Twitch is not connected — authenticate under Settings → Accounts");
    }

    let res = await helixRequest(path, token, clientId, init);
    if (res.status === 401) {
      if (init?.keepTokenOn401) {
        const refusal = await res.clone().text();
        if (init.keepTokenOn401.test(refusal)) throw new TwitchApiError(res.status, refusal);
      }
      token = await twitchAuth.refreshAccessToken(); // wirft → Neuauth nötig
      res = await helixRequest(path, token, clientId, init);
    }
    const text = await res.text();
    if (!res.ok) {
      const reset = res.status === 429 ? Number(res.headers?.get("Ratelimit-Reset")) * 1000 : 0;
      throw new TwitchApiError(res.status, text, Number.isFinite(reset) && reset > 0 ? reset : undefined);
    }
    try {
      return JSON.parse(text === "" ? "{}" : text) as T;
    } catch {
      throw new Error(`Twitch API returned invalid JSON (HTTP ${res.status})`);
    }
  },

  /** Eigenes Profil (Broadcaster-Login/ID-Anreicherung). */
  async getSelf(): Promise<HelixUser> {
    const body = await twitchApi.helixFetch<{ data?: unknown[] }>("users");
    const first = Array.isArray(body.data) ? body.data[0] : undefined;
    if (typeof first !== "object" || first === null) {
      throw new Error("Twitch users endpoint returned no profile");
    }
    const user = first as Record<string, unknown>;
    return {
      id: typeof user.id === "string" ? user.id : "",
      login: typeof user.login === "string" ? user.login : "",
      displayName: typeof user.display_name === "string" ? user.display_name : "",
    };
  },

  /** Resolve the selected login independently of the authorizing account. */
  async resolveBroadcasterId(
    channelName?: string,
    identity?: { login: string; userId: string },
  ): Promise<string> {
    const config = channelName === undefined ? await readConfig() : null;
    let login = normalizeChannelName(channelName ?? config?.channelName ?? "");
    if (!login) {
      identity ??= await twitchApi.validateConnection();
      login = identity.login;
    }
    if (identity?.login === login) return identity.userId;
    if (broadcaster?.login === login) return broadcaster.id;
    const body = await twitchApi.helixFetch<{ data?: Array<{ id?: unknown }> }>(
      `users?login=${encodeURIComponent(login)}`,
    );
    const id = body.data?.[0]?.id;
    if (typeof id !== "string" || id === "") throw new Error(`Twitch channel "${login}" was not found`);
    broadcaster = { login, id };
    return id;
  },

  /**
   * Kanalpunkte-Rewards des Kanals (SoundboardPage → Reward-Zuordnung).
   * only_manageable_rewards=false: auch fremdverwaltete Rewards sind für
   * Titel/ID-Mapping relevant.
   *
   * Scope: gedeckt durch channel:read:redemptions — die Doku zu
   * GET channel_points/custom_rewards verlangt "channel:read:redemptions oder
   * channel:manage:redemptions" und beschreibt den ersten genau so: "View
   * Channel Points custom rewards and their redemptions on a channel". Ein
   * Scope "channel:read:custom_rewards" existiert nicht; hier fehlt also kein
   * Recht (geprüft am 13.11.2026 in dev.twitch.tv/docs/api/reference/channel-points).
   *
   * EHRLICHE GRENZE: Die Doku verlangt zusätzlich, dass broadcaster_id mit der
   * User-ID im Token übereinstimmt. resolveBroadcasterId() kann bei einem
   * fremden konfigurierten Kanal eine andere ID liefern — dann antwortet
   * Twitch mit 401/403 und die Soundboard-Seite zeigt den Fehler mit Retry
   * (§06). Die Reward-Zuordnung funktioniert damit nur für den Kanal, der
   * selbst autorisiert wurde.
   */
  async listCustomRewards(): Promise<CustomRewardSummary[]> {
    const broadcasterId = await twitchApi.resolveBroadcasterId();
    const body = await twitchApi.helixFetch<{ data?: unknown[] }>(
      `channel_points/custom_rewards?broadcaster_id=${encodeURIComponent(broadcasterId)}&only_manageable_rewards=false`,
    );
    const data = Array.isArray(body.data) ? body.data : [];
    const out: CustomRewardSummary[] = [];
    for (const raw of data) {
      if (typeof raw !== "object" || raw === null) continue;
      const reward = raw as HelixCustomReward;
      if (typeof reward.id === "string" && reward.id !== "") {
        const summary: CustomRewardSummary = {
          id: reward.id,
          title: typeof reward.title === "string" ? reward.title : "",
        };
        if (typeof reward.cost === "number" && Number.isSafeInteger(reward.cost) && reward.cost >= 0) {
          summary.cost = reward.cost;
        }
        if (typeof reward.is_enabled === "boolean") summary.isEnabled = reward.is_enabled;
        out.push(summary);
      }
    }
    return out;
  },

  /**
   * Echter Verbindungsnachweis für den api-Zustand (§11): validate + Profil.
   * Gibt login/id zurück oder wirft mit Ursache — connection.ts mappt das auf
   * connected/error, NIEMALS auf „verbunden" ohne Bestätigung.
   */
  async validateConnection(): Promise<{ login: string; userId: string }> {
    const token = await twitchAuth.getValidAccessToken();
    if (token === null) {
      throw new Error("no access token stored — not connected");
    }
    const { clientId } = await readConfig();
    try {
      return await twitchAuth.validateAccessToken(token, clientId.trim());
    } catch (err) {
      if (!(err instanceof TwitchTokenRejected)) throw err;
      const refreshed = await twitchAuth.refreshAccessToken();
      return twitchAuth.validateAccessToken(refreshed, clientId.trim());
    }
  },

  /**
   * Stream-Info (helix streams) für den ehrlichen Live-Zustand nach App-Start:
   * EventSub meldet nur ÜBERGÄNGE — ein mitten im Stream gestartetes Fenster
   * bliebe sonst fälschlich „offline" (Timer mit timerOnlyWhenLive, Uptime).
   * data leer = offline; started_at setzt den Uptime-Start zurückdatiert.
   *
   * Zusatzfelder (title/gameName/viewerCount) speisen das stream-info-Overlay
   * (§15) — dieselbe echte Helix-Antwort, keine erfundenen Werte; offline
   * bleiben sie leer/null.
   */
  async getStreamInfo(): Promise<{
    live: boolean;
    streamId?: string;
    startedAtMs: number | null;
    title: string;
    gameName: string;
    viewerCount: number | null;
  }> {
    const broadcasterId = await twitchApi.resolveBroadcasterId();
    const body = await twitchApi.helixFetch<{ data?: unknown[] }>(
      `streams?user_id=${encodeURIComponent(broadcasterId)}`,
      { cache: "no-store" },
    );
    const first = Array.isArray(body.data) ? body.data[0] : undefined;
    if (typeof first !== "object" || first === null) {
      return { live: false, startedAtMs: null, title: "", gameName: "", viewerCount: null };
    }
    const stream = first as Record<string, unknown>;
    if (stream.type !== "live") {
      return { live: false, startedAtMs: null, title: "", gameName: "", viewerCount: null };
    }
    const startedAt = typeof stream.started_at === "string" ? Date.parse(stream.started_at) : NaN;
    const viewerCount = typeof stream.viewer_count === "number" ? stream.viewer_count : null;
    return {
      live: true,
      ...(typeof stream.id === "string" && stream.id !== "" ? { streamId: stream.id } : {}),
      startedAtMs: Number.isFinite(startedAt) ? startedAt : null,
      title: typeof stream.title === "string" ? stream.title : "",
      gameName: typeof stream.game_name === "string" ? stream.game_name : "",
      viewerCount: viewerCount !== null && Number.isFinite(viewerCount) ? viewerCount : null,
    };
  },

  /** Nutzer-ID zu einem Login (Ziel eines Befehls); wirft, wenn es den Namen nicht gibt. */
  async getUserId(login: string): Promise<string> {
    const body = await twitchApi.helixFetch<{ data?: Array<{ id?: unknown }> }>(`users?login=${encodeURIComponent(login)}`);
    const id = body.data?.[0]?.id;
    if (typeof id !== "string" || id === "") throw new TwitchUserNotFoundError(login);
    return id;
  },

  /** Bann oder Timeout aufheben (`DELETE moderation/bans`). */
  async unbanUser(userId: string): Promise<void> {
    const query = await moderationQuery();
    await twitchApi.helixFetch<Record<string, unknown>>(`moderation/bans?${query}&user_id=${encodeURIComponent(userId)}`, { method: "DELETE" });
  },

  /** Verwarnen (`POST moderation/warnings`, Scope moderator:manage:warnings); der Grund ist Pflicht. */
  async warnUser(userId: string, reason: string): Promise<void> {
    const query = await moderationQuery();
    await twitchApi.helixFetch<Record<string, unknown>>(`moderation/warnings?${query}`, {
      method: "POST",
      body: { data: { user_id: userId, reason: reason.slice(0, 500) } },
    });
  },

  /** Konto beobachten oder einschränken; `null` hebt beides auf (Scope moderator:manage:suspicious_users). */
  async setSuspiciousStatus(userId: string, status: TwitchSuspiciousStatus | null): Promise<void> {
    const query = await moderationQuery();
    if (status === null) {
      await twitchApi.helixFetch<Record<string, unknown>>(`moderation/suspicious_users?${query}&user_id=${encodeURIComponent(userId)}`, { method: "DELETE" });
      return;
    }
    await twitchApi.helixFetch<Record<string, unknown>>(`moderation/suspicious_users?${query}`, { method: "POST", body: { user_id: userId, status } });
  },

  /** Für das angemeldete Konto blockieren oder freigeben (Scope user:manage:blocked_users). */
  async setBlocked(userId: string, blocked: boolean): Promise<void> {
    await twitchApi.helixFetch<Record<string, unknown>>(`users/blocks?target_user_id=${encodeURIComponent(userId)}`, { method: blocked ? "PUT" : "DELETE" });
  },

  /**
   * Flüstern (`POST whispers`, Scope user:manage:whispers). Twitch verlangt eine bestätigte Telefonnummer (401) und
   * verwirft manche Nachrichten ohne Rückmeldung.
   */
  async sendWhisper(userId: string, message: string): Promise<void> {
    const { userId: from } = await twitchApi.validateConnection();
    await twitchApi.helixFetch<Record<string, unknown>>(`whispers?from_user_id=${encodeURIComponent(from)}&to_user_id=${encodeURIComponent(userId)}`, {
      method: "POST",
      body: { message },
      keepTokenOn401: /phone/i,
    });
  },

  /** Namensfarbe des angemeldeten Kontos (Scope user:manage:chat_color); Hex-Farben nur mit Turbo oder Prime. */
  async setChatColor(color: string): Promise<void> {
    const { userId } = await twitchApi.validateConnection();
    await twitchApi.helixFetch<Record<string, unknown>>(`chat/color?user_id=${encodeURIComponent(userId)}&color=${encodeURIComponent(color)}`, { method: "PUT" });
  },

  /** Moderator-Rechte geben oder nehmen (nur Kanal-Konto, Scope channel:manage:moderators). */
  async setModerator(userId: string, grant: boolean): Promise<void> {
    const channelId = await ownChannelId();
    await twitchApi.helixFetch<Record<string, unknown>>(
      `${ROLE_PATHS.moderator}?broadcaster_id=${encodeURIComponent(channelId)}&user_id=${encodeURIComponent(userId)}`,
      { method: grant ? "POST" : "DELETE" },
    );
  },

  /** VIP-Status geben oder nehmen (nur Kanal-Konto, Scope channel:manage:vips). */
  async setVip(userId: string, grant: boolean): Promise<void> {
    const channelId = await ownChannelId();
    await twitchApi.helixFetch<Record<string, unknown>>(
      `${ROLE_PATHS.vip}?broadcaster_id=${encodeURIComponent(channelId)}&user_id=${encodeURIComponent(userId)}`,
      { method: grant ? "POST" : "DELETE" },
    );
  },

  /** Die ersten 100 Moderatoren oder VIPs (nur Kanal-Konto). */
  async listRoleMembers(role: TwitchRole): Promise<TwitchMembers> {
    const channelId = await ownChannelId();
    const body = await twitchApi.helixFetch<{ data?: Array<{ user_name?: unknown; user_login?: unknown }>; pagination?: { cursor?: unknown } }>(
      `${ROLE_PATHS[role]}?broadcaster_id=${encodeURIComponent(channelId)}&first=${MEMBER_PAGE}`,
    );
    const rows = Array.isArray(body.data) ? body.data : [];
    const names = rows.map((row) => text(row.user_name) || text(row.user_login)).filter((name) => name !== "");
    // Die letzte VIP-Seite trägt noch einen Zeiger, die letzte Moderatoren-Seite nicht.
    const more = role === "moderator" ? Boolean(body.pagination?.cursor) : rows.length >= MEMBER_PAGE;
    return { names, more };
  },

  /** Werbung starten (nur Kanal-Konto, nur live, Scope channel:edit:commercial). */
  async startCommercial(seconds: number): Promise<TwitchCommercial> {
    const channelId = await ownChannelId();
    const body = await twitchApi.helixFetch<{ data?: Array<{ length?: unknown; message?: unknown; retry_after?: unknown }> }>("channels/commercial", {
      method: "POST",
      body: { broadcaster_id: channelId, length: seconds },
    });
    const first = body.data?.[0];
    return {
      seconds: typeof first?.length === "number" ? first.length : seconds,
      message: text(first?.message),
      retryAfterSec: typeof first?.retry_after === "number" ? first.retry_after : 0,
    };
  },

  /** Nachricht senden und für 20 Minuten anheften (Scopes user:write:chat und moderator:manage:chat_messages). */
  async sendPinnedMessage(message: string): Promise<void> {
    const broadcasterId = await twitchApi.resolveBroadcasterId();
    const { userId } = await twitchApi.validateConnection();
    const body = await twitchApi.helixFetch<{ data?: Array<{ is_sent?: unknown; drop_reason?: { code?: unknown; message?: unknown } | null }> }>("chat/messages", {
      method: "POST",
      body: { broadcaster_id: broadcasterId, sender_id: userId, message, pin: true },
    });
    const first = body.data?.[0];
    if (first?.is_sent !== true) throw new TwitchMessageDroppedError(text(first?.drop_reason?.message) || text(first?.drop_reason?.code));
  },

  /** Die angeheftete Nachricht lösen; wirft, wenn keine angeheftet ist. */
  async unpinMessage(): Promise<void> {
    const query = await moderationQuery();
    const body = await twitchApi.helixFetch<{ data?: Array<{ message_id?: unknown }> }>(`chat/pins?${query}`);
    const messageId = text(body.data?.[0]?.message_id);
    if (messageId === "") throw new TwitchNothingPinnedError();
    await twitchApi.helixFetch<Record<string, unknown>>(`chat/pins?${query}&message_id=${encodeURIComponent(messageId)}`, { method: "DELETE" });
  },

  /** Chat-Nachricht löschen (Moderationsaktion, §12). */
  async deleteChatMessage(messageId: string): Promise<void> {
    const query = await moderationQuery();
    await twitchApi.helixFetch<Record<string, unknown>>(
      `moderation/chat?${query}&message_id=${encodeURIComponent(messageId)}`,
      { method: "DELETE" },
    );
  },

  /** Timeout (Moderationsaktion); Dauer ≥ 1s, Grund gekürzt (Helix-Limit 500). */
  async timeoutUser(userId: string, durationSeconds: number, reason: string): Promise<void> {
    const query = await moderationQuery();
    await twitchApi.helixFetch<Record<string, unknown>>(`moderation/bans?${query}`, {
      method: "POST",
      body: {
        data: {
          duration: Math.max(1, Math.trunc(durationSeconds)),
          reason: reason.slice(0, 500),
          user_id: userId,
        },
      },
    });
  },

  /** Bann (Moderationsaktion). */
  async banUser(userId: string, reason: string): Promise<void> {
    const query = await moderationQuery();
    await twitchApi.helixFetch<Record<string, unknown>>(`moderation/bans?${query}`, {
      method: "POST",
      body: { data: { reason: reason.slice(0, 500), user_id: userId } },
    });
  },

  /**
   * Clip erstellen (`POST clips`). Benötigt Scope `clips:edit`. `editUrl` ist der Bearbeitungslink und bleibt in der
   * App; in Chat und Overlay gehört nur `url`, die öffentliche Ansicht (Audit N1).
   */
  async createClip(): Promise<{ id: string; editUrl: string; url: string }> {
    const broadcasterId = await twitchApi.resolveBroadcasterId();
    const body = await twitchApi.helixFetch<{ data?: Array<{ id?: unknown; edit_url?: unknown }> }>(
      `clips?broadcaster_id=${encodeURIComponent(broadcasterId)}`,
      { method: "POST" },
    );
    const first = body.data?.[0];
    const id = typeof first?.id === "string" ? first.id : "";
    const editUrl = typeof first?.edit_url === "string" ? first.edit_url : "";
    if (!id || !editUrl) throw new Error("Twitch clips endpoint returned no clip URL");
    return { id, editUrl, url: `https://clips.twitch.tv/${encodeURIComponent(id)}` };
  },

  /**
   * Seit wann folgt ein Zuschauer dem Kanal (`GET channels/followers`, Scope moderator:read:followers).
   * `null` = folgt nicht (oder ist der Kanal selbst); Fehler (fehlender Scope, Netz) werden geworfen.
   */
  async getFollowedSince(viewerUserId: string): Promise<number | null> {
    const broadcasterId = await twitchApi.resolveBroadcasterId();
    if (viewerUserId === broadcasterId) return null;
    const body = await twitchApi.helixFetch<{ data?: Array<{ followed_at?: unknown }> }>(
      `channels/followers?broadcaster_id=${encodeURIComponent(broadcasterId)}&user_id=${encodeURIComponent(viewerUserId)}`,
    );
    const followedAt = body.data?.[0]?.followed_at;
    if (typeof followedAt !== "string") return null;
    const ms = Date.parse(followedAt);
    return Number.isFinite(ms) ? ms : null;
  },

  /** Stream-Marker / Kapitel setzen (`POST streams/markers`). */
  async createStreamMarker(description?: string): Promise<{ id: string; positionSeconds: number }> {
    const broadcasterId = await twitchApi.resolveBroadcasterId();
    const trimmed = (description ?? "").trim().slice(0, 140);
    const body = await twitchApi.helixFetch<{ data?: Array<{ id?: unknown; position_seconds?: unknown }> }>(
      "streams/markers",
      {
        method: "POST",
        body: {
          user_id: broadcasterId,
          ...(trimmed !== "" ? { description: trimmed } : {}),
        },
      },
    );
    const first = body.data?.[0];
    const id = typeof first?.id === "string" ? first.id : "";
    const positionSeconds = typeof first?.position_seconds === "number" ? first.position_seconds : 0;
    return { id, positionSeconds };
  },

  /** Ausgehenden Raid starten (`POST raids`). */
  async startRaid(toBroadcasterLogin: string): Promise<void> {
    const fromId = await twitchApi.resolveBroadcasterId();
    const cleanTarget = normalizeChannelName(toBroadcasterLogin);
    if (!cleanTarget) throw new Error("target channel is required");
    const toId = await twitchApi.getUserId(cleanTarget);
    await twitchApi.helixFetch<Record<string, unknown>>(
      `raids?from_broadcaster_id=${encodeURIComponent(fromId)}&to_broadcaster_id=${encodeURIComponent(toId)}`,
      { method: "POST" },
    );
  },

  /** Laufenden ausgehenden Raid abbrechen (`DELETE raids`). */
  async cancelRaid(): Promise<void> {
    const fromId = await twitchApi.resolveBroadcasterId();
    await twitchApi.helixFetch<Record<string, unknown>>(
      `raids?broadcaster_id=${encodeURIComponent(fromId)}`,
      { method: "DELETE" },
    );
  },

  /** Twitch-nativen Shoutout senden (`POST chat/shoutouts`). */
  async sendShoutout(toBroadcasterLogin: string): Promise<void> {
    const cleanTarget = normalizeChannelName(toBroadcasterLogin);
    if (!cleanTarget) throw new Error("target channel is required");
    const fromId = await twitchApi.resolveBroadcasterId();
    const { userId: moderatorId } = await twitchApi.validateConnection();
    const toId = await twitchApi.getUserId(cleanTarget);
    await twitchApi.helixFetch<Record<string, unknown>>(
      `chat/shoutouts?from_broadcaster_id=${encodeURIComponent(fromId)}&to_broadcaster_id=${encodeURIComponent(toId)}&moderator_id=${encodeURIComponent(moderatorId)}`,
      { method: "POST" },
    );
  },

  /** Offizielle Umfrage starten (`POST polls`). Benötigt `channel:manage:polls`. */
  async createPoll(input: { title: string; choices: readonly string[]; durationSeconds: number }): Promise<TwitchPoll> {
    const L = TWITCH_POLL_LIMITS;
    const title = checkLength(input.title, L.title, "poll title");
    const choices = input.choices.map((c) => checkLength(c, L.choiceTitle, "poll option"));
    if (choices.length < L.minChoices || choices.length > L.maxChoices) {
      throw new Error(`a Twitch poll needs ${L.minChoices} to ${L.maxChoices} options`);
    }
    if (!Number.isInteger(input.durationSeconds) || input.durationSeconds < L.minSeconds || input.durationSeconds > L.maxSeconds) {
      throw new Error(`a Twitch poll lasts ${L.minSeconds} to ${L.maxSeconds} seconds`);
    }
    const broadcasterId = await twitchApi.resolveBroadcasterId();
    try {
      const body = await twitchApi.helixFetch<{ data?: unknown }>("polls", {
        method: "POST",
        body: {
          broadcaster_id: broadcasterId,
          title,
          choices: choices.map((c) => ({ title: c })),
          duration: input.durationSeconds,
        },
      });
      return parseTwitchPoll(body);
    } catch (error) {
      throw explainOfficialFailure(error, "channel:manage:polls", false);
    }
  },

  /** Aktuellen Stand einer offiziellen Umfrage lesen (`GET polls`). */
  async getPoll(id: string): Promise<TwitchPoll> {
    const broadcasterId = await twitchApi.resolveBroadcasterId();
    const query = new URLSearchParams({ broadcaster_id: broadcasterId, id });
    try {
      return parseTwitchPoll(await twitchApi.helixFetch<{ data?: unknown }>(`polls?${query.toString()}`));
    } catch (error) {
      throw explainOfficialFailure(error, "channel:manage:polls", false);
    }
  },

  /** Umfrage beenden: `TERMINATED` zeigt die Ergebnisse im Chat, `ARCHIVED` blendet sie aus. */
  async endPoll(id: string, status: "TERMINATED" | "ARCHIVED" = "TERMINATED"): Promise<TwitchPoll> {
    const broadcasterId = await twitchApi.resolveBroadcasterId();
    try {
      const body = await twitchApi.helixFetch<{ data?: unknown }>("polls", {
        method: "PATCH",
        body: { broadcaster_id: broadcasterId, id, status },
      });
      return parseTwitchPoll(body);
    } catch (error) {
      throw explainOfficialFailure(error, "channel:manage:polls", false);
    }
  },

  /** Offizielle Vorhersage starten (`POST predictions`). Benötigt `channel:manage:predictions`. */
  async createPrediction(input: { title: string; outcomes: readonly string[]; windowSeconds: number }): Promise<TwitchPrediction> {
    const L = TWITCH_PREDICTION_LIMITS;
    const title = checkLength(input.title, L.title, "prediction title");
    const outcomes = input.outcomes.map((o) => checkLength(o, L.outcomeTitle, "prediction outcome"));
    if (outcomes.length < L.minOutcomes || outcomes.length > L.maxOutcomes) {
      throw new Error(`a Twitch prediction needs ${L.minOutcomes} to ${L.maxOutcomes} outcomes`);
    }
    if (!Number.isInteger(input.windowSeconds) || input.windowSeconds < L.minSeconds || input.windowSeconds > L.maxSeconds) {
      throw new Error(`a Twitch prediction window lasts ${L.minSeconds} to ${L.maxSeconds} seconds`);
    }
    const broadcasterId = await twitchApi.resolveBroadcasterId();
    try {
      const body = await twitchApi.helixFetch<{ data?: unknown }>("predictions", {
        method: "POST",
        body: {
          broadcaster_id: broadcasterId,
          title,
          outcomes: outcomes.map((o) => ({ title: o })),
          prediction_window: input.windowSeconds,
        },
      });
      return parseTwitchPrediction(body);
    } catch (error) {
      throw explainOfficialFailure(error, "channel:manage:predictions", true);
    }
  },

  /** Aktuellen Stand einer offiziellen Vorhersage lesen (`GET predictions`). */
  async getPrediction(id: string): Promise<TwitchPrediction> {
    const broadcasterId = await twitchApi.resolveBroadcasterId();
    const query = new URLSearchParams({ broadcaster_id: broadcasterId, id });
    try {
      return parseTwitchPrediction(await twitchApi.helixFetch<{ data?: unknown }>(`predictions?${query.toString()}`));
    } catch (error) {
      throw explainOfficialFailure(error, "channel:manage:predictions", true);
    }
  },

  /** Vorhersage sperren, auflösen (mit Gewinner) oder abbrechen (`PATCH predictions`). */
  async updatePrediction(
    id: string,
    change: { status: "LOCKED" | "CANCELED" } | { status: "RESOLVED"; winningOutcomeId: string },
  ): Promise<TwitchPrediction> {
    if (change.status === "RESOLVED" && change.winningOutcomeId.trim() === "") {
      throw new Error("winning outcome must be selected");
    }
    const broadcasterId = await twitchApi.resolveBroadcasterId();
    try {
      const body = await twitchApi.helixFetch<{ data?: unknown }>("predictions", {
        method: "PATCH",
        body: {
          broadcaster_id: broadcasterId,
          id,
          status: change.status,
          ...(change.status === "RESOLVED" ? { winning_outcome_id: change.winningOutcomeId } : {}),
        },
      });
      return parseTwitchPrediction(body);
    } catch (error) {
      throw explainOfficialFailure(error, "channel:manage:predictions", true);
    }
  },

  /** AutoMod-Nachricht freigeben oder ablehnen (`POST moderation/automod/message`). */
  async manageAutoModMessage(msgId: string, action: "ALLOW" | "DENY"): Promise<void> {
    const cleanMsgId = msgId.trim();
    if (!cleanMsgId) throw new Error("AutoMod message id is required");
    const { userId: moderatorId } = await twitchApi.validateConnection();
    await twitchApi.helixFetch<Record<string, unknown>>("moderation/automod/message", {
      method: "POST",
      body: { user_id: moderatorId, msg_id: cleanMsgId, action },
    });
  },

  async getAutoModSettings(): Promise<TwitchAutoModSettings> {
    const query = await moderationQuery();
    const body = await twitchApi.helixFetch<{ data?: unknown }>(`moderation/automod/settings?${query}`);
    return parseAutoModSettings(body);
  },

  async updateAutoModSettings(settings: TwitchAutoModSettings): Promise<TwitchAutoModSettings> {
    const query = await moderationQuery();
    if (query !== moderationParams(settings)) throw new Error("Twitch channel changed. Reload AutoMod settings.");
    // Helix resets omitted category levels to zero and rejects requests with both modes.
    const body = settings.overall === null
      ? Object.fromEntries(AUTOMOD_CATEGORIES.map((key) => [key, settings.categories[key]]))
      : { overall_level: settings.overall };
    if (!Object.values(body).every(isAutoModLevel)) throw new Error("Invalid Twitch AutoMod level");
    return parseAutoModSettings(await twitchApi.helixFetch<{ data?: unknown }>(`moderation/automod/settings?${query}`, {
      method: "PUT",
      body,
    }));
  },

  /** Offene oder gelöste Entbann-Anfragen laden (`GET moderation/unban_requests`). */
  async listUnbanRequests(
    status: "pending" | "approved" | "denied" | "acknowledged" | "canceled" = "pending",
  ): Promise<TwitchUnbanRequest[]> {
    const query = await moderationQuery();
    const body = await twitchApi.helixFetch<{ data?: Array<Record<string, unknown>> }>(
      `moderation/unban_requests?${query}&status=${encodeURIComponent(status)}&first=50`,
    );
    const data = Array.isArray(body.data) ? body.data : [];
    const out: TwitchUnbanRequest[] = [];
    for (const item of data) {
      if (typeof item.id !== "string" || item.id === "") continue;
      const created = typeof item.created_at === "string" ? Date.parse(item.created_at) : NaN;
      out.push({
        id: item.id,
        userId: typeof item.user_id === "string" ? item.user_id : "",
        userName:
          typeof item.user_name === "string" && item.user_name !== ""
            ? item.user_name
            : typeof item.user_login === "string"
              ? item.user_login
              : "",
        text: typeof item.text === "string" ? item.text : "",
        status: typeof item.status === "string" ? item.status : status,
        createdAtMs: Number.isFinite(created) ? created : Date.now(),
        ...(typeof item.resolution_text === "string" && item.resolution_text !== ""
          ? { resolutionText: item.resolution_text }
          : {}),
      });
    }
    return out;
  },

  /** Entbann-Anfrage bearbeiten (`PATCH moderation/unban_requests`). */
  async resolveUnbanRequest(
    requestId: string,
    status: "approved" | "denied",
    resolutionText?: string,
  ): Promise<void> {
    const cleanId = requestId.trim();
    if (!cleanId) throw new Error("unban request id is required");
    const query = await moderationQuery();
    const trimmed = (resolutionText ?? "").trim().slice(0, 500);
    const extra = trimmed !== "" ? `&resolution_text=${encodeURIComponent(trimmed)}` : "";
    const response = await twitchApi.helixFetch<{ data?: Array<{ id?: string; status?: string }> }>(
      `moderation/unban_requests?${query}&unban_request_id=${encodeURIComponent(cleanId)}&status=${encodeURIComponent(status)}${extra}`,
      { method: "PATCH" },
    );
    if (!response.data?.some((item) => item.id === cleanId && item.status === status)) {
      throw new Error("Twitch did not confirm the unban request decision");
    }
  },

  /** Chat-Einstellungen lesen (`GET chat/settings`, mit moderator_id für Slow-/Follower-Werte). */
  async getChatSettings(): Promise<TwitchChatSettings> {
    const query = await moderationQuery();
    const body = await twitchApi.helixFetch<{ data?: Array<Record<string, unknown>> }>(`chat/settings?${query}`);
    return parseChatSettings(Array.isArray(body.data) ? body.data[0] : undefined);
  },

  /** Chat-Einstellungen ändern (`PATCH chat/settings`, Scope moderator:manage:chat_settings). */
  async updateChatSettings(patch: TwitchChatPatch): Promise<TwitchChatSettings> {
    const query = await moderationQuery();
    const payload: Record<string, unknown> = {};
    if (patch.slowMode !== undefined) payload.slow_mode = patch.slowMode;
    if (patch.slowMode && patch.slowModeWaitSec) payload.slow_mode_wait_time = patch.slowModeWaitSec;
    if (patch.followerMode !== undefined) payload.follower_mode = patch.followerMode;
    // 0 ist ein gültiger Wert (jeder Follower); ohne Angabe behält Twitch die bisherige Mindestdauer.
    if (patch.followerMode && patch.followerModeDurationMin !== undefined) payload.follower_mode_duration = patch.followerModeDurationMin;
    if (patch.subscriberMode !== undefined) payload.subscriber_mode = patch.subscriberMode;
    if (patch.emoteMode !== undefined) payload.emote_mode = patch.emoteMode;
    if (patch.uniqueMode !== undefined) payload.unique_chat_mode = patch.uniqueMode;
    const body = await twitchApi.helixFetch<{ data?: Array<Record<string, unknown>> }>(`chat/settings?${query}`, {
      method: "PATCH",
      body: payload,
    });
    return parseChatSettings(Array.isArray(body.data) ? body.data[0] : undefined);
  },

  /** Ankündigung senden (`POST chat/announcements`, Scope moderator:manage:announcements). */
  async sendAnnouncement(message: string, color: TwitchAnnouncementColor): Promise<void> {
    const text = message.trim().slice(0, 500);
    if (!text) throw new Error("announcement message is empty");
    const query = await moderationQuery();
    await twitchApi.helixFetch<Record<string, unknown>>(`chat/announcements?${query}`, {
      method: "POST",
      body: { message: text, color },
    });
  },

  /** Ganzen Chat leeren (`DELETE moderation/chat` ohne message_id). */
  async clearChat(): Promise<void> {
    const query = await moderationQuery();
    await twitchApi.helixFetch<Record<string, unknown>>(`moderation/chat?${query}`, { method: "DELETE" });
  },

  /** Shield-Mode-Status abfragen (`GET moderation/shield_mode`). */
  async getShieldModeStatus(): Promise<{
    isActive: boolean;
    startedAtMs?: number;
    moderatorUserName?: string;
  }> {
    const query = await moderationQuery();
    const body = await twitchApi.helixFetch<{ data?: Array<Record<string, unknown>> }>(
      `moderation/shield_mode?${query}`,
    );
    const first = Array.isArray(body.data) ? body.data[0] : undefined;
    if (!first) return { isActive: false };
    const started = typeof first.last_activated_at === "string" ? Date.parse(first.last_activated_at) : NaN;
    return {
      isActive: first.is_active === true,
      ...(Number.isFinite(started) ? { startedAtMs: started } : {}),
      ...(typeof first.moderator_name === "string" && first.moderator_name !== ""
        ? { moderatorUserName: first.moderator_name }
        : {}),
    };
  },

  /** Shield-Mode umschalten (`PUT moderation/shield_mode`). */
  async updateShieldMode(isActive: boolean): Promise<{
    isActive: boolean;
    moderatorUserName?: string;
  }> {
    const query = await moderationQuery();
    const body = await twitchApi.helixFetch<{ data?: Array<Record<string, unknown>> }>(
      `moderation/shield_mode?${query}`,
      { method: "PUT", body: { is_active: isActive } },
    );
    const first = Array.isArray(body.data) ? body.data[0] : undefined;
    return {
      isActive: first ? first.is_active === true : isActive,
      ...(typeof first?.moderator_name === "string" && first.moderator_name !== ""
        ? { moderatorUserName: first.moderator_name }
        : {}),
    };
  },

  /** Kanaltitel & Kategorie laden (`GET channels`). */
  async getChannelInfo(): Promise<TwitchChannelInfo> {
    const broadcasterId = await twitchApi.resolveBroadcasterId();
    const body = await twitchApi.helixFetch<{ data?: Array<Record<string, unknown>> }>(
      `channels?broadcaster_id=${encodeURIComponent(broadcasterId)}`,
    );
    const first = Array.isArray(body.data) ? body.data[0] : undefined;
    return {
      title: typeof first?.title === "string" ? first.title : "",
      gameId: typeof first?.game_id === "string" ? first.game_id : "",
      gameName: typeof first?.game_name === "string" ? first.game_name : "",
      tags: Array.isArray(first?.tags) ? first.tags.filter((tag): tag is string => typeof tag === "string") : [],
    };
  },

  /** Fremden Kanal für die Raid-Vorschau laden (`GET users?login` + `GET channels`). */
  async getChannelByLogin(login: string): Promise<{ login: string; displayName: string; title: string; gameName: string; profileImageUrl: string }> {
    const clean = login.trim().replace(/^@/, "").toLowerCase();
    if (!clean) throw new Error("channel login is required");
    const users = await twitchApi.helixFetch<{ data?: Array<Record<string, unknown>> }>(
      `users?login=${encodeURIComponent(clean)}`,
    );
    const user = Array.isArray(users.data) ? users.data[0] : undefined;
    if (!user || typeof user.id !== "string") throw new Error(`Twitch channel "${clean}" not found`);
    const channels = await twitchApi.helixFetch<{ data?: Array<Record<string, unknown>> }>(
      `channels?broadcaster_id=${encodeURIComponent(user.id)}`,
    );
    const channel = Array.isArray(channels.data) ? channels.data[0] : undefined;
    return {
      login: clean,
      displayName: typeof user.display_name === "string" ? user.display_name : clean,
      title: typeof channel?.title === "string" ? channel.title : "",
      gameName: typeof channel?.game_name === "string" ? channel.game_name : "",
      profileImageUrl: typeof user.profile_image_url === "string" ? user.profile_image_url : "",
    };
  },

  /** Spiel-/Kategorie-ID suchen (`GET search/categories`). */
  async searchCategories(query: string): Promise<TwitchCategory[]> {
    const clean = query.trim();
    if (!clean) return [];
    const body = await twitchApi.helixFetch<{ data?: Array<Record<string, unknown>> }>(
      `search/categories?query=${encodeURIComponent(clean)}&first=10`,
    );
    const data = Array.isArray(body.data) ? body.data : [];
    return data
      .filter((c): c is Record<string, unknown> => typeof c.id === "string" && typeof c.name === "string")
      .map((c) => ({ id: c.id as string, name: c.name as string }));
  },

  /** Streamtitel und/oder Spiel setzen (`PATCH channels`). */
  async updateChannelInfo(input: { title?: string; gameId?: string; tags?: string[] }): Promise<void> {
    const broadcasterId = await twitchApi.resolveBroadcasterId();
    const body: Record<string, string | string[]> = {};
    if (input.title !== undefined) body.title = input.title.trim().slice(0, 140);
    if (input.gameId !== undefined && input.gameId.trim() !== "") body.game_id = input.gameId.trim();
    if (input.tags !== undefined) body.tags = input.tags.filter(isValidTwitchTag).slice(0, TWITCH_MAX_TAGS);
    if (Object.keys(body).length === 0) {
      throw new Error("channel update requires title or category");
    }
    await twitchApi.helixFetch<Record<string, unknown>>(
      `channels?broadcaster_id=${encodeURIComponent(broadcasterId)}`,
      { method: "PATCH", body },
    );
  },
};
