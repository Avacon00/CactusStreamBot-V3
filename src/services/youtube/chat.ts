/** Reads YouTube live chat and releases the session when a broadcast ends. */
import type { ConnectionState, NormalizedChatMessage } from "@cactus/contracts";
import { settingsRepo } from "@/services/database";
import { isIpcCallError } from "@/services/ipc";
import { useChatStore } from "@/stores/useChatStore";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { youtubeAuth } from "./auth";
import { normalizeYoutubeMessage, type YoutubeLiveChatMessageDto } from "./normalize";

const API_BASE = "https://www.googleapis.com/youtube/v3";
const DEDUPE_LIMIT = 2000;
const MIN_POLL_MS = 1000;
const RETRY_MS = 15_000;
const REQUEST_TIMEOUT_MS = 20_000;

let session: AbortController | null = null;
let manuallyStopped = false;
let waitingForVault = false;

function setState(state: ConnectionState, detail?: string): void {
  useConnectionStore.getState().setYoutube("chat", state, detail);
}

class ChatFailure extends Error {
  constructor(readonly state: ConnectionState, message: string) {
    super(message);
  }
}

class RetryableChatFailure extends Error {}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    function abort(): void {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}

function errorReason(body: unknown): string {
  const error = (body as { error?: { errors?: Array<{ reason?: string }> } } | null)?.error;
  return error?.errors?.[0]?.reason ?? "";
}

async function googleGet(url: string, token: string, signal: AbortSignal): Promise<Response> {
  try {
    return await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
  } catch {
    signal.throwIfAborted();
    throw new RetryableChatFailure("YouTube network request failed");
  }
}

async function request<T>(path: string, signal: AbortSignal): Promise<T> {
  const url = `${API_BASE}/${path}`;
  let token = await youtubeAuth.getValidAccessToken();
  signal.throwIfAborted();
  if (!token) throw new ChatFailure("not-configured", "no YouTube access token — authenticate under Settings → Accounts");

  let response = await googleGet(url, token, signal);
  signal.throwIfAborted();
  if (response.status === 401) {
    token = await youtubeAuth.refreshAccessToken();
    signal.throwIfAborted();
    response = await googleGet(url, token, signal);
  }
  const body: unknown = await response.json().catch(() => null);
  signal.throwIfAborted();
  if (response.ok) {
    if (typeof body !== "object" || body === null) throw new RetryableChatFailure("invalid YouTube response");
    return body as T;
  }

  const reason = errorReason(body);
  switch (reason) {
    case "liveChatEnded":
    case "liveChatNotFound":
    case "liveChatDisabled":
      throw new ChatFailure("disconnected", reason);
    case "quotaExceeded":
    case "dailyLimitExceeded":
      throw new ChatFailure("error", "YouTube quota exceeded — chat polling stopped");
    case "rateLimitExceeded":
    case "userRateLimitExceeded":
      throw new RetryableChatFailure(`YouTube request rate limited (HTTP ${response.status})`);
  }
  if (response.status === 429 || response.status >= 500) {
    throw new RetryableChatFailure(`YouTube request failed (HTTP ${response.status})`);
  }
  if (response.status === 401) throw new ChatFailure("error", "YouTube authorization expired — re-authenticate");
  throw new ChatFailure("error", `YouTube request failed (HTTP ${response.status}${reason ? `, ${reason}` : ""})`);
}

async function resolveLiveChatId(signal: AbortSignal): Promise<string> {
  const response = await request<{ items?: Array<{ snippet?: { liveChatId?: string } }> }>(
    "liveBroadcasts?broadcastStatus=active&part=snippet", signal,
  );
  const id = response.items?.find((item) => item?.snippet?.liveChatId)?.snippet?.liveChatId;
  if (!id) {
    const detail = response.items?.length ? "live broadcast without chat ID" : "no active live broadcast";
    throw new ChatFailure("disconnected", detail);
  }
  return id;
}

interface ChatPage {
  items?: YoutubeLiveChatMessageDto[];
  nextPageToken?: string;
  pollingIntervalMillis?: number;
  offlineAt?: string;
}

async function pollChat(liveChatId: string, channelId: string, signal: AbortSignal): Promise<void> {
  const seen = new Set<string>();
  const path = `liveChat/messages?liveChatId=${encodeURIComponent(liveChatId)}&part=snippet,authorDetails`;
  let pageToken = "";
  let pollMs = MIN_POLL_MS;
  let delay = 0;

  for (;;) {
    await wait(delay, signal);
    let page: ChatPage;
    try {
      const cursor = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
      page = await request<ChatPage>(`${path}${cursor}`, signal);
    } catch (err) {
      if (!(err instanceof RetryableChatFailure)) throw err;
      signal.throwIfAborted();
      setState("reconnecting", err.message);
      delay = Math.max(pollMs, RETRY_MS);
      continue;
    }
    signal.throwIfAborted();
    if (typeof page.nextPageToken === "string") pageToken = page.nextPageToken;
    const interval = page.pollingIntervalMillis;
    if (typeof interval === "number" && Number.isFinite(interval) && interval > 0) {
      pollMs = Math.max(interval, MIN_POLL_MS);
    }
    const messages: NormalizedChatMessage[] = [];
    for (const item of Array.isArray(page.items) ? page.items : []) {
      const message = normalizeYoutubeMessage(item, channelId);
      if (!message || seen.has(message.messageId)) continue;
      if (seen.size >= DEDUPE_LIMIT) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      seen.add(message.messageId);
      messages.push(message);
    }
    if (messages.length) useChatStore.getState().pushBatch(messages);
    if (page.offlineAt) throw new ChatFailure("disconnected", "live broadcast ended");
    setState("connected", "live chat");
    delay = pollMs;
  }
}

function finish(controller: AbortController, err: unknown): void {
  if (session !== controller) return;
  session = null;
  controller.abort();
  waitingForVault = isIpcCallError(err) && err.kind === "locked";
  const detail = err instanceof Error ? err.message : String(err);
  const state = err instanceof ChatFailure ? err.state : err instanceof RetryableChatFailure ? "disconnected" : "error";
  setState(state, detail);
}

export const youtubeChat = {
  async checkChannel(channelId: string, signal: AbortSignal): Promise<boolean> {
    const channel = channelId.trim();
    const params = new URLSearchParams(channel ? { part: "id", id: channel } : { part: "id", mine: "true" });
    const result = await request<{ items?: Array<{ id?: unknown }> }>("channels?" + params, signal);
    return Array.isArray(result.items) && result.items.some((item) => typeof item?.id === "string" && (!channel || item.id === channel));
  },

  async start(): Promise<void> {
    session?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    session = controller;
    manuallyStopped = false;
    waitingForVault = false;
    setState("checking", "resolving live broadcast");
    try {
      const all = await settingsRepo.getAll();
      signal.throwIfAborted();
      const channelId = typeof all["youtube.channelId"] === "string" ? all["youtube.channelId"] : "";
      const liveChatId = await resolveLiveChatId(signal);
      signal.throwIfAborted();
      setState("connected", "live chat");
      void pollChat(liveChatId, channelId, signal).catch((err) => finish(controller, err));
    } catch (err) {
      finish(controller, err);
      throw err;
    }
  },

  stop(): void {
    manuallyStopped = true;
    session?.abort();
    session = null;
    setState("disconnected", "stopped");
  },

  isRunning(): boolean {
    return session !== null;
  },

  isWaitingForVault(): boolean {
    return waitingForVault;
  },

  wasManuallyStopped(): boolean {
    return manuallyStopped;
  },
};
