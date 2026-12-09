// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_APPEARANCE, DEFAULT_AUDIO, type AppSettings } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { ThemeProvider } from "@/components/theme-provider";
import { decomposeAppSettings, useSettingsStore } from "@/stores/useSettingsStore";

const { settingsRepo } = vi.hoisted(() => ({
  settingsRepo: {
    getAll: vi.fn(),
    set: vi.fn(),
    setMany: vi.fn(),
  },
}));

vi.mock("@tauri-apps/plugin-autostart", () => ({
  isEnabled: vi.fn(async () => false),
  enable: vi.fn(async () => undefined),
  disable: vi.fn(async () => undefined),
}));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo }));
const { version } = vi.hoisted(() => ({ version: vi.fn() }));
vi.mock("@/services/app", () => ({ appService: { version } }));
// Die Kürz-Zeile liest die Einstellungen selbst (eigener Test); hier würde sie die Zählung der Ladeversuche verfälschen.
vi.mock("./shorten-links-row", () => ({ ShortenLinksRow: () => null }));

import { AppearanceSection } from "./appearance-section";

const SAMPLE_SETTINGS: AppSettings = {
  appearance: { ...DEFAULT_APPEARANCE },
  audio: { ...DEFAULT_AUDIO },
  dashboard: { layout: [] },
};

function resetSettingsStore(): void {
  useSettingsStore.setState({
    settings: null,
    draft: null,
    loading: false,
    error: null,
    saveError: null,
    isDirty: false,
  });
}

