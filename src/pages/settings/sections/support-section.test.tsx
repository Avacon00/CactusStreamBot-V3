// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { SupportSection } from "./support-section";

const factoryReset = vi.hoisted(() => vi.fn());

vi.mock("@/components/settings/deck-diagnostics", () => ({ DeckDiagnostics: () => null }));
vi.mock("@/components/settings/storage-health-panel", () => ({ StorageHealthPanel: () => null }));
vi.mock("./update-card", () => ({ UpdateCard: () => null }));
vi.mock("@/services/app", () => ({
  appService: {
    version: async () => ({ version: "3.0.0", tauri: "2" }),
    path: async () => "/app",
    factoryReset,
  },
}));

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  factoryReset.mockReset().mockResolvedValue(undefined);
});

afterEach(cleanup);

function renderSupport() {
  return render(
    <LanguageProvider>
      <MemoryRouter>
        <SupportSection />
      </MemoryRouter>
    </LanguageProvider>,
  );
}

it("warnt vor Datenverlust und startet beim Abbrechen keinen Reset", async () => {
  const user = userEvent.setup();
  renderSupport();

  await user.click(screen.getByRole("button", { name: "Reset CactusBot" }));
  const dialog = screen.getByRole("dialog", { name: "CactusBot zurücksetzen?" });
  expect(dialog).toHaveTextContent("dauerhaft gelöscht");
  expect(dialog).toHaveTextContent("lokale Backups");
  expect(factoryReset).not.toHaveBeenCalled();

  const cancel = within(dialog).getByRole("button", { name: "Abbrechen" });
  expect(cancel).toHaveFocus();
  await user.click(cancel);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(factoryReset).not.toHaveBeenCalled();
});

it("startet den Reset erst mit der ausdrücklichen Löschbestätigung", async () => {
  const user = userEvent.setup();
  renderSupport();

  await user.click(screen.getByRole("button", { name: "Reset CactusBot" }));
  const dialog = screen.getByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "Daten löschen und neu starten" }));
  expect(factoryReset).toHaveBeenCalledTimes(1);
});
