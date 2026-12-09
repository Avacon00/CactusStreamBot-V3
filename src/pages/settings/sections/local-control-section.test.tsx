// @vitest-environment jsdom
/**
 * LocalControl-Section — Klasse-E-Verdrahtung 13.11.2026:
 *
 * Deck: kein SDK/Plugin in der App ⇒ die Karte zeigt den wahren Zustand
 * („Getrennt" + SDK-Grenze), KEINEN Pairing-Knopf und keinen „checking"-
 * Spinner. Auswahl/Aktivierung bleiben als Vorbereitung persistierbar.
 *
 * Ko-fi: die Karte liest über kofiService.getConfig und schreibt über
 * kofiService.saveConfig (Validierung auf dem einzigen Persistenzpfad).
 * Der Test-Knopf ist der echte Aufrufer von publishEvent — ohne Betrag,
 * Fehler sichtbar, kein Scheinerfolg.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import userEvent from "@testing-library/user-event";
import type { SettingsValue } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useConnectionStore } from "@/stores/useConnectionStore";

const { settingsRepo, devicesService, kofiService, securityService, toastMock } = vi.hoisted(() => ({
  settingsRepo: { getAll: vi.fn(), set: vi.fn(), setMany: vi.fn() },
  devicesService: {
    keylightGetState: vi.fn(),
    keylightSetState: vi.fn(),
    getUlanzi: vi.fn(),
    saveUlanzi: vi.fn(),
    ulanziGetStats: vi.fn(),
    ulanziSendNotify: vi.fn(),
  },
  kofiService: { getConfig: vi.fn(), saveConfig: vi.fn(), publishEvent: vi.fn() },
  securityService: { listStoredKeys: vi.fn() },
  toastMock: { success: vi.fn(), error: vi.fn(), loading: vi.fn() },
}));

vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo }));
vi.mock("@/services/devices", () => ({ devicesService }));
vi.mock("@/services/kofi", () => ({ kofiService }));
vi.mock("@/services/security", () => ({ securityService }));
vi.mock("@/services/discord", () => ({
  discordService: { sendTest: vi.fn() },
  validateDiscordWebhookUrl: () => null,
}));
vi.mock("@/components/ui/toast", () => ({ toast: toastMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

vi.mock("@/services/devices/deck", () => ({ deckService: { status: vi.fn(async () => ({ paired: false, connected: false })), pair: vi.fn(), unpair: vi.fn() } }));

import { LocalControlSection } from "./local-control-section";

/** jsdom-Polyfills für Radix (Select/Tooltip) — nur Testinfrastruktur. */
beforeAll(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  const w = window as unknown as Record<string, unknown>;
  if (!w.ResizeObserver) {
    w.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  }
  if (!w.PointerEvent) {
    w.PointerEvent = class PointerEvent extends MouseEvent {};
  }
  const proto = Element.prototype as Element & {
    hasPointerCapture?: (id: number) => boolean;
    setPointerCapture?: (id: number) => void;
    releasePointerCapture?: (id: number) => void;
    scrollIntoView?: () => void;
  };
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
});

let persisted: Record<string, SettingsValue>;

beforeEach(() => {
  vi.clearAllMocks();
  persisted = {};
  settingsRepo.getAll.mockImplementation(async () => ({ ...persisted }));
  settingsRepo.set.mockResolvedValue(undefined);
  settingsRepo.setMany.mockImplementation(async (entries: ReadonlyArray<readonly [string, SettingsValue]>) => {
    Object.assign(persisted, Object.fromEntries(entries));
  });
  devicesService.getUlanzi.mockResolvedValue(null);
  devicesService.keylightGetState.mockResolvedValue(null);
  devicesService.ulanziGetStats.mockResolvedValue(null);
  devicesService.ulanziSendNotify.mockResolvedValue(undefined);
  securityService.listStoredKeys.mockResolvedValue([]);
  kofiService.getConfig.mockImplementation(async () => ({
    enabled: persisted["kofi.enabled"] === true,
    overlayUrl: typeof persisted["kofi.overlayUrl"] === "string" ? persisted["kofi.overlayUrl"] : "",
  }));
  kofiService.saveConfig.mockResolvedValue(undefined);
  kofiService.publishEvent.mockResolvedValue(undefined);
  useConnectionStore.getState().resetAll();
});

afterEach(() => {
  cleanup();
});