function show() {
  return render(
    <LanguageProvider>
      <ThemeProvider>
        <AppearanceSection />
      </ThemeProvider>
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  vi.clearAllMocks();
  version.mockResolvedValue({ version: "3.0.0", tauri: "2", portable: false });
  resetSettingsStore();
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  resetSettingsStore();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("AppearanceSection Ladefehler-Fallback", () => {
  it("zeigt bei Ladefehler eine Fehlermeldung mit Retry statt einer Endlos-Ladeschleife", async () => {
    settingsRepo.getAll.mockRejectedValueOnce(new Error("DB offline"));
    show();

    expect(await screen.findByText(/DB offline/)).toBeVisible();
    // Wichtig: load() darf nach fehlgeschlagenem Versuch nicht unendlich neu feuern.
    expect(settingsRepo.getAll).toHaveBeenCalledTimes(1);

    settingsRepo.getAll.mockResolvedValueOnce(
      Object.fromEntries(decomposeAppSettings(SAMPLE_SETTINGS)),
    );

    await userEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    await waitFor(() => expect(settingsRepo.getAll).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Darstellung")).toBeVisible();
    expect(screen.queryByText(/Lorem ipsum/)).not.toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Schriftgröße" })).toBeVisible();
  });
});

it("speichert Glas und Kaktus einzeln und lädt die getroffene Auswahl wieder", async () => {
  const persisted = Object.fromEntries(decomposeAppSettings(SAMPLE_SETTINGS));
  settingsRepo.getAll.mockImplementation(async () => ({ ...persisted }));
  settingsRepo.setMany.mockImplementation(async (entries) => {
    Object.assign(persisted, Object.fromEntries(entries));
  });
  const view = show();
  const user = userEvent.setup();

  await user.click(await screen.findByRole("radio", { name: "Mattglas" }));
  await waitFor(() => expect(settingsRepo.setMany).toHaveBeenNthCalledWith(1, [["appearance.glassLevel", "frosted"]]));
  expect(document.documentElement).toHaveAttribute("data-glass-level", "frosted");
  await user.click(screen.getByRole("switch", { name: "Interaktiver Kaktus" }));
  await waitFor(() => expect(settingsRepo.setMany).toHaveBeenNthCalledWith(2, [["appearance.cactusMotion", false]]));

  view.unmount();
  resetSettingsStore();
  show();
  expect(await screen.findByRole("radio", { name: "Mattglas" })).toBeChecked();
  expect(screen.getByRole("switch", { name: "Interaktiver Kaktus" })).not.toBeChecked();
});

it("schaltet den Kaktus-Mauszeiger sofort aus und übernimmt die Wahl nach erneutem Laden", async () => {
  const persisted = Object.fromEntries(decomposeAppSettings(SAMPLE_SETTINGS));
  settingsRepo.getAll.mockImplementation(async () => ({ ...persisted }));
  settingsRepo.setMany.mockImplementation(async (entries) => {
    Object.assign(persisted, Object.fromEntries(entries));
  });
  const user = userEvent.setup();
  const view = show();
  const toggle = await screen.findByRole("switch", { name: "Kaktus-Mauszeiger" });
  expect(toggle).toBeChecked();
  await user.click(toggle);
  await waitFor(() => expect(settingsRepo.setMany).toHaveBeenCalledWith([["appearance.cactusCursor", false]]));
  expect(document.documentElement).not.toHaveAttribute("data-cactus-cursor");

  view.unmount();
  resetSettingsStore();
  show();
  expect(await screen.findByRole("switch", { name: "Kaktus-Mauszeiger" })).not.toBeChecked();
});

describe("Schriftgröße-Stufen", () => {
  it("bietet 80 bis 120 % in 5er-Schritten und rundet Zwischenwerte auf die nächste Stufe", async () => {
    const { FONT_STEPS, nearestFontStep } = await import("./appearance-section");
    expect(FONT_STEPS).toEqual([80, 85, 90, 95, 100, 105, 110, 115, 120]);
    expect(nearestFontStep(87)).toBe(85);
    expect(nearestFontStep(88)).toBe(90);
    expect(nearestFontStep(50)).toBe(80);
    expect(nearestFontStep(200)).toBe(120);
  });
});

describe("Sofort speichern bei Schriftgröße und Farbschema", () => {
  it("speichert eine Schriftgrößen-Stufe beim Klick, ohne Speichern-Knopf", async () => {
    settingsRepo.getAll.mockResolvedValue(Object.fromEntries(decomposeAppSettings(SAMPLE_SETTINGS)));
    settingsRepo.setMany.mockResolvedValue(undefined);
    show();
    await userEvent.click(await screen.findByRole("radio", { name: "120 %" }));
    await waitFor(() => expect(settingsRepo.setMany).toHaveBeenCalled());
    const saved = settingsRepo.setMany.mock.calls.at(-1)?.[0] as Array<[string, unknown]>;
    expect(saved.find(([key]) => key === "appearance.fontSize")?.[1]).toBe(120);
  });

  it("speichert das Farbschema beim Klick", async () => {
    settingsRepo.getAll.mockResolvedValue(Object.fromEntries(decomposeAppSettings(SAMPLE_SETTINGS)));
    settingsRepo.setMany.mockResolvedValue(undefined);
    show();
    await userEvent.click(await screen.findByRole("radio", { name: "Dunkel" }));
    await waitFor(() => expect(settingsRepo.setMany).toHaveBeenCalled());
    const saved = settingsRepo.setMany.mock.calls.at(-1)?.[0] as Array<[string, unknown]>;
    expect(saved.find(([key]) => key === "appearance.theme")?.[1]).toBe("dark");
  });

  it("zeigt den Autostart auch in der portablen Ausgabe, dort mit Hinweis auf den Ordner", async () => {
    settingsRepo.getAll.mockResolvedValue(Object.fromEntries(decomposeAppSettings(SAMPLE_SETTINGS)));
    show();
    expect(await screen.findByRole("switch", { name: "Mit System starten" })).toBeInTheDocument();
    expect(screen.getByText(/beim Anmelden am Betriebssystem/)).toBeVisible();
    cleanup();
    version.mockResolvedValue({ version: "3.0.0", tauri: "2", portable: true });
    show();
    expect(await screen.findByRole("switch", { name: "Mit System starten" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/aus diesem Ordner/)).toBeVisible());
    expect(screen.queryByText(/beim Anmelden am Betriebssystem/)).not.toBeInTheDocument();
  });
});
