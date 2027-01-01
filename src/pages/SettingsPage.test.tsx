// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter, Outlet, Route, RouterProvider, Routes, createMemoryRouter } from "react-router";
import { UnsavedChangesGuard } from "@/components/layout/unsaved-changes-guard";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

// Abschnitte werden hier als schlanke Platzhalter gemockt — geprüft wird die
// SettingsPage-Navigation inkl. seitenübergreifender Suchhinweise.
const { saveAccount } = vi.hoisted(() => ({ saveAccount: vi.fn() }));
vi.mock("./settings/sections/accounts-section", async () => {
  const { useState } = await import("react");
  const { useRegisterDirty } = await import("@/stores/useUnsavedStore");
  return {
    AccountsSection: () => {
      const [draft, setDraft] = useState("");
      useRegisterDirty("settings.accounts.twitch", draft !== "", {
        onSave: async () => {
          if (!(await saveAccount(draft))) return false;
          setDraft("");
          return true;
        },
        onReset: () => setDraft(""),
      });
      return <div>AccountsMock <input aria-label="Konten-Testentwurf" value={draft} onChange={(e) => setDraft(e.target.value)} /></div>;
    },
  };
});
vi.mock("./settings/sections/obs-section", () => ({ ObsSection: () => <div>ObsMock</div> }));
vi.mock("./settings/sections/appearance-section", () => ({ AppearanceSection: () => <div>AppearanceMock</div> }));
vi.mock("./settings/sections/loyalty-section", () => ({ LoyaltySection: () => <div>LoyaltyMock</div> }));
vi.mock("./settings/sections/audio-section", () => ({ AudioSection: () => <div>AudioMock</div> }));
vi.mock("./settings/sections/tts-section", () => ({ TtsSection: () => <div>TtsMock</div> }));
vi.mock("./settings/sections/song-requests-section", () => ({ SongRequestsSection: () => <div>SongRequestsMock</div> }));
vi.mock("./settings/sections/security-section", () => ({ SecuritySection: () => <div>SecurityMock</div> }));
vi.mock("./settings/sections/backup-section", () => ({ BackupSection: () => <div>BackupMock</div> }));
vi.mock("./settings/sections/local-control-section", () => ({ LocalControlSection: () => <div>LocalControlMock <h3 id="creator-shortcuts" tabIndex={-1}>Creator-Schnellzugriff</h3></div> }));
vi.mock("./settings/sections/cloud-sync-section", () => ({ CloudSyncSection: () => <div>CloudSyncMock</div> }));
vi.mock("./settings/sections/support-section", () => ({ SupportSection: () => <div>SupportMock</div> }));

import SettingsPage from "./SettingsPage";

function show(initial = "/settings") {
  return render(
    <LanguageProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[initial]}>
          <Routes>
            <Route path="/settings/:section?" element={<SettingsPage />} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
});

