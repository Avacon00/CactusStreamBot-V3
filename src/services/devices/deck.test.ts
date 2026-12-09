import { describe, it, expect, vi } from "vitest";
vi.mock("@/services/twitch/api", () => ({ twitchApi: { createClip: vi.fn().mockResolvedValue({ id: "clip-1" }), createStreamMarker: vi.fn(), sendShoutout: vi.fn() } }));
vi.mock("@/services/obs/client", () => ({ obsClient: { setCurrentScene: vi.fn(), isConnected: () => false } }));
vi.mock("@/services/soundboard", () => ({ soundboardService: { play: vi.fn() } }));
vi.mock("@/services/database/repositories/sounds", () => ({ soundsRepo: { get: vi.fn().mockResolvedValue(null), list: vi.fn().mockResolvedValue([]) } }));
vi.mock("@/services/database/repositories/actions", () => ({ actionsRepo: { list: vi.fn().mockResolvedValue([]) } }));
vi.mock("@/hooks/use-actions", () => ({ runActionFromKey: vi.fn() }));
import { executeDeckRequest } from "./deck";
import { runActionFromKey } from "@/hooks/use-actions";
import { twitchApi } from "@/services/twitch/api";
import { obsClient } from "@/services/obs/client";
describe("deck action bridge", () => {
  it("returns the real clip result", async () => { expect(await executeDeckRequest({ action: "clip" })).toEqual({ id: "clip-1" }); });
  it("passes marker, shoutout and scene parameters to providers", async () => {
    await executeDeckRequest({ action: "marker", target: "start" });
    await executeDeckRequest({ action: "shoutout", target: "cactus" });
    await executeDeckRequest({ action: "scene", target: "Intro" });
    expect(twitchApi.createStreamMarker).toHaveBeenCalledWith("start");
    expect(twitchApi.sendShoutout).toHaveBeenCalledWith("cactus");
    expect(obsClient.setCurrentScene).toHaveBeenCalledWith("Intro");
  });
  it("rejects missing sounds and provider errors instead of reporting success", async () => {
    await expect(executeDeckRequest({ action: "sound", target: "missing" })).rejects.toThrow("Sound");
    vi.mocked(twitchApi.createClip).mockRejectedValueOnce(new Error("offline"));
    await expect(executeDeckRequest({ action: "clip" })).rejects.toThrow("offline");
  });
  it("returns enabled sounds and an honest offline scene state", async () => { expect(await executeDeckRequest({ action: "options" })).toEqual({ actions: [], sounds: [], scenes: [], obsConnected: false }); });
  it("runs an action by id and reports the real outcome", async () => {
    vi.mocked(runActionFromKey).mockResolvedValueOnce({ status: "ok", steps: [{ type: "chat", ok: true }] } as never);
    expect(await executeDeckRequest({ action: "action", target: "a1" })).toEqual({ status: "ok", steps: 1 });
    expect(runActionFromKey).toHaveBeenCalledWith("a1");
  });
  it("does not report success when every step of the action failed", async () => {
    vi.mocked(runActionFromKey).mockResolvedValueOnce({ status: "failed", steps: [{ type: "sound", ok: false, detail: "sound is switched off" }] } as never);
    await expect(executeDeckRequest({ action: "action", target: "a1" })).rejects.toThrow("sound is switched off");
    vi.mocked(runActionFromKey).mockRejectedValueOnce(new Error('action "x" does not exist'));
    await expect(executeDeckRequest({ action: "action", target: "x" })).rejects.toThrow("does not exist");
  });
});

import { isRegisteredSettingsKey } from "@cactus/contracts";
it("registers the persistent hero dismissal setting", () => {
  expect(isRegisteredSettingsKey("devices.deck.nudgeDismissed")).toBe(true);
});

import { startDeckBridge } from "./deck";
import { listen } from "@tauri-apps/api/event";
import { ipc } from "@/services/ipc";
import { settingsRepo } from "@/services/database/repositories/settings";
import { soundboardService } from "@/services/soundboard";
import { soundsRepo } from "@/services/database/repositories/sounds";
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => { }) }));
vi.mock("@/services/ipc", () => ({ ipc: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll: vi.fn().mockResolvedValue({ "devices.deck.enabled": true }) } }));
it("acknowledges provider results through the registered app listener", async () => {
  await startDeckBridge();
  const handler = vi.mocked(listen).mock.calls.at(-1)![1];
  vi.mocked(twitchApi.createClip).mockResolvedValueOnce({ id: "clip-actual", editUrl: "url", url: "view" });
  handler({ id: 0, event: "deck://action", payload: { requestId: "request-1", expiresAtMs: Date.now() + 8000, request: { action: "clip" } } });
  await vi.waitFor(() => expect(ipc).toHaveBeenCalledWith("deck_action_result", { requestId: "request-1", result: { id: "clip-actual", editUrl: "url", url: "view" }, error: null }));
});
it("rejects expired and disabled requests before invoking a provider", async () => {
  await startDeckBridge(); const handler = vi.mocked(listen).mock.calls.at(-1)![1];
  vi.mocked(twitchApi.createClip).mockClear();
  handler({ id: 0, event: "deck://action", payload: { requestId: "expired", expiresAtMs: 0, request: { action: "clip" } } });
  await vi.waitFor(() => expect(ipc).toHaveBeenCalledWith("deck_action_result", { requestId: "expired", result: null, error: "Deck request expired" }));
  vi.mocked(settingsRepo.getAll).mockResolvedValueOnce({ "devices.deck.enabled": false });
  handler({ id: 0, event: "deck://action", payload: { requestId: "disabled", expiresAtMs: Date.now() + 8000, request: { action: "clip" } } });
  await vi.waitFor(() => expect(ipc).toHaveBeenCalledWith("deck_action_result", { requestId: "disabled", result: null, error: "Stream Deck integration is disabled" }));
  expect(twitchApi.createClip).not.toHaveBeenCalled();
});
it("acknowledges a sound only once playback starts", async () => {
  vi.mocked(soundsRepo.get).mockResolvedValueOnce({ id: "sound-1", name: "Intro", path: "/media/intro.wav", volume: 1, enabled: true, createdAtMs: 0 });
  let started: (() => void) | undefined;
  vi.mocked(soundboardService.play).mockImplementationOnce((_sound, onPlaying) => { started = onPlaying; return new Promise(() => { }); });
  let resolved = false; const playback = executeDeckRequest({ action: "sound", target: "sound-1" }).then(() => { resolved = true; });
  await vi.waitFor(() => expect(started).toBeTypeOf("function")); expect(resolved).toBe(false);
  started!(); await playback; expect(resolved).toBe(true);
});
it("explains a marker or clip rejected because the channel is offline", async () => {
  await startDeckBridge(); const handler = vi.mocked(listen).mock.calls.at(-1)![1];
  vi.mocked(twitchApi.createStreamMarker).mockRejectedValueOnce(new Error('Twitch API 404: {"message":"code:\\"BROADCASTER_NOT_LIVE\\""}'));
  handler({ id: 0, event: "deck://action", payload: { requestId: "offline", expiresAtMs: Date.now() + 8000, request: { action: "marker" } } });
  await vi.waitFor(() => expect(ipc).toHaveBeenCalledWith("deck_action_result", { requestId: "offline", result: null, error: "Twitch: Der Kanal ist offline. Clips und Marker gehen nur während eines Streams." }));
});
