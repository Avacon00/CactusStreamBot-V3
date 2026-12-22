import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SettingsValue } from "@cactus/contracts";
import { IpcCallError } from "@/services/ipc";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { twitchApi } from "./api";
import { twitchAuth } from "./auth";
import { twitchConnection } from "./connection";

const { settings, secrets, startEvents, stopEvents, getAll, setMany, decryptSecret } = vi.hoisted(() => {
  const settings = new Map<string, unknown>();
  const secrets = new Map<string, string>();
  return {
    settings, secrets, startEvents: vi.fn(), stopEvents: vi.fn(),
    decryptSecret: vi.fn<(key: string) => Promise<string | null>>(),
    getAll: vi.fn(async () => Object.fromEntries(settings)),
    setMany: vi.fn(async (entries: Array<[string, SettingsValue]>) => {
      for (const [key, value] of entries) settings.set(key, value);
    }),
  };
});
vi.mock("@/services/database", () => ({ settingsRepo: { getAll, setMany } }));
vi.mock("@/services/security", () => ({
  securityService: {
    decryptSecret,
    encryptSecret: async (key: string, value: string) => { secrets.set(key, value); },
  },
}));
vi.mock("./eventsub", () => ({
  twitchEventSub: { onState: vi.fn(), onEvent: vi.fn(), start: startEvents, stop: stopEvents },
}));

class IrcSocket {
  static sockets: IrcSocket[] = [];
  static OPEN = 1;
  readyState = IrcSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  send = vi.fn();
  close = vi.fn();
  constructor() { IrcSocket.sockets.push(this); }
}

const request = vi.fn<typeof fetch>();
const identity = { client_id: "client", login: "token_owner", user_id: "owner-id" };
const hour = 3_600_000;

beforeEach(() => {
  vi.useFakeTimers();
  request.mockReset();
  settings.clear();
  settings.set("twitch.clientId", "client");
  secrets.clear();
  decryptSecret.mockReset().mockImplementation(async (key) => secrets.get(key) ?? null);
  secrets.set("twitch.accessToken", "original");
  secrets.set("twitch.refreshToken", "refresh");
  startEvents.mockClear();
  stopEvents.mockClear();
  setMany.mockClear();
  IrcSocket.sockets = [];
  useConnectionStore.getState().resetAll();
  vi.stubGlobal("WebSocket", IrcSocket);
  vi.stubGlobal("fetch", request);
});

afterEach(() => {
  twitchConnection.stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("übernimmt den Reset-Zeitpunkt aus dem HTTP-429-Header in Millisekunden", async () => {
  request.mockResolvedValueOnce(new Response("Rate limit", {
    status: 429, headers: { "Ratelimit-Reset": "1800000000" },
  }));
  await expect(twitchApi.helixFetch("eventsub/subscriptions", { method: "POST" }))
    .rejects.toMatchObject({ status: 429, rateLimitResetMs: 1800000000000 });
  expect(request).toHaveBeenCalledOnce();
});

it("Twitch-Gerätecode überträgt Scopes und liest das Profil mit der richtigen Client-ID", async () => {
  request.mockResolvedValueOnce(Response.json({
    device_code: "device", user_code: "code", verification_uri: "https://www.twitch.tv/activate", interval: 1,
  })).mockResolvedValueOnce(Response.json({ access_token: "authorized", refresh_token: "renew", scope: ["chat:read"] }))
    .mockResolvedValueOnce(Response.json({ data: [{ login: "token_owner", id: "owner-id" }] }));
  const session = await twitchAuth.beginDeviceFlow(" client ");
  const polling = session.poll();
  await vi.advanceTimersByTimeAsync(1000);

  expect(await polling).toEqual({ status: "success", channelName: "token_owner", channelId: "owner-id" });
  const deviceParams = request.mock.calls[0]?.[1]?.body as URLSearchParams;
  const tokenParams = request.mock.calls[1]?.[1]?.body as URLSearchParams;
  expect(tokenParams.get("scopes")?.split(" ")).toContain("chat:read");
  expect(tokenParams.get("scopes")).toBe(deviceParams.get("scopes"));
  expect(new Headers(request.mock.calls[2]?.[1]?.headers).get("Client-Id")).toBe("client");
  expect(settings.get("twitch.channelName")).toBe("token_owner");
  expect(secrets.get("twitch.accessToken")).toBe("authorized");
});

it("der Twitch-Test bestätigt die Client-ID ohne Anmeldung und prüft den Zielkanal mit einem Konto", async () => {
  const signal = new AbortController().signal;
  request.mockResolvedValueOnce(Response.json({
    device_code: "device", user_code: "code", verification_uri: "https://www.twitch.tv/activate",
  }));
  await expect(twitchApi.checkSetup("client", "target", false, signal)).resolves.toBe("client");
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]?.[0]).toBe("https://id.twitch.tv/oauth2/device");
  expect(setMany).not.toHaveBeenCalled();
  expect(decryptSecret).not.toHaveBeenCalled();

  request.mockResolvedValueOnce(Response.json(identity))
    .mockResolvedValueOnce(Response.json({ data: [{ id: "target-id" }] }));
  await expect(twitchApi.checkSetup("client", "#TARGET", true, signal)).resolves.toBe("channel");
  expect(request.mock.calls[2]?.[0]).toBe("https://api.twitch.tv/helix/users?login=target");
  expect(new Headers(request.mock.calls[2]?.[1]?.headers).get("Authorization")).toBe("Bearer original");
  expect(IrcSocket.sockets).toHaveLength(0);
});

