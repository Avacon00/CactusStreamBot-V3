// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { LanguageProvider } from "@/i18n";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useOverlayStore } from "@/stores/useOverlayStore";
const reads = vi.hoisted(() => ({ settings: vi.fn(), sounds: vi.fn(), rewards: vi.fn() }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll: reads.settings } }));
vi.mock("@/services/database/repositories/sounds", () => ({ soundsRepo: { list: reads.sounds } }));
vi.mock("@/services/database/repositories/rewards", () => ({ rewardsRepo: { list: reads.rewards } }));
import type { GatewayInfo, OverlayPairing, RewardMapping, Sound } from "@cactus/contracts";
import { DashboardSetupProgress, dashboardSetupChecks, type SetupEvidence } from "./dashboard-setup-progress";

const gateway = { running: true, baseUrl: "http://127.0.0.1:18455", instanceId: "current" } as GatewayInfo;
const pairing: OverlayPairing = { overlayId: "a", route: "alerts", token: "test-only", instanceId: "current", url: "http://127.0.0.1:18455/overlay/alerts?token=test-only" };
const sound: Sound = { id: "s", name: "Test sound", path: "/audit/s.wav", enabled: true, volume: 0.5, createdAtMs: 0 };
const reward: RewardMapping = { id: "r", rewardId: "twitch-reward", rewardTitle: "Test reward", kind: "sound", soundId: "s", enabled: true, createdAtMs: 0 };
function evidence(patch: Partial<SetupEvidence> = {}): SetupEvidence {
  return { twitchReady: false, obsReady: false, deckPaired: false, gateway: null, pairings: [], settings: null, sounds: null, rewards: null, ...patch };
}
function state(input: SetupEvidence, id: string) { return dashboardSetupChecks(input).find(c => c.id === id)?.ready; }

describe("dashboard setup evidence", () => {
  it("keeps unread configuration unknown instead of claiming completion", () => {
    expect(dashboardSetupChecks(evidence()).map(c => c.ready)).toEqual([false, false, false, null, null, null]);
  });
  it("counts actual connections and an offline paired Deck separately from playback", () => {
    const checks = dashboardSetupChecks(evidence({ twitchReady: true, obsReady: true, deckPaired: true }));
    expect(checks.filter(c => c.ready === true).map(c => c.id)).toEqual(["twitch", "deck", "obs"]);
  });
  it("does not accept a stale or stopped overlay gateway as a ready URL", () => {
    expect(state(evidence({ gateway, pairings: [pairing] }), "overlays")).toBe(true);
    expect(state(evidence({ gateway: { ...gateway, instanceId: "previous" }, pairings: [pairing] }), "overlays")).toBe(false);
    expect(state(evidence({ gateway: { ...gateway, running: false }, pairings: [pairing] }), "overlays")).toBe(false);
  });
  it("requires an enabled mapping to an existing enabled sound", () => {
    expect(state(evidence({ sounds: [sound], rewards: [reward] }), "rewards")).toBe(true);
    expect(state(evidence({ sounds: [sound], rewards: [{ ...reward, enabled: false }] }), "rewards")).toBe(false);
    expect(state(evidence({ sounds: [], rewards: [reward] }), "rewards")).toBe(false);
    expect(state(evidence({ sounds: [{ ...sound, enabled: false }], rewards: [reward] }), "rewards")).toBe(false);
    expect(state(evidence({ sounds: [sound], rewards: [{ ...reward, kind: "tts" }] }), "rewards")).toBe(false);
  });
  it("does not treat disabled music or incomplete Last.fm configuration as ready", () => {
    expect(state(evidence({ settings: { "songrequests.musicMode": "lastfm", "songrequests.lastfmUser": "listener" } }), "music")).toBe(false);
    expect(state(evidence({ settings: { "songrequests.enabled": true, "songrequests.musicMode": "lastfm", "songrequests.lastfmUser": "listener", "songrequests.lastfmApiKey": "test-only" } }), "music")).toBe(true);
    expect(state(evidence({ settings: { "songrequests.enabled": false, "songrequests.playbackTarget": "app" } }), "music")).toBe(false);
    expect(state(evidence({ settings: { "songrequests.enabled": true, "songrequests.playbackTarget": "app" } }), "music")).toBe(true);
    expect(state(evidence({ settings: { "songrequests.enabled": true, "songrequests.playbackTarget": "obs" } }), "music")).toBe(false);
  });
});


beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  useConnectionStore.getState().resetAll();
  useOverlayStore.setState({ gateway: null, pairings: [], error: null });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });
it("removes stale confirmations after configuration refresh fails", async () => {
  vi.useFakeTimers();
  reads.settings.mockResolvedValue({ "songrequests.enabled": true, "songrequests.playbackTarget": "app" });
  reads.sounds.mockResolvedValue([sound]);
  reads.rewards.mockResolvedValue([reward]);
  await act(async () => { render(<LanguageProvider><DashboardSetupProgress deckPaired={false} /></LanguageProvider>); });
  expect(screen.getByRole("img")).toHaveAccessibleName(expect.stringContaining("Einrichtung: 2 von 6 bestätigt"));
  reads.settings.mockRejectedValue(new Error("settings unavailable"));
  reads.sounds.mockRejectedValue(new Error("sounds unavailable"));
  reads.rewards.mockRejectedValue(new Error("rewards unavailable"));
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(screen.getByRole("img")).toHaveAccessibleName(expect.stringContaining("Einrichtung: 0 von 6 bestätigt"));
  expect(screen.getByRole("img")).toHaveAccessibleName(expect.stringContaining("Aktive Sound-Kanalpunkt-Verknüpfung: Unbekannt"));
  expect(screen.getByRole("img")).toHaveAccessibleName(expect.stringContaining("Musikkonfiguration (keine Wiedergabeprüfung): Unbekannt"));
});

it("invalidates cached gateway confirmations on refresh failure and restores them on recovery", async () => {
  reads.settings.mockResolvedValue({ "songrequests.enabled": true, "songrequests.playbackTarget": "obs" });
  reads.sounds.mockResolvedValue([]); reads.rewards.mockResolvedValue([]);
  useConnectionStore.getState().setObs("connected");
  useOverlayStore.setState({ gateway, error: null, pairings: [
    { ...pairing, storedAtMs: 0 },
    { ...pairing, route: "music", overlayId: "m", url: "http://127.0.0.1:18455/overlay/music?token=test-only", storedAtMs: 0 },
  ] });
  await act(async () => { render(<LanguageProvider><DashboardSetupProgress deckPaired={false} /></LanguageProvider>); });
  expect(screen.getByRole("img")).toHaveAccessibleName(expect.stringContaining("Einrichtung: 3 von 6 bestätigt"));
  act(() => { useOverlayStore.setState({ error: "gateway unavailable" }); });
  expect(screen.getByRole("img")).toHaveAccessibleName(expect.stringContaining("Einrichtung: 1 von 6 bestätigt"));
  expect(screen.getByRole("img")).toHaveAccessibleName(expect.stringContaining("Gültige Overlay-URL (keine Prüfung der OBS-Quelle): Unbekannt"));
  expect(screen.getByRole("img")).toHaveAccessibleName(expect.stringContaining("Musikkonfiguration (keine Wiedergabeprüfung): Unbekannt"));
  act(() => { useOverlayStore.setState({ error: null }); });
  expect(screen.getByRole("img")).toHaveAccessibleName(expect.stringContaining("Einrichtung: 3 von 6 bestätigt"));
});
