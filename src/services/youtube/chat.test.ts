// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { getAll, getToken, refresh, invoke } = vi.hoisted(() => ({
  getAll: vi.fn(), getToken: vi.fn(), refresh: vi.fn(), invoke: vi.fn(),
}));
vi.mock("@/services/database", () => ({ settingsRepo: { getAll } }));
vi.mock("./auth", () => ({ youtubeAuth: { getValidAccessToken: getToken, refreshAccessToken: refresh } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
// YouTube ist derzeit gesperrt; diese Tests sichern den Betrieb nach der Freischaltung.
vi.mock("@/lib/platform-locks", () => ({ isPlatformLocked: () => false }));

const request = vi.fn<typeof fetch>();
let youtubeChat: typeof import("./chat")["youtubeChat"];
let useYoutubeRuntime: typeof import("@/hooks/use-youtube")["useYoutubeRuntime"];
let useConnectionStore: typeof import("@/stores/useConnectionStore")["useConnectionStore"];
let securityService: typeof import("@/services/security")["securityService"];
let IpcCallError: typeof import("@/services/ipc")["IpcCallError"];

function broadcast(id: string): Response {
  return Response.json({ items: [{ snippet: { liveChatId: id } }] });
}

function errorResponse(status: number, reason: string): Response {
  return Response.json({ error: { errors: [{ reason }] } }, { status });
}

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  request.mockReset();
  vi.stubGlobal("fetch", request);
  getAll.mockReset().mockResolvedValue({ "youtube.enabled": true });
  getToken.mockReset().mockResolvedValue("access");
  refresh.mockReset().mockResolvedValue("renewed");
  invoke.mockReset().mockResolvedValue({ enabled: true, locked: false });
  ({ youtubeChat } = await import("./chat"));
  ({ useYoutubeRuntime } = await import("@/hooks/use-youtube"));
  ({ useConnectionStore } = await import("@/stores/useConnectionStore"));
  ({ securityService } = await import("@/services/security"));
  ({ IpcCallError } = await import("@/services/ipc"));
});

afterEach(() => {
  cleanup();
  youtubeChat.stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("der YouTube-Test liest den ausgewählten Kanal oder das eigene Konto unabhängig vom Live-Chat", async () => {
  request.mockResolvedValueOnce(Response.json({ items: [{ id: "UCfixture" }] }))
    .mockResolvedValueOnce(Response.json({ items: [] }));
  const signal = new AbortController().signal;
  await expect(youtubeChat.checkChannel("UCfixture", signal)).resolves.toBe(true);
  await expect(youtubeChat.checkChannel("", signal)).resolves.toBe(false);
  expect(request.mock.calls[0]?.[0]).toBe("https://www.googleapis.com/youtube/v3/channels?part=id&id=UCfixture");
  expect(request.mock.calls[1]?.[0]).toBe("https://www.googleapis.com/youtube/v3/channels?part=id&mine=true");
  expect(youtubeChat.isRunning()).toBe(false);
});

it("YouTube gibt die beendete Chat-ID frei und findet den nächsten Broadcast", async () => {
  request.mockResolvedValueOnce(broadcast("first"))
    .mockResolvedValueOnce(errorResponse(403, "liveChatEnded"))
    .mockResolvedValueOnce(broadcast("next"))
    .mockResolvedValueOnce(Response.json({ items: [], pollingIntervalMillis: 40_000 }));
  renderHook(() => useYoutubeRuntime(true));
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(youtubeChat.isRunning()).toBe(false);
  expect(useConnectionStore.getState().youtube.chat).toMatchObject({ state: "disconnected", detail: "liveChatEnded" });
  expect(request.mock.calls[1]?.[0]).toContain("liveChatId=first");

  await act(() => vi.advanceTimersByTimeAsync(119_998));
  expect(request).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(2));
  expect(request.mock.calls[2]?.[0]).toContain("liveBroadcasts?");
  expect(request.mock.calls[3]?.[0]).toContain("liveChatId=next");
  expect(useConnectionStore.getState().youtube.chat.state).toBe("connected");
  await act(() => vi.advanceTimersByTimeAsync(39_998));
  expect(request).toHaveBeenCalledTimes(4);
});

it("YouTube probiert den erneuerten Token einmal und stoppt bei erschöpfter Quota", async () => {
  request.mockResolvedValueOnce(errorResponse(401, "authError"))
    .mockResolvedValueOnce(broadcast("active"))
    .mockResolvedValueOnce(errorResponse(403, "quotaExceeded"));
  renderHook(() => useYoutubeRuntime(true));
  await act(() => vi.advanceTimersByTimeAsync(1));

  expect(refresh).toHaveBeenCalledTimes(1);
  expect(new Headers(request.mock.calls[1]?.[1]?.headers).get("Authorization")).toBe("Bearer renewed");
  expect(youtubeChat.isRunning()).toBe(false);
  expect(useConnectionStore.getState().youtube.chat).toMatchObject({ state: "error", detail: expect.stringContaining("quota") });
  await act(() => vi.advanceTimersByTimeAsync(240_000));
  expect(request).toHaveBeenCalledTimes(3);
});

it("Vault-Entsperren startet wartenden YouTube-Chat und respektiert manuelles Stoppen", async () => {
  getToken.mockRejectedValueOnce(new IpcCallError("locked", "app security is locked", false));
  request.mockResolvedValueOnce(broadcast("after-unlock"))
    .mockResolvedValueOnce(Response.json({ items: [] }));
  renderHook(() => useYoutubeRuntime(true));
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(useConnectionStore.getState().youtube.chat.state).toBe("error");
  expect(request).not.toHaveBeenCalled();

  await act(async () => { await securityService.unlock("fixture-password"); });
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(request.mock.calls[1]?.[0]).toContain("liveChatId=after-unlock");
  expect(youtubeChat.isRunning()).toBe(true);
  const signal = request.mock.calls[1]?.[1]?.signal;

  youtubeChat.stop();
  await act(async () => { await securityService.unlock("fixture-password"); });
  await act(() => vi.advanceTimersByTimeAsync(240_000));
  expect(signal?.aborted).toBe(true);
  expect(request).toHaveBeenCalledTimes(2);
  expect(useConnectionStore.getState().youtube.chat.detail).toBe("stopped");
});