afterEach(() => {
  cleanup();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("SettingsPage Suche & Cross-Page-Hinweise", () => {
  it("öffnet Loyalty per Deep-Link und über die Suche, ohne andere Bereiche zu schließen", async () => {
    const user = userEvent.setup();
    show("/settings/loyalty");

    const loyaltyNav = screen.getByRole("navigation", { name: "Einstellungen" });
    expect(screen.getByText("LoyaltyMock")).toBeVisible();
    const search = screen.getByRole("searchbox");
    await user.type(search, "oauth{Enter}");
    expect(await screen.findByText("AccountsMock")).toBeVisible();
    await user.clear(search);
    await user.type(search, "!redeem{Enter}");
    expect(within(loyaltyNav).getByRole("button", { name: "Loyalty & Engagement", current: "page" })).toBeVisible();
    expect(screen.getByText("LoyaltyMock")).toBeVisible();
    expect(screen.getByText("AccountsMock")).toBeVisible();
  });

  it("zeigt bei Suchen nach Feature-Begriffen außerhalb der Einstellungen Links auf die Zielseiten", async () => {
    const user = userEvent.setup();
    show();

    const input = screen.getByPlaceholderText("Einstellungsabschnitt suchen");
    await user.type(input, "overlay");

    expect(await screen.findByText("Passende Bereiche außerhalb der Einstellungen")).toBeVisible();
    const link = screen.getByRole("link", { name: "Overlays & Browser-Quellen" });
    expect(link).toHaveAttribute("href", "/overlays");
  });
});

it.each([
  ["Handy", "Cactus Local Control / Deck-Geräte", "LocalControlMock"],
  ["Smartphone", "Cactus Local Control / Deck-Geräte", "LocalControlMock"],
  ["Fernsteuerung", "Cactus Local Control / Deck-Geräte", "LocalControlMock"],
  ["Tonspur", "Audio & Ausgabe", "AudioMock"],
  ["Monitoring", "Audio & Ausgabe", "AudioMock"],
])("öffnet den passenden Abschnitt für %s und fokussiert die Überschrift", async (query, title, content) => {
  const user = userEvent.setup();
  show();
  await user.type(screen.getByRole("searchbox"), query + "{Enter}");
  expect(await screen.findByText(content)).toBeVisible();
  await waitFor(() => expect(screen.getByRole("heading", { name: (name) => name.includes(title) })).toHaveFocus());
});

it("fokussiert den Creator-Schnellzugriff über den Direktlink", async () => {
  show("/settings/localControl?focus=creator-shortcuts");
  await waitFor(() => expect(screen.getByRole("heading", { name: "Creator-Schnellzugriff" })).toHaveFocus());
});

it("behält den Entwurf beim Abschnittssprung und fragt beim Verlassen der Einstellungen", async () => {
  const user = userEvent.setup();
  const router = createMemoryRouter([{
    element: <><Link to="/commands">Befehle öffnen</Link><UnsavedChangesGuard /><Outlet /></>,
    children: [
      { path: "/settings", element: <SettingsPage /> },
      { path: "/settings/:section", element: <SettingsPage /> },
      { path: "/commands", element: <h1>Befehle</h1> },
    ],
  }], { initialEntries: ["/settings"] });
  render(<LanguageProvider><TooltipProvider><RouterProvider router={router} /></TooltipProvider></LanguageProvider>);

  await user.type(screen.getByRole("textbox", { name: "Konten-Testentwurf" }), "Entwurf");
  await user.type(screen.getByRole("searchbox"), "Darstellung{Enter}");

  expect(router.state.location.pathname).toBe("/settings/appearance");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Konten-Testentwurf" })).toHaveValue("Entwurf");
  await waitFor(() => expect(screen.getByRole("heading", { name: /Erscheinungsbild/ })).toHaveFocus());

  await user.click(screen.getByRole("link", { name: "Befehle öffnen" }));
  expect(await screen.findByRole("dialog", { name: "Ungespeicherte Änderungen" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/settings/appearance");
});

it("schließt Konten nach fehlgeschlagenem Speichern erst mit Verwerfen", async () => {
  saveAccount.mockResolvedValue(false);
  const user = userEvent.setup();
  show();
  await user.type(screen.getByRole("textbox", { name: "Konten-Testentwurf" }), "Entwurf");
  const accordion = within(screen.getByRole("heading", { name: /Streaming-Plattformen/ })).getByRole("button");
  await user.click(accordion);
  const dialog = await screen.findByRole("dialog", { name: "Ungespeicherte Änderungen" });
  await user.click(within(dialog).getByRole("button", { name: "Speichern" }));
  expect(saveAccount).toHaveBeenCalledWith("Entwurf");
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Verwerfen" })).toBeEnabled());
  expect(screen.getByRole("textbox", { name: "Konten-Testentwurf", hidden: true })).toHaveValue("Entwurf");
  await user.click(within(dialog).getByRole("button", { name: "Verwerfen" }));
  expect(screen.queryByText("AccountsMock")).not.toBeInTheDocument();
});

it("klappt den Bereich nach bestätigtem Speichern zusammen", async () => {
  saveAccount.mockResolvedValue(true);
  const user = userEvent.setup();
  show();
  await user.type(screen.getByRole("textbox", { name: "Konten-Testentwurf" }), "Entwurf");
  const accordion = within(screen.getByRole("heading", { name: /Streaming-Plattformen/ })).getByRole("button");
  await user.click(accordion);
  const dialog = await screen.findByRole("dialog", { name: "Ungespeicherte Änderungen" });
  await user.click(within(dialog).getByRole("button", { name: "Speichern" }));

  expect(saveAccount).toHaveBeenCalledWith("Entwurf");
  await waitFor(() => expect(accordion).toHaveAttribute("aria-expanded", "false"));
  expect(screen.queryByText("AccountsMock")).not.toBeInTheDocument();
});
