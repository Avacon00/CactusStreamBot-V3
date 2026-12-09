// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useUiStore } from "@/stores/useUiStore";
import { DeckConnection, DeckHeroHint } from "./deck-connection";
const state = vi.hoisted(() => ({ status: { paired: false, connected: false } as { paired: boolean; connected: boolean } | null, enabled: true, dismissed: false, error: null as string | null, dismiss: vi.fn().mockResolvedValue(undefined) }));
const service = vi.hoisted(() => ({ pair: vi.fn(), unpair: vi.fn() }));
vi.mock("@/hooks/use-deck", () => ({ useDeck: () => state }));
vi.mock("@/services/devices/deck", () => ({ deckService: service }));
beforeEach(() => {
  Object.assign(state, { status: { paired: false, connected: false }, enabled: true, dismissed: false, error: null });
  useUiStore.setState({ streamerMode: false });
  service.pair.mockReset().mockResolvedValue({ code: "SECRET-PAIR", expiresAtMs: 2000000000000 });
  service.unpair.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);
function show(content = <DeckConnection />) {
  localStorage.setItem("cactus.lang.v3", "de");
  return render(<LanguageProvider><MemoryRouter>{content}</MemoryRouter></LanguageProvider>);
}
describe("Stream Deck dashboard", () => {
  it.each([
    { Name: "unpaired", paired: false, connected: false, detail: "Das Plugin ist noch nicht gekoppelt" },
    { Name: "paired offline", paired: true, connected: false, detail: "Gekoppelt – Plugin offline" },
    { Name: "connected", paired: true, connected: true, detail: "Verbunden" },
  ])("shows gateway state: $Name", ({ paired, connected, detail }) => {
    state.status = { paired, connected }; show();
    expect(screen.getAllByText(detail).length).toBeGreaterThan(0);
    expect(screen.getByRole("status")).toBeVisible();
    expect(screen.getByTestId("conn-stream-deck").querySelector("svg")).toBeInTheDocument();
  });
  it("keeps paired offline devices paired and opens settings", () => {
    state.status = { paired: true, connected: false }; show();
    expect(screen.getByText("Gekoppelt – Plugin offline")).toBeVisible();
    expect(screen.queryByText("Das Plugin ist noch nicht gekoppelt")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Einstellungen" })).toHaveAttribute("href", "/settings/localControl");
    expect(screen.getByRole("status")).not.toHaveTextContent(/^Verbunden$/);
  });
  it("does not offer pairing before status is known", () => {
    state.status = null; show();
    expect(screen.getByText("Status wird abgefragt")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Jetzt koppeln" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Einstellungen" })).toBeVisible();
  });
  it("shows unavailable instead of a stale connected status", () => {
    state.status = { paired: true, connected: true }; state.error = "private gateway failure"; show();
    expect(screen.getByText("Status nicht verfügbar")).toBeVisible();
    expect(screen.getByRole("status")).not.toHaveTextContent(/^Verbunden$/);
    expect(screen.queryByText("private gateway failure")).not.toBeInTheDocument();
  });
  it("pairs in settings and hides the code in streamer mode", async () => {
    const view = show(<DeckConnection pairing />);
    fireEvent.click(screen.getByRole("button", { name: "Jetzt koppeln" }));
    expect(await screen.findByText("SECRET-PAIR")).toBeVisible();
    useUiStore.setState({ streamerMode: true });
    view.rerender(<LanguageProvider><MemoryRouter><DeckConnection pairing /></MemoryRouter></LanguageProvider>);
    expect(screen.queryByText("SECRET-PAIR")).not.toBeInTheDocument();
    expect(screen.getByText("Code im Streamer-Modus verborgen")).toBeVisible();
    expect(screen.getByText(/com\.cactusstreambot\.deck\.sdPlugin/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Plugin-Ordner öffnen" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Code anzeigen" }));
    expect(screen.getByText("SECRET-PAIR")).toBeVisible();
  });
  it("unpairs a paired offline device in settings", async () => {
    state.status = { paired: true, connected: false }; show(<DeckConnection pairing />);
    fireEvent.click(screen.getByRole("button", { name: "Entkoppeln" }));
    expect(await screen.findByRole("button", { name: "Entkoppeln" })).toBeVisible();
    expect(service.unpair).toHaveBeenCalledOnce();
    expect(service.pair).not.toHaveBeenCalled();
  });
  it("disables settings pairing when the integration is disabled", () => {
    state.enabled = false; show(<DeckConnection pairing />);
    expect(screen.getByRole("button", { name: "Jetzt koppeln" })).toBeDisabled();
  });
  it("renders a yellow hero warning with a real progress render slot before actions", () => {
    show(<DeckHeroHint progress={(paired) => <span>{paired ? "Setup paired" : "Setup pending"}</span>} />);
    const hint = screen.getByText("Dein Stream Deck ist noch nicht gekoppelt.").closest("[data-testid='deck-hero-hint']");
    expect(hint).toHaveClass("tint-gelb", "bg-[var(--tint-f)]");
    expect(hint?.querySelector("svg")).toBeInTheDocument();
    expect(screen.getByText("Setup pending")).toBeVisible();
    expect(screen.getByText("Setup pending").compareDocumentPosition(screen.getByRole("link", { name: "Jetzt koppeln" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/2 von 6/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Später einrichten" }));
    expect(state.dismiss).toHaveBeenCalledOnce();
  });
  it.each([
    { Name: "disabled", enabled: false, dismissed: false, status: { paired: false, connected: false }, error: null },
    { Name: "dismissed", enabled: true, dismissed: true, status: { paired: false, connected: false }, error: null },
    { Name: "unknown", enabled: true, dismissed: false, status: null, error: null },
    { Name: "paired offline", enabled: true, dismissed: false, status: { paired: true, connected: false }, error: null },
    { Name: "unavailable", enabled: true, dismissed: false, status: { paired: false, connected: false }, error: "unavailable" },
  ])("suppresses the hero nudge: $Name", ({ Name: _Name, ...next }) => {
    Object.assign(state, next); expect(show(<DeckHeroHint />).container).toBeEmptyDOMElement();
  });
});
