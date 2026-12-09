import { beforeEach, describe, expect, it, vi } from "vitest";

const { auth } = vi.hoisted(() => {
  class TwitchTokenRejected extends Error {}
  return {
    auth: {
      TwitchTokenRejected,
      getValidAccessToken: vi.fn<() => Promise<string | null>>(),
      loadConfig: vi.fn(async () => ({ clientId: "client", channelName: "streamer", enabled: true })),
      tokenSource: vi.fn(async () => "twitchtokengenerator" as const),
      hasRefreshToken: vi.fn(async () => true),
      validateAccessToken: vi.fn<(token: string) => Promise<{ expiresInSec: number }>>(),
      refreshAccessToken: vi.fn<() => Promise<string>>(),
    },
  };
});
vi.mock("@/services/twitch/auth", () => ({
  TwitchTokenRejected: auth.TwitchTokenRejected,
  twitchAuth: auth,
}));

import { useTwitchTokenStore } from "@/stores/useTwitchTokenStore";
import { IpcCallError } from "@/services/ipc";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { checkTwitchTokenNow, startTwitchTokenWatch } from "./use-twitch-token";

const NOW = Date.UTC(2026, 10, 16, 20, 0, 0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  for (const fn of [auth.getValidAccessToken, auth.validateAccessToken, auth.refreshAccessToken]) fn.mockReset();
  auth.hasRefreshToken.mockResolvedValue(true);
  useTwitchTokenStore.setState({ status: "unknown", expiresAtMs: null, error: null, source: null, hasRefreshToken: false });
});

describe("Twitch-Token-Wächter", () => {
  it("meldet die Restlaufzeit und erneuert bei viel Restzeit nicht", async () => {
    auth.getValidAccessToken.mockResolvedValue("acc");
    auth.validateAccessToken.mockResolvedValue({ expiresInSec: 3 * 3600 });
    await checkTwitchTokenNow();
    const s = useTwitchTokenStore.getState();
    expect(s.status).toBe("ok");
    expect(s.expiresAtMs).toBe(NOW + 3 * 3600 * 1000);
    expect(s.source).toBe("twitchtokengenerator");
    expect(auth.refreshAccessToken).not.toHaveBeenCalled();
  });

  it("erneuert vorsorglich kurz vor Ablauf und zeigt die neue Laufzeit", async () => {
    auth.getValidAccessToken.mockResolvedValue("acc");
    auth.validateAccessToken.mockResolvedValueOnce({ expiresInSec: 10 * 60 }).mockResolvedValueOnce({ expiresInSec: 4 * 3600 });
    auth.refreshAccessToken.mockResolvedValue("fresh");
    await checkTwitchTokenNow();
    expect(auth.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(auth.validateAccessToken).toHaveBeenLastCalledWith("fresh", "client");
    expect(useTwitchTokenStore.getState()).toMatchObject({ status: "ok", expiresAtMs: NOW + 4 * 3600 * 1000 });
  });

  it("abgelaufenes Token: ein Refresh-Versuch rettet die Verbindung", async () => {
    auth.getValidAccessToken.mockResolvedValue("acc");
    auth.validateAccessToken
      .mockRejectedValueOnce(new auth.TwitchTokenRejected("Twitch access token is invalid"))
      .mockResolvedValueOnce({ expiresInSec: 4 * 3600 });
    auth.refreshAccessToken.mockResolvedValue("fresh");
    await checkTwitchTokenNow();
    expect(useTwitchTokenStore.getState().status).toBe("ok");
  });

  it("scheitert die Erneuerung, bleibt die Ablaufzeit stehen und der Grund sichtbar", async () => {
    auth.getValidAccessToken.mockResolvedValue("acc");
    auth.validateAccessToken.mockResolvedValue({ expiresInSec: 10 * 60 });
    auth.refreshAccessToken.mockRejectedValue(new Error("twitchtokengenerator refresh failed (HTTP 502)"));
    await checkTwitchTokenNow();
    expect(useTwitchTokenStore.getState()).toMatchObject({
      status: "error",
      expiresAtMs: NOW + 10 * 60 * 1000,
      error: "twitchtokengenerator refresh failed (HTTP 502)",
    });
  });

  it("ohne Token: Zustand none, keine Anfrage an Twitch", async () => {
    auth.getValidAccessToken.mockResolvedValue(null);
    await checkTwitchTokenNow();
    expect(useTwitchTokenStore.getState().status).toBe("none");
    expect(auth.validateAccessToken).not.toHaveBeenCalled();
  });

  it("parallele Prüfungen teilen sich einen Lauf (kein doppelter Refresh)", async () => {
    auth.getValidAccessToken.mockResolvedValue("acc");
    auth.validateAccessToken.mockResolvedValue({ expiresInSec: 5 * 60 });
    auth.refreshAccessToken.mockResolvedValue("fresh");
    await Promise.all([checkTwitchTokenNow(), checkTwitchTokenNow()]);
    expect(auth.refreshAccessToken).toHaveBeenCalledTimes(1);
  });
});

describe("nach dem Entsperren (Live-Probe 08.12.2026)", () => {
  it("meldet bei gesperrtem Tresor keinen Fehler und prüft, sobald Twitch verbunden ist", async () => {
    useConnectionStore.getState().resetAll();
    auth.getValidAccessToken.mockRejectedValueOnce(new IpcCallError("locked", "app security is locked", false));
    const stop = startTwitchTokenWatch();
    await vi.advanceTimersByTimeAsync(0);
    expect(useTwitchTokenStore.getState()).toMatchObject({ status: "unknown", error: null });

    auth.getValidAccessToken.mockResolvedValue("acc");
    auth.validateAccessToken.mockResolvedValue({ expiresInSec: 3 * 3600 });
    useConnectionStore.getState().setTwitchIdentity("streamer", "streamer");
    await vi.advanceTimersByTimeAsync(0);
    expect(useTwitchTokenStore.getState().status).toBe("ok");
    stop();
  });
});