it("Twitch nutzt Konto-Login für IRC und die Broadcaster-ID des gewählten Kanals", async () => {
  settings.set("twitch.channelName", "#Target");
  settings.set("twitch.channelId", "stale-id");
  request.mockResolvedValueOnce(Response.json(identity))
    .mockResolvedValueOnce(Response.json({ data: [{ id: "target-id" }] }));

  await twitchConnection.start();

  IrcSocket.sockets[0]?.onopen?.();
  expect(IrcSocket.sockets[0]?.send.mock.calls.map(([message]) => message)).toEqual([
    "CAP REQ :twitch.tv/tags twitch.tv/commands", "PASS oauth:original", "NICK token_owner", "JOIN #target",
  ]);
  expect(startEvents).toHaveBeenCalledExactlyOnceWith({ broadcasterUserId: "target-id" });
  expect(request.mock.calls[1]?.[0]).toBe("https://api.twitch.tv/helix/users?login=target");
  expect(useConnectionStore.getState().twitch.api).toMatchObject({ state: "connected", detail: "token_owner" });
});

it("stündliche Twitch-Validierung erneuert den Token und beendet eine widerrufene Sitzung", async () => {
  const unauthorized = () => new Response(null, { status: 401 });
  request.mockResolvedValueOnce(Response.json(identity))
    .mockResolvedValueOnce(unauthorized())
    .mockResolvedValueOnce(Response.json({ access_token: "rotated", refresh_token: "refresh-2" }))
    .mockResolvedValueOnce(Response.json(identity))
    .mockResolvedValueOnce(unauthorized())
    .mockResolvedValueOnce(new Response(null, { status: 400 }));
  await twitchConnection.start();
  await vi.advanceTimersByTimeAsync(hour - 1);
  expect(request).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(1);
  expect(IrcSocket.sockets).toHaveLength(2);
  expect(IrcSocket.sockets[0]?.close).toHaveBeenCalledOnce();
  IrcSocket.sockets[1]?.onopen?.();
  expect(IrcSocket.sockets[1]?.send).toHaveBeenCalledWith("PASS oauth:rotated");
  expect(secrets.get("twitch.refreshToken")).toBe("refresh-2");
  expect(useConnectionStore.getState().twitch.api.state).toBe("connected");

  await vi.advanceTimersByTimeAsync(hour);
  expect(IrcSocket.sockets[1]?.close).toHaveBeenCalledOnce();
  expect(stopEvents).toHaveBeenCalledTimes(2);
  expect(twitchConnection.isRunning()).toBe(false);
  expect(useConnectionStore.getState().twitch.api.state).toBe("error");
  await vi.advanceTimersByTimeAsync(hour);
  expect(request).toHaveBeenCalledTimes(6);
});

it("Twitch startet nach Vault-Freigabe und respektiert manuelles Trennen", async () => {
  decryptSecret.mockRejectedValueOnce(new IpcCallError("locked", "app security is locked", false));
  request.mockResolvedValueOnce(Response.json(identity));
  await twitchConnection.start();
  expect(request).not.toHaveBeenCalled();
  expect(twitchConnection.isRunning()).toBe(false);
  expect(useConnectionStore.getState().twitch.api.state).toBe("error");

  await twitchConnection.retryAfterUnlock();
  expect(startEvents).toHaveBeenCalledExactlyOnceWith({ broadcasterUserId: "owner-id" });
  expect(IrcSocket.sockets).toHaveLength(1);
  twitchConnection.stop();
  await twitchConnection.retryAfterUnlock();
  expect(request).toHaveBeenCalledTimes(1);
  expect(useConnectionStore.getState().twitch.api.detail).toBe("stopped");
});

const rejectLogin = (socket: IrcSocket | undefined) =>
  socket?.onmessage?.({ data: ":tmi.twitch.tv NOTICE * :Login authentication failed\r\n" } as MessageEvent);

it("lehnt der Chat das Token ab, wird es erneuert und der Chat genau einmal neu angemeldet", async () => {
  request.mockResolvedValueOnce(Response.json(identity))
    .mockResolvedValueOnce(Response.json({ access_token: "rotated", refresh_token: "refresh-2" }))
    .mockResolvedValueOnce(Response.json(identity));
  await twitchConnection.start();

  rejectLogin(IrcSocket.sockets[0]);
  await vi.advanceTimersByTimeAsync(0);

  expect(IrcSocket.sockets).toHaveLength(2);
  IrcSocket.sockets[1]?.onopen?.();
  expect(IrcSocket.sockets[1]?.send).toHaveBeenCalledWith("PASS oauth:rotated");

  // Auch das neue Token abgelehnt: kein Kreislauf, der Fehler bleibt sichtbar.
  rejectLogin(IrcSocket.sockets[1]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(IrcSocket.sockets).toHaveLength(2);
  expect(request).toHaveBeenCalledTimes(3);
  expect(useConnectionStore.getState().twitch.chat.state).toBe("error");
});

it("wurde das Token schon anderswo erneuert, nutzt der Chat es ohne zweite Erneuerung", async () => {
  request.mockResolvedValueOnce(Response.json(identity)).mockResolvedValueOnce(Response.json(identity));
  await twitchConnection.start();
  secrets.set("twitch.accessToken", "rotated-elsewhere");

  rejectLogin(IrcSocket.sockets[0]);
  await vi.advanceTimersByTimeAsync(0);

  IrcSocket.sockets[1]?.onopen?.();
  expect(IrcSocket.sockets[1]?.send).toHaveBeenCalledWith("PASS oauth:rotated-elsewhere");
  expect(request).toHaveBeenCalledTimes(2);
});
