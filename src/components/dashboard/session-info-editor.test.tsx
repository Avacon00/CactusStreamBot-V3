// @vitest-environment jsdom
/**
 * Tests für den Stream-Titel- & Kategorie-Editor im Dashboard-Session-Widget.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useConnectionStore } from "@/stores/useConnectionStore";

const { twitchApi } = vi.hoisted(() => ({
  twitchApi: {
    getChannelInfo: vi.fn(),
    searchCategories: vi.fn(),
    updateChannelInfo: vi.fn(),
  },
}));

vi.mock("@/services/twitch/api", () => ({ twitchApi }));

import { SessionInfoEditor } from "./session-info-editor";

function renderEditor() {
  return render(
    <LanguageProvider>
      <SessionInfoEditor />
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  vi.resetAllMocks();
  useConnectionStore.getState().resetAll();
});

afterEach(() => {
  cleanup();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("SessionInfoEditor", () => {
  it("warnt bei getrennter Twitch-API und deaktiviert Speichern", async () => {
    renderEditor();

    await userEvent.click(screen.getByRole("button", { name: "Stream-Info" }));

    expect(
      screen.getByText(/Twitch-API ist nicht verbunden/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Übernehmen" })).toBeDisabled();
    expect(twitchApi.getChannelInfo).not.toHaveBeenCalled();
  });

  it("lädt Kanalinfo, sucht Kategorie und speichert Titel + Kategorie über Helix", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getChannelInfo.mockResolvedValue({
      title: "Alter Titel",
      gameId: "509658",
      gameName: "Just Chatting",
    });
    twitchApi.searchCategories.mockResolvedValue([
      { id: "1469308723", name: "Software and Game Development" },
    ]);
    twitchApi.updateChannelInfo.mockResolvedValue(undefined);

    renderEditor();
    await userEvent.click(screen.getByRole("button", { name: "Stream-Info" }));

    const titleInput = await screen.findByLabelText("Stream-Titel");
    await waitFor(() => expect(titleInput).toHaveValue("Alter Titel"));
    expect(
      screen.getByText("Aktuell gewählt: Just Chatting"),
    ).toBeInTheDocument();

    await userEvent.clear(titleInput);
    await userEvent.type(titleInput, "CactusBot V3 Live!");

    const searchInput = screen.getByLabelText("Kategorie / Spiel");
    await userEvent.type(searchInput, "Software");
    await userEvent.click(screen.getByRole("button", { name: "Suchen" }));

    await waitFor(() =>
      expect(twitchApi.searchCategories).toHaveBeenCalledWith("Software"),
    );
    await userEvent.click(
      screen.getByRole("option", { name: /Software and Game Development/ }),
    );

    expect(
      screen.getByText("Aktuell gewählt: Software and Game Development"),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Übernehmen" }));

    await waitFor(() =>
      expect(twitchApi.updateChannelInfo).toHaveBeenCalledWith({
        title: "CactusBot V3 Live!",
        gameId: "1469308723",
      }),
    );
  });

  it("sendet game_id='0', wenn eine bestehende Kategorie zurückgesetzt wird", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    twitchApi.getChannelInfo.mockResolvedValue({
      title: "Nur Talk",
      gameId: "509658",
      gameName: "Just Chatting",
    });
    twitchApi.updateChannelInfo.mockResolvedValue(undefined);

    renderEditor();
    await userEvent.click(screen.getByRole("button", { name: "Stream-Info" }));

    await waitFor(() =>
      expect(
        screen.getByText("Aktuell gewählt: Just Chatting"),
      ).toBeInTheDocument(),
    );
    await userEvent.click(screen.getByRole("button", { name: "Zurücksetzen" }));
    await userEvent.click(screen.getByRole("button", { name: "Übernehmen" }));

    await waitFor(() =>
      expect(twitchApi.updateChannelInfo).toHaveBeenCalledWith({
        title: "Nur Talk",
        gameId: "0",
      }),
    );
  });
});
