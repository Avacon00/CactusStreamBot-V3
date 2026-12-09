// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useUiStore } from "@/stores/useUiStore";
import { useConnectionStore } from "@/stores/useConnectionStore";
const deck = vi.hoisted(() => ({ status: null as { paired: boolean; connected: boolean } | null, enabled: true, error: null as string | null }));
// Plattformsperren im Test aus, damit der YouTube-Pfad weiter geprüft wird.
vi.mock("@/lib/platform-locks", () => ({ isPlatformLocked: () => false }));
vi.mock("@/hooks/use-deck", () => ({ useDeck: () => deck }));
const remote = vi.hoisted(() => ({ status: null as { running: boolean; sessions: number } | null, error: null as string | null }));
vi.mock("@/hooks/use-remote-status", () => ({ useRemoteStatus: () => remote }));
import { AppSidebar } from "./app-sidebar";

function renderSidebar(initialPath = "/"): void {
  render(
    <LanguageProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[initialPath]}>
          <AppSidebar />
        </MemoryRouter>
      </TooltipProvider>
    </LanguageProvider>,
  );
}

beforeEach(() => {
  useConnectionStore.getState().resetAll();
  Object.assign(deck, { status: null, enabled: true, error: null });
  Object.assign(remote, { status: null, error: null });
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  useUiStore.setState({ sidebarCollapsed: false, streamerMode: false });
});

afterEach(() => {
  cleanup();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("AppSidebar", () => {
  it("rendert alle 9 Navigationslinks im ausgeklappten Zustand mit Layout-Klassen und aktiver Route", () => {
    renderSidebar("/commands");

    const links = within(screen.getByRole("navigation", { name: "Seitenbereiche" })).getAllByRole("link");
    expect(links).toHaveLength(9);
    for (const link of links) {
      expect(link).toHaveClass("flex", "items-center");
      expect(link).not.toHaveClass("justify-center");
    }

    const active = screen.getByRole("link", { name: "Chat-Befehle" });
    expect(active).toHaveAttribute("aria-current", "page");
  });

  it("behält im eingeklappten Zustand zentrierte Layout-Klassen und aria-current trotz TooltipTrigger asChild", () => {
    useUiStore.setState({ sidebarCollapsed: true });
    renderSidebar("/");

    const links = within(screen.getByRole("navigation", { name: "Seitenbereiche" })).getAllByRole("link");
    expect(links).toHaveLength(9);
    for (const link of links) {
      expect(link).toHaveClass("flex", "items-center", "justify-center", "mx-auto", "p-0");
      expect(link.className).not.toContain("=>");
    }

    const active = links.find((link) => link.getAttribute("href") === "/");
    expect(active).toBeDefined();
    expect(active).toHaveAttribute("aria-current", "page");
  });
});

describe("AppSidebar provider connections", () => {
  it("lists the providers in reference order, the phone last, and counts only the four live connections", () => {
    useConnectionStore.getState().setTwitch("chat", "connected");
    useConnectionStore.getState().setObs("connected");
    deck.status = { paired: true, connected: false };
    renderSidebar();
    const region = screen.getByRole("region", { name: "Verbindungszustände" });
    const buttons = within(region).getAllByRole("link");
    expect(buttons).toHaveLength(5);
    expect(buttons.map((button) => button.textContent?.split(":")[0])).toEqual(["Twitch", "OBS", "Stream Deck", "YouTube", "Handy"]);
    expect(within(region).getByText("2 von 4 aktiv")).toBeVisible();
    expect(buttons[0]).toHaveClass("tint-lila");
    expect(buttons[1]).toHaveClass("tint-blau");
    expect(buttons[2]).toHaveClass("tint-grau");
    expect(buttons[3]).toHaveClass("tint-rosa");
    expect(buttons[4]).toHaveClass("tint-gelb");
    expect(within(region).getByRole("link", { name: /Stream Deck: Gekoppelt – Plugin offline/ })).toBeVisible();
  });
  it("counts a live paired Deck as connected", () => {
    deck.status = { paired: true, connected: true }; renderSidebar();
    expect(screen.getByText("1 von 4 aktiv")).toBeVisible();
    expect(screen.getByRole("link", { name: "Stream Deck: Verbunden" })).toBeVisible();
  });
  it.each([
    { Name: "unknown", status: null, error: null, label: "Status wird abgefragt" },
    { Name: "unavailable", status: { paired: true, connected: true }, error: "private error", label: "Status nicht verfügbar" },
    { Name: "unpaired", status: { paired: false, connected: false }, error: null, label: "Das Plugin ist noch nicht gekoppelt" },
  ])("does not count an unconfirmed Deck: $Name", ({ status, error, label }) => {
    Object.assign(deck, { status, error }); renderSidebar();
    expect(screen.getByText("0 von 4 aktiv")).toBeVisible();
    expect(screen.getByRole("link", { name: `Stream Deck: ${label}` })).toBeVisible();
  });
  it("keeps all four provider states accessible when collapsed", () => {
    useUiStore.setState({ sidebarCollapsed: true });
    deck.status = { paired: true, connected: false }; renderSidebar();
    const region = screen.getByRole("region", { name: "Verbindungszustände" });
    expect(within(region).getAllByRole("link")).toHaveLength(5);
    expect(within(region).getByRole("link", { name: /Stream Deck: Gekoppelt – Plugin offline/ })).toBeVisible();
  });
});

describe("AppSidebar phone remote connection", () => {
  it.each([
    { Name: "unknown", status: null, error: null, label: "Handy: Handy-Fernsteuerung aus" },
    { Name: "unavailable", status: { running: true, sessions: 1 }, error: "private error", label: "Handy: Handy-Fernsteuerung aus" },
    { Name: "off", status: { running: false, sessions: 0 }, error: null, label: "Handy: Handy-Fernsteuerung aus" },
    { Name: "waiting", status: { running: true, sessions: 0 }, error: null, label: "Handy: Läuft, wartet auf ein Handy" },
    { Name: "connected", status: { running: true, sessions: 2 }, error: null, label: "Handy: Handy-Fernsteuerung: verbunden (2)" },
  ])("shows the honest state: $Name", ({ status, error, label }) => {
    Object.assign(remote, { status, error });
    renderSidebar();
    expect(screen.getByRole("link", { name: label })).toBeVisible();
  });

  it("links to the local control settings and never counts in the x of y total", () => {
    Object.assign(remote, { status: { running: true, sessions: 1 }, error: null });
    renderSidebar();
    expect(screen.getByRole("link", { name: /^Handy:/ })).toHaveAttribute("href", "/settings/localControl");
    expect(screen.getByText("0 von 4 aktiv")).toBeVisible();
  });
});

describe("AppSidebar — Verbindungs-Icons führen zur Einrichtung", () => {
  it("Twitch-Icon verlinkt auf die Konten und fordert den Twitch-Editor an", async () => {
    renderSidebar("/");
    const link = screen.getByRole("link", { name: /^Twitch:/ });
    expect(link).toHaveAttribute("href", "/settings/accounts");
    link.addEventListener("click", (e) => e.preventDefault());
    link.click();
    expect(useUiStore.getState().accountEditorRequest).toBe("twitch");
    useUiStore.getState().requestAccountEditor(null);
  });

  it("OBS und Stream Deck verlinken auf ihre Einstellungen ohne Editor-Anforderung", () => {
    renderSidebar("/");
    expect(screen.getByRole("link", { name: /^OBS:/ })).toHaveAttribute("href", "/settings/obs");
    expect(screen.getByRole("link", { name: /^Stream Deck:/ })).toHaveAttribute("href", "/settings/localControl");
  });
});
