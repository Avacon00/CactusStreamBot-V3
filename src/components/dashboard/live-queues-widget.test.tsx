// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_APPEARANCE, DEFAULT_AUDIO } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useTtsStore } from "@/stores/useTtsStore";
import { useTwitchModerationStore } from "@/stores/useTwitchModerationStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { LiveQueuesWidget } from "./live-queues-widget";

function renderWidget() {
  return render(
    <LanguageProvider>
      <LiveQueuesWidget />
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  useConnectionStore.getState().resetAll();
  useSettingsStore.setState({
    settings: {
      appearance: { ...DEFAULT_APPEARANCE },
      audio: {
        ...DEFAULT_AUDIO,
        obsRoutingEnabled: true,
        monitoringEnabled: true,
      },
      dashboard: { layout: [] },
    },
    draft: null,
    isDirty: false,
  });
  useTwitchModerationStore.setState({
    automodQueue: [],
    unbanRequests: [],
    shieldActive: false,
    loading: false,
    error: null,
    refreshLiveState: vi.fn().mockResolvedValue(undefined),
    decideAutoMod: vi.fn().mockResolvedValue(undefined),
    decideUnbanRequest: vi.fn().mockResolvedValue(undefined),
    toggleShieldMode: vi.fn().mockResolvedValue(undefined),
  });
  useTtsStore.setState({
    queue: [],
    cancel: vi.fn().mockResolvedValue(undefined),
  });
});

afterEach(() => {
  cleanup();
});

describe("LiveQueuesWidget (§08/§13)", () => {
  it("behandelt offene AutoMod- und Entbannungs-Einträge sowie Shield-Mode direkt im Widget", async () => {
    const decideAutoMod = vi.fn().mockResolvedValue(undefined);
    const decideUnbanRequest = vi.fn().mockResolvedValue(undefined);
    const toggleShieldMode = vi.fn().mockResolvedValue(undefined);

    useConnectionStore.getState().setTwitch("api", "connected");
    useTwitchModerationStore.setState({
      shieldActive: false,
      automodQueue: [
        {
          messageId: "am-1",
          userId: "u-9",
          userName: "Spammer",
          text: "Verdächtige Nachricht",
          reason: "automod",
          atMs: 1_700_000_000_000,
          status: "held",
        },
      ],
      unbanRequests: [
        {
          id: "ub-1",
          userId: "u-10",
          userName: "Reumuetig",
          text: "Tut mir leid!",
          status: "pending",
          createdAtMs: 1_700_000_100_000,
        },
      ],
      decideAutoMod,
      decideUnbanRequest,
      toggleShieldMode,
    });

    renderWidget();
    const user = userEvent.setup();

    expect(screen.getByText("Verdächtige Nachricht")).toBeVisible();
    expect(screen.getByText("Tut mir leid!")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Freigeben" }));
    await waitFor(() =>
      expect(decideAutoMod).toHaveBeenCalledWith("am-1", "ALLOW"),
    );

    await user.click(screen.getByRole("button", { name: "Genehmigen" }));
    await waitFor(() =>
      expect(decideUnbanRequest).toHaveBeenCalledWith("ub-1", "approved"),
    );

    await user.click(
      screen.getByRole("button", { name: "Shield Mode aktivieren" }),
    );
    await waitFor(() => expect(toggleShieldMode).toHaveBeenCalledWith(true));
  });

  it("zeigt TTS-Audio-Route, aktive TTS-Jobs und bricht laufende Jobs per 1-Klick ab", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    useTtsStore.setState({
      queue: [
        {
          jobId: "tts-1",
          providerId: "system",
          source: "command",
          route: "obs-source",
          text: "Hallo Chat!",
          state: "speaking",
          queuedAtMs: 1_700_000_000_000,
          requestedBy: { userId: "u-1", displayName: "ViewerOne" },
        },
      ],
      cancel,
    });

    renderWidget();
    const user = userEvent.setup();

    await user.click(screen.getByRole("tab", { name: /TTS/ }));

    expect(await screen.findByText("OBS + Lokal")).toBeVisible();
    expect(screen.getByText("Hallo Chat!")).toBeVisible();
    expect(screen.getByText("Spricht")).toBeVisible();

    await user.click(
      screen.getByRole("button", { name: "TTS-Eintrag abbrechen" }),
    );
    await waitFor(() => expect(cancel).toHaveBeenCalledWith("tts-1"));
  });
});
