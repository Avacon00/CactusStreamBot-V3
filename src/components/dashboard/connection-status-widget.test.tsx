// @vitest-environment jsdom


import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useConnectionStore } from "@/stores/useConnectionStore";

const deck = vi.hoisted(() => ({ status: { paired: false, connected: false } as { paired: boolean; connected: boolean } | null, enabled: true, error: null as string | null }));
vi.mock("@/hooks/use-deck", () => ({ useDeck: () => deck }));
import { useUiStore } from "@/stores/useUiStore";

vi.mock("@/services/twitch/chat", () => ({ twitchChat: { send: vi.fn() } }));
vi.mock("@/services/database", () => ({ communityRepo: {}, commandsRepo: {} }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { ConnectionStatusWidget } from "./widgets";

beforeAll(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
});

beforeEach(() => {
  useConnectionStore.getState().resetAll();
  useUiStore.setState({ streamerMode: false });
  Object.assign(deck, { status: { paired: false, connected: false }, error: null });
});

afterEach(() => {
  cleanup();
});

function show(): void {
  render(
    <LanguageProvider>
      <TooltipProvider delayDuration={0}>
        <MemoryRouter>
          <ConnectionStatusWidget />
        </MemoryRouter>
      </TooltipProvider>
    </LanguageProvider>,
  );
}

describe("ConnectionStatusWidget (Prototyp-Look)", () => {
  it("zeigt je Verbindung eine Zeile mit echtem Zustand einschließlich Stream Deck", () => {
    useConnectionStore.getState().setTwitch("chat", "connected");
    show();
    expect(
      within(screen.getByTestId("conn-twitch-chat")).getByText("Verbunden"),
    ).toBeVisible();
    expect(
      within(screen.getByTestId("conn-obs")).getByText("Nicht konfiguriert"),
    ).toBeVisible();
    expect(screen.getByTestId("conn-stream-deck")).toBeVisible();
    expect(within(screen.getByTestId("conn-stream-deck")).getByRole("link", { name: "Jetzt koppeln" })).toHaveAttribute("href", "/settings/localControl");
  });

  it("bietet bei nicht verbundener Verbindung einen Einrichtungs-Link, bei verbundener keinen", () => {
    useConnectionStore.getState().setTwitch("chat", "connected");
    show();
    expect(
      within(screen.getByTestId("conn-twitch-chat")).queryByRole("link"),
    ).toBeNull();
    expect(
      within(screen.getByTestId("conn-obs")).getByRole("link", {
        name: /OBS einrichten/,
      }),
    ).toHaveAttribute("href", "/settings/obs");
  });
});

describe("ConnectionStatusWidget provider presentation", () => {
  it("orders the five common rows and keeps Twitch API in an expandable diagnostic", () => {
    useConnectionStore.getState().setTwitch("api", "error", "API diagnostic detail");
    show();
    const rows = screen.getAllByTestId(/^conn-/).filter((row) => !row.closest("details"));
    expect(rows.map((row) => row.getAttribute("data-testid"))).toEqual(["conn-twitch-chat", "conn-twitch-events", "conn-obs", "conn-stream-deck", "conn-youtube"]);
    const diagnostic = screen.getByTestId("conn-twitch-api").closest("details");
    expect(diagnostic).not.toHaveAttribute("open");
    fireEvent.click(screen.getByText("Twitch-API", { selector: "summary" }));
    expect(diagnostic).toHaveAttribute("open");
    expect(screen.getByText("API diagnostic detail")).toBeVisible();
    expect(within(screen.getByTestId("conn-twitch-api")).getByRole("link")).toHaveAttribute("href", "/settings/accounts");
  });
  it("uses reference brand tints and a status pill for every common row", () => {
    show();
    for (const [id, tint] of [["twitch-chat", "lila"], ["twitch-events", "lila"], ["obs", "blau"], ["stream-deck", "grau"], ["youtube", "rosa"]]) {
      const row = screen.getByTestId(`conn-${id}`);
      expect(row.querySelector(`.tint-${tint} svg`)).toBeInTheDocument();
      expect(within(row).getByRole("status")).toBeVisible();
    }
  });
  it("shows paired offline Deck with settings instead of pairing", () => {
    deck.status = { paired: true, connected: false }; show();
    const row = screen.getByTestId("conn-stream-deck");
    expect(within(row).getByText("Gekoppelt – Plugin offline")).toBeVisible();
    expect(within(row).getByRole("link", { name: "Einstellungen" })).toHaveAttribute("href", "/settings/localControl");
    expect(within(row).queryByText("Das Plugin ist noch nicht gekoppelt")).not.toBeInTheDocument();
  });
  it("keeps unknown Deck honest without a pairing claim", () => {
    deck.status = null; show();
    const row = screen.getByTestId("conn-stream-deck");
    expect(within(row).getByText("Status wird abgefragt")).toBeVisible();
    expect(within(row).queryByRole("link", { name: "Jetzt koppeln" })).not.toBeInTheDocument();
  });
  it("hides provider and API diagnostic details in streamer mode", async () => {
    useUiStore.setState({ streamerMode: true });
    useConnectionStore.getState().setTwitch("chat", "error", "private channel detail");
    useConnectionStore.getState().setTwitch("api", "error", "private API detail");
    show();
    fireEvent.click(screen.getByText("Twitch-API", { selector: "summary" }));
    await waitFor(() => expect(screen.getByTestId("conn-twitch-api").closest("details")).toHaveAttribute("open"));
    expect(screen.queryByText("private channel detail")).not.toBeInTheDocument();
    expect(screen.queryByText("private API detail")).not.toBeInTheDocument();
  });
});
