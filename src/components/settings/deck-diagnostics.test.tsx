// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useUiStore } from "@/stores/useUiStore";

const state = vi.hoisted(() => ({
  status: { paired: true, connected: true, lastSeenSecs: 5 } as { paired: boolean; connected: boolean; lastSeenSecs?: number | null } | null,
  enabled: true, dismissed: false, error: null as string | null, dismiss: vi.fn(),
}));
const gateway = vi.hoisted(() => ({ getInfo: vi.fn(), start: vi.fn() }));
const deckApi = vi.hoisted(() => ({ pair: vi.fn(), unpair: vi.fn(), status: vi.fn() }));
vi.mock("@/hooks/use-deck", () => ({ useDeck: () => state }));
vi.mock("@/services/gateway", () => ({ gatewayService: gateway }));
vi.mock("@/services/devices/deck", () => ({ deckService: deckApi }));

import { ageParts, DeckDiagnostics, deckDiagnosis } from "./deck-diagnostics";

const running = { running: true, port: 18455 };

describe("deckDiagnosis", () => {
  const paired = { paired: true, connected: true };
  it("names the first real cause and never guesses without data", () => {
    expect(deckDiagnosis({ gateway: null, status: paired, enabled: true })).toBe("unknown");
    expect(deckDiagnosis({ gateway: running, status: null, enabled: true })).toBe("unknown");
    expect(deckDiagnosis({ gateway: running, status: paired, enabled: null })).toBe("unknown");
    expect(deckDiagnosis({ gateway: { running: false }, status: paired, enabled: true })).toBe("gateway-stopped");
    expect(deckDiagnosis({ gateway: running, status: paired, enabled: false })).toBe("integration-off");
    expect(deckDiagnosis({ gateway: running, status: { paired: false, connected: false }, enabled: true })).toBe("not-paired");
    expect(deckDiagnosis({ gateway: running, status: { paired: true, connected: false }, enabled: true })).toBe("plugin-offline");
    expect(deckDiagnosis({ gateway: running, status: paired, enabled: true })).toBe("ok");
  });

  it("splits ages into the largest fitting unit", () => {
    expect(ageParts(5)).toEqual({ unit: "seconds", value: 5 });
    expect(ageParts(60)).toEqual({ unit: "minutes", value: 1 });
    expect(ageParts(7200)).toEqual({ unit: "hours", value: 2 });
    expect(ageParts(3 * 86_400 + 10)).toEqual({ unit: "days", value: 3 });
  });
});

describe("DeckDiagnostics", () => {
  beforeEach(() => {
    localStorage.setItem(LANG_STORAGE_KEY, "de");
    useUiStore.setState({ streamerMode: false });
    Object.assign(state, { status: { paired: true, connected: true, lastSeenSecs: 5 }, enabled: true, error: null });
    gateway.getInfo.mockReset().mockResolvedValue(running);
    gateway.start.mockReset().mockResolvedValue(running);
    deckApi.pair.mockReset().mockResolvedValue({ code: "ABCD-EFGH:18455", expiresAtMs: 2_000_000_000_000 });
    deckApi.unpair.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => {
    cleanup();
    localStorage.removeItem(LANG_STORAGE_KEY);
  });

  function show() {
    return render(<LanguageProvider><MemoryRouter><DeckDiagnostics /></MemoryRouter></LanguageProvider>);
  }

  it("shows the real values and the matching verdict", async () => {
    show();
    const rows = await screen.findByText("läuft auf Port 18455");
    expect(rows).toBeVisible();
    expect(screen.getByText("vor 5 s")).toBeVisible();
    expect(screen.getByText("online")).toBeVisible();
    expect(screen.getByTestId("deck-diagnosis")).toHaveTextContent("Alles in Ordnung");
  });

  it("explains an offline plugin with the last contact", async () => {
    Object.assign(state, { status: { paired: true, connected: false, lastSeenSecs: 300 } });
    show();
    expect(await screen.findByText("vor 5 min")).toBeVisible();
    expect(screen.getByTestId("deck-diagnosis")).toHaveTextContent("meldet sich nicht");
  });

  it("shows unknown instead of guessing when the status query failed", async () => {
    Object.assign(state, { status: null, error: "ipc down" });
    show();
    expect((await screen.findAllByText("unbekannt")).length).toBeGreaterThan(0);
    expect(screen.getByTestId("deck-diagnosis")).toHaveTextContent("noch nicht bekannt");
  });

  it("asks before repairing, then revokes the old pairing and shows a new code", async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText("läuft auf Port 18455");
    await user.click(screen.getByRole("button", { name: "Stream Deck reparieren" }));
    expect(deckApi.unpair).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Ja, neu koppeln" }));
    await vi.waitFor(() => expect(deckApi.pair).toHaveBeenCalledTimes(1));
    expect(deckApi.unpair).toHaveBeenCalledTimes(1);
    expect(gateway.start).not.toHaveBeenCalled();
  });

  it("does not repair when the user cancels", async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText("läuft auf Port 18455");
    await user.click(screen.getByRole("button", { name: "Stream Deck reparieren" }));
    await user.click(screen.getByRole("button", { name: "Abbrechen" }));
    expect(deckApi.unpair).not.toHaveBeenCalled();
    expect(deckApi.pair).not.toHaveBeenCalled();
  });

  it("starts a stopped gateway first and treats 'nothing was paired' as fine", async () => {
    Object.assign(state, { status: { paired: false, connected: false, lastSeenSecs: null } });
    gateway.getInfo.mockResolvedValue({ running: false });
    deckApi.unpair.mockRejectedValue(new Error("not-paired: no Stream Deck is paired"));
    const user = userEvent.setup();
    show();
    await screen.findByText("gestoppt");
    await user.click(screen.getByRole("button", { name: "Stream Deck reparieren" }));
    await user.click(screen.getByRole("button", { name: "Ja, neu koppeln" }));
    await vi.waitFor(() => expect(deckApi.pair).toHaveBeenCalledTimes(1));
    expect(gateway.start).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("ABCD-EFGH:18455")).toBeVisible();
  });

  it("hides the code in streamer mode until it is revealed", async () => {
    Object.assign(state, { status: { paired: false, connected: false, lastSeenSecs: null } });
    useUiStore.setState({ streamerMode: true });
    const user = userEvent.setup();
    show();
    await screen.findByText("läuft auf Port 18455");
    await user.click(screen.getByRole("button", { name: "Stream Deck reparieren" }));
    await user.click(screen.getByRole("button", { name: "Ja, neu koppeln" }));
    const box = await screen.findByTestId("deck-pairing-code");
    expect(within(box).queryByText("ABCD-EFGH:18455")).not.toBeInTheDocument();
    await user.click(within(box).getByRole("button", { name: "Code anzeigen" }));
    expect(within(box).getByText("ABCD-EFGH:18455")).toBeVisible();
  });
});
