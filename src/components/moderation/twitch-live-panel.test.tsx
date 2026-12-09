// @vitest-environment jsdom
/**
 * Tests für das Twitch-Live-Moderationspanel (Shield Mode, AutoMod, Unban-Anfragen).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useTwitchModerationStore } from "@/stores/useTwitchModerationStore";

const { twitchApi } = vi.hoisted(() => ({
  twitchApi: {
    getShieldModeStatus: vi.fn(),
    updateShieldMode: vi.fn(),
    listUnbanRequests: vi.fn(),
    resolveUnbanRequest: vi.fn(),
    manageAutoModMessage: vi.fn(),
  },
}));

vi.mock("@/services/twitch/api", () => ({ twitchApi }));

import { TwitchLivePanel } from "./twitch-live-panel";

function renderPanel() {
  return render(
    <LanguageProvider>
      <TwitchLivePanel />
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  vi.resetAllMocks();
  useConnectionStore.getState().resetAll();
  useTwitchModerationStore.setState({
    automodQueue: [],
    unbanRequests: [],
    shieldActive: null,
    shieldModerator: null,
    loading: false,
    error: null,
  });
});

afterEach(() => {
  cleanup();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("TwitchLivePanel", () => {
  it("zeigt Offline-Hinweis und deaktiviert Live-Aktionen ohne Twitch-API-Verbindung", () => {
    renderPanel();

    expect(screen.getByText(/Twitch-API ist nicht verbunden/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Aktualisieren" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Shield Mode aktivieren" })).toBeDisabled();
  });

  it("schaltet Shield Mode um, entscheidet AutoMod-Nachrichten und bearbeitet Unban-Anfragen", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.updateShieldMode.mockResolvedValue({ isActive: true, moderatorUserName: "ModAlice" });
    twitchApi.manageAutoModMessage.mockResolvedValue(undefined);
    twitchApi.resolveUnbanRequest.mockResolvedValue(undefined);

    useTwitchModerationStore.setState({
      shieldActive: false,
      automodQueue: [
        {
          messageId: "msg-1",
          userId: "u-1",
          userName: "chatter1",
          text: "Verdächtige Nachricht",
          reason: "automod",
          atMs: 1_700_000_000_000,
          status: "held",
        },
      ],
      unbanRequests: [
        {
          id: "ub-1",
          userId: "u-2",
          userName: "sorryuser",
          text: "Tut mir leid, kommt nicht wieder vor.",
          status: "pending",
          createdAtMs: 1_700_000_010_000,
        },
      ],
    });

    renderPanel();

    await userEvent.click(screen.getByRole("button", { name: "Shield Mode aktivieren" }));
    await waitFor(() => expect(twitchApi.updateShieldMode).toHaveBeenCalledWith(true));
    expect(screen.getByText("zuletzt geändert von ModAlice")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Freigeben" }));
    await waitFor(() => expect(twitchApi.manageAutoModMessage).toHaveBeenCalledWith("msg-1", "ALLOW"));
    expect(screen.queryByText("Verdächtige Nachricht")).not.toBeInTheDocument();

    const noteInput = screen.getByPlaceholderText("Optionale Begründung…");
    await userEvent.type(noteInput, "Zweite Chance");
    await userEvent.click(screen.getByRole("button", { name: "Genehmigen" }));

    await waitFor(() =>
      expect(twitchApi.resolveUnbanRequest).toHaveBeenCalledWith("ub-1", "approved", "Zweite Chance"),
    );
    expect(screen.queryByText("sorryuser")).not.toBeInTheDocument();
  });

  it("lädt Live-Status über Aktualisieren-Button", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getShieldModeStatus.mockResolvedValue({ isActive: false });
    twitchApi.listUnbanRequests.mockResolvedValue([
      {
        id: "ub-2",
        userId: "u-3",
        userName: "viewer3",
        text: "Bitte entbannen",
        status: "pending",
        createdAtMs: 1_700_000_020_000,
      },
    ]);

    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: "Aktualisieren" }));

    await waitFor(() => expect(screen.getByText("viewer3")).toBeInTheDocument());
    expect(screen.getByText("Bitte entbannen")).toBeInTheDocument();
  });
});
