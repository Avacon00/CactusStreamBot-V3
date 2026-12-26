import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MusicCommand, MusicSourceStatus } from "@/services/gateway";

vi.mock("@/services/gateway", () => ({ gatewayService: {} }));

import { ObsMusicPlayer, YT_ENDED, YT_PAUSED, YT_PLAYING } from "./obs-player";

function status(partial: Partial<MusicSourceStatus>): MusicSourceStatus {
  return { connected: true, requestId: null, state: "idle", reason: null, durationSec: null, positionSec: null, volume: null, ...partial };
}

function setup(initial: MusicSourceStatus | Error = status({})) {
  let next: MusicSourceStatus | Error = initial;
  const commands: MusicCommand[] = [];
  const gateway = {
    musicStatus: vi.fn(async () => {
      if (next instanceof Error) throw next;
      return next;
    }),
    musicCommand: vi.fn(async (command: MusicCommand) => {
      commands.push(command);
    }),
  };
  const events = {
    onReady: vi.fn(),
    onStateChange: vi.fn(),
    onError: vi.fn(),
    onAutoplayBlocked: vi.fn(),
  };
  const player = new ObsMusicPlayer({
    events,
    gateway,
    pollMs: 1_000,
    volume: 40,
    resolveRequest: (videoId) => (videoId === "vid-aaaaaaa" ? { id: "req-1", title: "Song A" } : null),
  });
  return {
    player,
    events,
    commands,
    gateway,
    set: (value: MusicSourceStatus | Error) => {
      next = value;
    },
    tick: async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ObsMusicPlayer", () => {
  it("ist bereit, sobald der Gateway antwortet, und wartet sichtbar auf die OBS-Quelle", async () => {
    const t = setup(status({ connected: false }));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.events.onReady).toHaveBeenCalledTimes(1);
    expect(t.player.waitingForSource()).toBe(true);
    expect(t.player.sourceProblem()).toMatch(/not connected/);

    t.set(status({ connected: true }));
    await t.tick();
    expect(t.player.waitingForSource()).toBe(false);
    expect(t.player.sourceProblem()).toBeNull();
    t.player.destroy();
  });

  it("meldet ohne Gateway/Pairing nie bereit und nennt den Grund", async () => {
    const t = setup(new Error("music source is not paired"));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.events.onReady).not.toHaveBeenCalled();
    expect(t.player.waitingForSource()).toBe(true);
    expect(t.player.sourceProblem()).toBe("music source is not paired");
    t.player.destroy();
  });

  it("schickt load mit Wunsch-ID, Titel und Lautstärke und hält die Befehlsreihenfolge", async () => {
    const t = setup();
    t.player.loadVideoById({ videoId: "vid-aaaaaaa" });
    t.player.pauseVideo();
    t.player.setVolume(70.4);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.commands).toEqual([
      { cmd: "load", requestId: "req-1", videoId: "vid-aaaaaaa", title: "Song A", playing: true, volume: 40 },
      { cmd: "pause", requestId: "req-1" },
      { cmd: "volume", volume: 70 },
    ]);
    t.player.destroy();
  });

  it("übersetzt OBS-Meldungen in Player-Events, jede Änderung genau einmal", async () => {
    const t = setup();
    t.player.loadVideoById({ videoId: "vid-aaaaaaa" });
    t.set(status({ requestId: "req-1", state: "playing", durationSec: 213, positionSec: 42.5, volume: 55 }));
    await t.tick();
    await t.tick();
    expect(t.events.onStateChange.mock.calls.map(([e]) => e.data)).toEqual([YT_PLAYING]);
    expect(t.player.getDuration()).toBe(213);
    expect(t.player.getCurrentTime()).toBe(42.5);
    expect(t.player.getVolume()).toBe(55);

    t.set(status({ requestId: "req-1", state: "paused" }));
    await t.tick();
    t.set(status({ requestId: "req-1", state: "ended" }));
    await t.tick();
    expect(t.events.onStateChange.mock.calls.map(([e]) => e.data)).toEqual([YT_PLAYING, YT_PAUSED, YT_ENDED]);
    t.player.destroy();
  });

  it("reicht PLAYING nach, wenn ein Titel zwischen zwei Abfragen komplett durchlief", async () => {
    const t = setup();
    t.player.loadVideoById({ videoId: "vid-aaaaaaa" });
    t.set(status({ requestId: "req-1", state: "ended" }));
    await t.tick();
    expect(t.events.onStateChange.mock.calls.map(([e]) => e.data)).toEqual([YT_PLAYING, YT_ENDED]);
    t.player.destroy();
  });

  it("gibt Fehlergrund und Autoplay-Sperre weiter", async () => {
    const t = setup();
    t.player.loadVideoById({ videoId: "vid-aaaaaaa" });
    t.set(status({ requestId: "req-1", state: "blocked", reason: "autoplay-blocked" }));
    await t.tick();
    expect(t.events.onAutoplayBlocked).toHaveBeenCalledTimes(1);
    t.set(status({ requestId: "req-1", state: "error", reason: "youtube-playback-error (150)" }));
    await t.tick();
    expect(t.events.onError).toHaveBeenCalledWith(
      expect.objectContaining({ data: "youtube-playback-error (150)" }),
    );
    t.player.destroy();
  });

  it("ignoriert Meldungen zu einem anderen Titel", async () => {
    const t = setup();
    t.player.loadVideoById({ videoId: "vid-aaaaaaa" });
    t.set(status({ requestId: "req-old", state: "ended" }));
    await t.tick();
    expect(t.events.onStateChange).not.toHaveBeenCalled();
    t.player.destroy();
  });

  it("stoppt beim Abbau die OBS-Quelle und fragt danach nicht mehr ab", async () => {
    const t = setup();
    await vi.advanceTimersByTimeAsync(0);
    t.player.destroy();
    await vi.advanceTimersByTimeAsync(0);
    const polls = t.gateway.musicStatus.mock.calls.length;
    await t.tick();
    await t.tick();
    expect(t.gateway.musicStatus.mock.calls.length).toBe(polls);
    expect(t.commands).toEqual([{ cmd: "stop" }]);
  });
});

it("verlängert nur bestätigte Werbepausen und übernimmt keine alte Ist-Lautstärke", async () => {
  const t = setup();
  t.player.loadVideoById({ videoId: "vid-aaaaaaa" });
  t.set(status({ requestId: "req-1", state: "buffering", volume: 12 }));
  await t.tick();
  expect(t.player.waitingForStart()).toBe(false);
  expect(t.player.getVolume()).toBe(12);
  t.set(status({ requestId: "req-1", state: "buffering", reason: "chromium-ad-wait" }));
  await t.tick();
  expect(t.player.waitingForStart()).toBe(true);
  await vi.advanceTimersByTimeAsync(121_000);
  expect(t.player.waitingForStart()).toBe(false);
  t.player.loadVideoById({ videoId: "vid-aaaaaaa" });
  expect(t.player.getVolume()).toBe(40);
  t.player.destroy();
});
