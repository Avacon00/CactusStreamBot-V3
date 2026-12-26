// @vitest-environment jsdom
/**
 * Wiedergabeziel OBS-Musikquelle (16.11.2026): Ohne verbundene Quelle wartet
 * der Titel sichtbar, statt die Warteschlange als „fehlgeschlagen"
 * durchzuspulen; sobald OBS spielt und das Ende meldet, rückt die Queue vor.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SongRequest } from "@cactus/contracts";
import type { MusicCommand, MusicSourceStatus } from "@/services/gateway";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useSongRequestStore } from "@/stores/useSongRequestStore";
import { PersistentAudioLayer } from "./persistent-audio-layer";

const { db, settings, gateway } = vi.hoisted(() => ({
  db: { updateState: vi.fn(async () => undefined), setDuration: vi.fn(async () => undefined) },
  settings: {
    getAll: vi.fn(async (): Promise<Record<string, unknown>> => ({ "songrequests.enabled": false })),
    set: vi.fn(async () => undefined),
  },
  gateway: {
    status: null as unknown as MusicSourceStatus,
    commands: [] as MusicCommand[],
  },
}));
vi.mock("@/services/database/repositories/songrequests", () => ({ songrequestsRepo: db }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: settings }));
vi.mock("@/services/community/recap", () => ({ recordRecapEventSafely: vi.fn(async () => undefined) }));
vi.mock("@/services/gateway", () => ({
  gatewayService: {
    musicStatus: vi.fn(async () => gateway.status),
    musicCommand: vi.fn(async (command: MusicCommand) => {
      gateway.commands.push(command);
    }),
  },
}));

function song(id: string, videoId: string, state: SongRequest["state"]): SongRequest {
  return { id, provider: "youtube", videoId, state, title: id, channelTitle: "channel",
    requestedBy: { userId: "viewer", displayName: "Viewer" }, queuedAtMs: 1 };
}

function setStatus(partial: Partial<MusicSourceStatus>): void {
  gateway.status = { connected: true, requestId: null, state: "idle", reason: null, durationSec: null, positionSec: null, volume: null, ...partial };
}

beforeEach(() => {
  useSongRequestStore.setState({ playbackAttempt: 0 });
  vi.useFakeTimers();
  db.updateState.mockClear();
  gateway.commands = [];
  setStatus({ connected: false });
  useSongRequestStore.setState({
    policy: { ...useSongRequestStore.getState().policy, playbackTarget: "obs" },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useSongRequestStore.setState({
    current: null, queue: [], awaiting: [], rejected: [], isPlaying: false,
    volume: 80, playerVolume: null, playerMounted: false, error: null,
  });
});

it("wartet ohne OBS-Quelle, spielt nach dem Verbinden und rückt beim gemeldeten Ende vor", async () => {
  const first = song("first", "vid-first00", "playing");
  const second = song("second", "vid-second0", "queued");
  useSongRequestStore.setState({ current: first, queue: [second], isPlaying: true });
  const view = render(<LanguageProvider><PersistentAudioLayer /></LanguageProvider>);
  expect(view.getByTestId("persistent-audio-obs-hint")).toBeTruthy();

  // Weit über den 15-s-Start-Timeout hinaus: der Titel darf NICHT scheitern.
  await act(async () => { await vi.advanceTimersByTimeAsync(40_000); });
  expect(useSongRequestStore.getState().current?.id).toBe("first");
  expect(db.updateState).not.toHaveBeenCalledWith("first", "failed", expect.anything());
  expect(useSongRequestStore.getState().error).toMatch(/not connected/);
  expect(gateway.commands[0]).toMatchObject({ cmd: "load", requestId: "first", videoId: "vid-first00", playing: true });

  setStatus({ requestId: "first", state: "playing", durationSec: 200 });
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(useSongRequestStore.getState().error).toBeNull();
  expect(useSongRequestStore.getState().isPlaying).toBe(true);

  setStatus({ requestId: "first", state: "ended" });
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(db.updateState).toHaveBeenCalledWith("first", "played", undefined);
  expect(useSongRequestStore.getState().current?.id).toBe("second");
  expect(gateway.commands.at(-1)).toMatchObject({ cmd: "load", requestId: "second", videoId: "vid-second0" });
});

it("ein Abspielfehler der OBS-Quelle markiert den Titel mit dem gemeldeten Grund", async () => {
  useSongRequestStore.setState({ current: song("first", "vid-first00", "playing"), queue: [], isPlaying: true });
  setStatus({ connected: true });
  render(<LanguageProvider><PersistentAudioLayer /></LanguageProvider>);
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });

  setStatus({ requestId: "first", state: "error", reason: "youtube-playback-error (150)" });
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(db.updateState).toHaveBeenCalledWith("first", "failed", "youtube-playback-error (150)");
  expect(useSongRequestStore.getState().current).toBeNull();
  expect(gateway.commands.at(-1)).toEqual({ cmd: "stop" });
});

it("Fehler 153 der OBS-Quelle: der Song bleibt, der neue Versuch lädt ihn unter neuer ID", async () => {
  useSongRequestStore.setState({ current: song("first", "vid-first00", "playing"), queue: [], isPlaying: true });
  setStatus({ connected: true });
  render(<LanguageProvider><PersistentAudioLayer /></LanguageProvider>);
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });

  setStatus({ requestId: "first", state: "error", reason: "youtube-playback-error (153)" });
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(db.updateState).not.toHaveBeenCalled();
  expect(useSongRequestStore.getState()).toMatchObject({
    current: { id: "first" }, isPlaying: false, error: "youtube-playback-error (153)",
  });

  await act(async () => { await useSongRequestStore.getState().play(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  const attempt = useSongRequestStore.getState().playbackAttempt;
  expect(gateway.commands.at(-1)).toMatchObject({
    cmd: "load", requestId: `first-r${attempt}`, videoId: "vid-first00", playing: true,
  });
});

it("wartet auf Chromium-Werbung und startet nach einem blockierten Fenster mit neuer ID", async () => {
  useSongRequestStore.setState({ current: song("first", "vid-first00", "playing"), queue: [], isPlaying: true });
  setStatus({ requestId: "first", state: "buffering", reason: "chromium-ad-wait" });
  render(<LanguageProvider><PersistentAudioLayer /></LanguageProvider>);
  await act(async () => { await vi.advanceTimersByTimeAsync(35_000); });
  expect(useSongRequestStore.getState().isPlaying).toBe(true);
  expect(db.updateState).not.toHaveBeenCalled();
  setStatus({ requestId: "first", state: "blocked" });
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(useSongRequestStore.getState().isPlaying).toBe(false);
  await act(async () => { await useSongRequestStore.getState().play(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(gateway.commands.at(-1)).toMatchObject({ cmd: "load", requestId: expect.stringMatching(/^first-r\d+$/) });
});