function renderSection(): void {
  render(
    <LanguageProvider>
      <TooltipProvider delayDuration={0}>
        <MemoryRouter><LocalControlSection /></MemoryRouter>
      </TooltipProvider>
    </LanguageProvider>,
  );
}

/** Card-Container zu einer Überschrift (CardTitle h3 → CardHeader → Card). */
function cardOf(heading: string): HTMLElement {
  const title = screen.getByRole("heading", { name: heading });
  const card = title.parentElement?.parentElement;
  if (!(card instanceof HTMLElement)) throw new Error(`Card „${heading}“ fehlt`);
  return card;
}

describe("DeckCard — Gateway-Pairing", () => {
  it("zeigt den ungepaarten Gateway-Zustand und bietet Pairing bei aktivierter Integration an", async () => {
    persisted["devices.deck.enabled"] = true;
    renderSection();
    const deck = cardOf("Stream-Deck-Integration");
    await waitFor(() => expect(within(deck).getByText("Das Plugin ist noch nicht gekoppelt")).toBeVisible());
    expect(within(deck).getByRole("button", { name: "Jetzt koppeln" })).toBeEnabled();
  });

  it("persistiert Auswahl und Aktivierung weiterhin als Vorbereitung", async () => {
    const user = userEvent.setup();
    renderSection();
    const deck = cardOf("Stream-Deck-Integration");

    await user.click(within(deck).getByRole("combobox", { name: "Integration" }));
    await user.click(await screen.findByRole("option", { name: "Elgato Stream Deck (lokal)" }));
    await waitFor(() =>
      expect(settingsRepo.setMany).toHaveBeenCalledWith([
        ["devices.deck.integration", "stream-deck"],
        ["devices.deck.enabled", false],
      ]),
    );

    await user.click(within(deck).getByRole("switch", { name: "Aktiviert" }));
    await waitFor(() =>
      expect(settingsRepo.setMany).toHaveBeenCalledWith([
        ["devices.deck.integration", "stream-deck"],
        ["devices.deck.enabled", true],
      ]),
    );
    expect(toastMock.success).toHaveBeenCalledWith("Gespeichert");
  });
});

