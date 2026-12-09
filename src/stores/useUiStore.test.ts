// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";

const storageKey = "cactus.ui.v3";

afterEach(() => {
  localStorage.removeItem(storageKey);
  vi.resetModules();
});

it("lädt den gemeinsamen Header-Zustand auch nach einem Neustart", async () => {
  localStorage.setItem(storageKey, JSON.stringify({ sidebarCollapsed: true, streamerMode: false }));
  const { useUiStore } = await import("./useUiStore");
  expect(useUiStore.getState().dashboardHeroOpen).toBe(true);

  useUiStore.getState().setDashboardHeroOpen(false);
  expect(useUiStore.getState().obsStatusOpen).toBe(true);
  useUiStore.getState().setObsStatusOpen(false);
  useUiStore.getState().setHypeTrainWidgetSoundEnabled(false);
  useUiStore.getState().setHypeTrainObsSoundEnabled(true);
  useUiStore.getState().toggleStreamerMode();

  vi.resetModules();
  const { useUiStore: reopenedStore } = await import("./useUiStore");
  expect(reopenedStore.getState()).toMatchObject({
    dashboardHeroOpen: false,
    obsStatusOpen: false,
    sidebarCollapsed: true,
    streamerMode: true,
    hypeTrainWidgetSoundEnabled: false,
    hypeTrainObsSoundEnabled: true,
  });
});
