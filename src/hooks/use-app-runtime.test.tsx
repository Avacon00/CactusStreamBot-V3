// @vitest-environment jsdom

/**
 * Runtime-Teardown (§15/§3.8a): jeder Start einer Dauer-Aufgabe in
 * `useAppRuntime` muss beim echten Stop der Runtime auch zurückgegeben werden.
 * Grund (Befund): `stopOverlayPublishers()` hatte überhaupt keinen Aufrufer —
 * die Registry ist aber Modul-guard-idempotent (`publishersStarted`), also
 * erzeugte ein Re-Start (Unmount + Mount, HMR, DB-Ready-Rückfall) nach einem
 * Stop kein zweites Set, ein Stop-LOSER Teardown ließ die alten Abonnements
 * und Intervalle jedoch ein Leben lang weiterlaufen.
 *
 * Der Test prüft die Verdrahtung, nicht die Publisher-Interna.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const { runtime } = vi.hoisted(() => ({
  runtime: {
    refresh: vi.fn(),
    stopTimers: vi.fn(),
    startCommandTimers: vi.fn(() => runtime.stopTimers),
    startSongQueueOverlaySync: vi.fn(),
    startOverlayPublishers: vi.fn(),
    stopOverlayPublishers: vi.fn(),
    statsStart: vi.fn(),
    statsStop: vi.fn(),
    liveStreamStart: vi.fn(),
    liveStreamStop: vi.fn(),
    useObsRuntime: vi.fn(),
    useTwitchRuntime: vi.fn(),
    useYoutubeRuntime: vi.fn(),
    useSettingsBootstrap: vi.fn(),
    useSettingsAutosave: vi.fn(),
    useUnsavedChangesGuard: vi.fn(),
    useCloseLifecycle: vi.fn(() => ({ open: false })),
    db: { current: { ready: true, error: null } as { ready: boolean; error: string | null } },
  },
}));

vi.mock("@/stores/useOverlayStore", () => ({ useOverlayStore: { getState: () => ({ refresh: runtime.refresh }) } }));
vi.mock("@/stores/useLiveStreamStore", () => ({
  useLiveStreamStore: { getState: () => ({ startPolling: runtime.liveStreamStart, stopPolling: runtime.liveStreamStop }) },
}));
vi.mock("./use-close-lifecycle", () => ({ useCloseLifecycle: runtime.useCloseLifecycle }));
vi.mock("./use-commands", () => ({ startCommandTimers: runtime.startCommandTimers }));
vi.mock("./use-actions", () => ({ startActionTimers: () => () => undefined }));
vi.mock("./use-database", () => ({ useDatabaseBootstrap: () => runtime.db.current }));
vi.mock("./use-obs", () => ({ useObsRuntime: runtime.useObsRuntime }));
vi.mock("./use-overlays", () => ({ startSongQueueOverlaySync: runtime.startSongQueueOverlaySync }));
vi.mock("./use-autosave", () => ({ useSettingsAutosave: runtime.useSettingsAutosave }));
vi.mock("./use-settings", () => ({ useSettingsBootstrap: runtime.useSettingsBootstrap }));
vi.mock("./use-twitch", () => ({ useTwitchRuntime: runtime.useTwitchRuntime }));
vi.mock("./use-unsaved-changes", () => ({ useUnsavedChangesGuard: runtime.useUnsavedChangesGuard }));
vi.mock("./use-youtube", () => ({ useYoutubeRuntime: runtime.useYoutubeRuntime }));
vi.mock("@/services/obs/stats", () => ({ obsStatsService: { start: runtime.statsStart, stop: runtime.statsStop } }));
vi.mock("@/services/overlays/registry", () => ({
  startOverlayPublishers: runtime.startOverlayPublishers,
  stopOverlayPublishers: runtime.stopOverlayPublishers,
}));

import { useAppRuntime } from "./use-app-runtime";

beforeEach(() => {
  vi.clearAllMocks();
  runtime.startCommandTimers.mockReturnValue(runtime.stopTimers);
  runtime.useCloseLifecycle.mockReturnValue({ open: false });
  runtime.db.current = { ready: true, error: null };
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useAppRuntime Teardown", () => {
  it("gattert alles hinter dbReady und gibt jeden Start beim Unmount zurück", () => {
    runtime.db.current = { ready: false, error: null };
    const gate = renderHook(() => useAppRuntime());
    expect(runtime.startOverlayPublishers).not.toHaveBeenCalled();
    expect(runtime.statsStart).not.toHaveBeenCalled();
    gate.unmount();

    runtime.db.current = { ready: true, error: null };
    const view = renderHook(() => useAppRuntime());
    expect(runtime.startOverlayPublishers).toHaveBeenCalledOnce();
    expect(runtime.statsStart).toHaveBeenCalledOnce();
    expect(runtime.liveStreamStart).toHaveBeenCalledOnce();
    expect(runtime.startSongQueueOverlaySync).toHaveBeenCalledOnce();

    view.unmount();
    expect(runtime.stopOverlayPublishers).toHaveBeenCalledOnce();
    expect(runtime.statsStop).toHaveBeenCalledOnce();
    expect(runtime.liveStreamStop).toHaveBeenCalledOnce();
    expect(runtime.stopTimers).toHaveBeenCalledOnce();
  });

  it("Re-Start nach Stop: jeder Teardown stoppt genau einmal, kein Start bleibt hängen", () => {
    const first = renderHook(() => useAppRuntime());
    first.unmount();
    const second = renderHook(() => useAppRuntime());

    expect(runtime.startOverlayPublishers).toHaveBeenCalledTimes(2);
    expect(runtime.stopOverlayPublishers).toHaveBeenCalledTimes(1);
    expect(runtime.statsStop).toHaveBeenCalledTimes(1);

    second.unmount();
    expect(runtime.stopOverlayPublishers).toHaveBeenCalledTimes(2);
    expect(runtime.statsStop).toHaveBeenCalledTimes(2);
    expect(runtime.startCommandTimers).toHaveBeenCalledTimes(2);
  });

  it("ready-Rückfall (DB-Neubootstrap) fährt die Publisher und das Polling herunter", async () => {
    const view = renderHook(() => useAppRuntime());
    await act(async () => {
      view.rerender();
      runtime.db.current = { ready: false, error: "db closed" };
    });
    await act(async () => {
      view.rerender();
    });
    expect(runtime.stopOverlayPublishers).toHaveBeenCalledOnce();
    expect(runtime.statsStop).toHaveBeenCalledOnce();
    expect(runtime.liveStreamStop).toHaveBeenCalledOnce();
    view.unmount();
  });
});