describe("KofiCard — Service-Pfad statt Direktzugriff (Klasse E)", () => {
  it("liest den Bestand über kofiService.getConfig", async () => {
    persisted["kofi.enabled"] = true;
    persisted["kofi.overlayUrl"] = "https://ko-fi.com/overlay/abc";
    renderSection();
    const kofi = cardOf("Ko-fi");

    await waitFor(() => expect(kofiService.getConfig).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(within(kofi).getByRole("textbox", { name: "Overlay-URL" })).toHaveValue("https://ko-fi.com/overlay/abc"),
    );
    expect(within(kofi).getByRole("switch", { name: "Ko-fi-Overlay aktiv" })).toBeChecked();
  });

  it("speichert über kofiService.saveConfig — nicht direkt über settingsRepo", async () => {
    const user = userEvent.setup();
    persisted["kofi.enabled"] = true;
    renderSection();
    const kofi = cardOf("Ko-fi");
    await waitFor(() => expect(kofiService.getConfig).toHaveBeenCalled());

    const urlField = within(kofi).getByRole("textbox", { name: "Overlay-URL" });
    await user.clear(urlField);
    await user.type(urlField, "https://ko-fi.com/overlay/neu");
    await user.click(within(kofi).getByRole("button", { name: "Speichern" }));

    await waitFor(() =>
      expect(kofiService.saveConfig).toHaveBeenCalledExactlyOnceWith({
        enabled: true,
        overlayUrl: "https://ko-fi.com/overlay/neu",
      }),
    );
    // Der Kartenpfad darf die Keys nicht mehr am Dienst vorbei schreiben.
    const kofiWrites = settingsRepo.setMany.mock.calls.filter((call) =>
      (call[0] as ReadonlyArray<readonly [string, SettingsValue]>).some(([key]) => key.startsWith("kofi.")),
    );
    expect(kofiWrites).toHaveLength(0);
    expect(toastMock.success).toHaveBeenCalledWith("Gespeichert");
  });

  it("zeigt eine von saveConfig abgelehnte URL sichtbar und behält den Entwurf", async () => {
    const user = userEvent.setup();
    persisted["kofi.enabled"] = true;
    kofiService.saveConfig.mockRejectedValue(
      new Error('Ko-fi overlay URL is invalid: unsupported protocol "http:" (only https: is accepted)'),
    );
    renderSection();
    const kofi = cardOf("Ko-fi");
    await waitFor(() => expect(kofiService.getConfig).toHaveBeenCalled());

    const urlField = within(kofi).getByRole("textbox", { name: "Overlay-URL" });
    await user.clear(urlField);
    await user.type(urlField, "http://ko-fi.com/x");
    await user.click(within(kofi).getByRole("button", { name: "Speichern" }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1));
    expect(toastMock.error.mock.calls[0]?.[0]).toContain('unsupported protocol "http:"');
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(urlField).toHaveValue("http://ko-fi.com/x");
  });

  it("sendet ein Testereignis ohne Betrag über publishEvent und meldet Erfolg erst danach", async () => {
    const user = userEvent.setup();
    persisted["kofi.enabled"] = true;
    renderSection();
    const kofi = cardOf("Ko-fi");
    await waitFor(() => expect(kofiService.getConfig).toHaveBeenCalled());

    await user.click(within(kofi).getByRole("button", { name: "Testereignis senden" }));

    await waitFor(() => expect(kofiService.publishEvent).toHaveBeenCalledTimes(1));
    const event = kofiService.publishEvent.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(event.type).toBe("test");
    expect(event.text).toBe("CactusStreamBot V3 — Ko-fi-Testereignis (kein echter Betrag)");
    // Projektregel: keine erfundenen Beträge/Währungen — auch nicht im Test.
    expect(event).not.toHaveProperty("amount");
    expect(toastMock.success).toHaveBeenCalledWith("Testereignis an das Ko-fi-Overlay gesendet");
  });

  it("macht einen Gateway-Fehler sichtbar statt Scheinerfolg zu melden", async () => {
    const user = userEvent.setup();
    persisted["kofi.enabled"] = true;
    kofiService.publishEvent.mockRejectedValue(
      new Error('no pairing for overlay route "kofi" — pair it on the Overlays page first'),
    );
    renderSection();
    const kofi = cardOf("Ko-fi");
    await waitFor(() => expect(kofiService.getConfig).toHaveBeenCalled());

    await user.click(within(kofi).getByRole("button", { name: "Testereignis senden" }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1));
    expect(toastMock.error.mock.calls[0]?.[0]).toContain("Testereignis fehlgeschlagen");
    expect(toastMock.error.mock.calls[0]?.[0]).toContain('no pairing for overlay route "kofi"');
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("ohne Aktivierung ist der Test-Knopf gesperrt (kein Versand ins Leere)", async () => {
    renderSection();
    const kofi = cardOf("Ko-fi");
    await waitFor(() => expect(kofiService.getConfig).toHaveBeenCalled());
    expect(within(kofi).getByRole("button", { name: "Testereignis senden" })).toBeDisabled();
  });

  it("Ulanzi-Karte testet Verbindung und sendet Test-Nachricht mit Port", async () => {
    const user = userEvent.setup();
    devicesService.getUlanzi.mockResolvedValue({ host: "192.168.178.77", port: 8080, enabled: true });
    devicesService.saveUlanzi.mockResolvedValue(undefined);
    devicesService.ulanziGetStats.mockResolvedValue({ bat: 100 });
    devicesService.ulanziSendNotify.mockResolvedValue(undefined);

    renderSection();
    const ulanzi = cardOf("Ulanzi TC53");
    await waitFor(() => expect(within(ulanzi).getByLabelText("Host/IP")).toHaveValue("192.168.178.77"));
    expect(within(ulanzi).getByLabelText("Port")).toHaveValue("8080");

    await user.click(within(ulanzi).getByRole("button", { name: "Verbindung testen" }));
    await waitFor(() => expect(devicesService.ulanziGetStats).toHaveBeenCalledTimes(1));
    expect(toastMock.success).toHaveBeenCalledWith("Ulanzi erreichbar");

    await user.click(within(ulanzi).getByRole("button", { name: "Test-Nachricht" }));
    await waitFor(() =>
      expect(devicesService.ulanziSendNotify).toHaveBeenCalledWith({ text: "CactusStreamBot", duration: 5 }),
    );
    expect(toastMock.success).toHaveBeenCalledWith("Test-Nachricht an Ulanzi gesendet");
  });
});
