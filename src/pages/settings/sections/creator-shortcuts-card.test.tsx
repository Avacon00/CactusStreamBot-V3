// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const launcher = vi.hoisted(() => ({
  config: vi.fn(), choices: vi.fn(), chooseFile: vi.fn(), save: vi.fn(), open: vi.fn(),
}));
vi.mock("@/services/creator-launcher", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/creator-launcher")>(),
  creatorLauncher: launcher,
}));

import { CreatorShortcutsCard } from "./creator-shortcuts-card";

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  launcher.config.mockResolvedValue({ defaultBrowser: null, entries: [] });
  launcher.choices.mockResolvedValue([
    { id: "firefox", name: "Firefox", kind: "browser", available: true },
  ]);
  launcher.save.mockImplementation(async (prefs) => prefs);
  launcher.open.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

function show(url = "/settings/localControl") {
  return render(<LanguageProvider><MemoryRouter initialEntries={[url]}><CreatorShortcutsCard /></MemoryRouter></LanguageProvider>);
}

it("speichert einen Social-Link mit seinem gewählten Browser und startet ihn erst nach dem Speichern", async () => {
  const user = userEvent.setup();
  show();
  await user.selectOptions(await screen.findByLabelText("Neuer Eintrag"), "instagram");
  await user.click(screen.getByRole("button", { name: "Hinzufügen" }));
  await user.selectOptions(screen.getByLabelText("Browser für Instagram"), "app:firefox");
  expect(screen.getByRole("button", { name: "Instagram testen" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Speichern" }));

  expect(launcher.save).toHaveBeenCalledWith({
    defaultBrowser: null,
    entries: [{
      id: expect.any(String), name: "Instagram", icon: "instagram",
      target: { kind: "web", url: "https://www.instagram.com/", browser: { kind: "selected", appId: "firefox" } },
    }],
  });
  await user.click(screen.getByRole("button", { name: "Instagram testen" }));
  expect(launcher.open).toHaveBeenCalledWith(launcher.save.mock.calls[0]?.[0].entries[0].id, undefined);
});

it("wählt Discord bei fehlender Installation über den nativen Dateidialog aus", async () => {
  const user = userEvent.setup();
  launcher.chooseFile.mockResolvedValue({ id: "picked-disc", name: "Discord.AppImage", kind: "program", available: true });
  show();
  await user.selectOptions(await screen.findByLabelText("Neuer Eintrag"), "discord");
  await user.click(screen.getByRole("button", { name: "Hinzufügen" }));
  expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Programm auswählen" }));
  expect(launcher.chooseFile).toHaveBeenCalledWith("program", "Programm auswählen");
  await user.click(screen.getByRole("button", { name: "Speichern" }));

  expect(launcher.save).toHaveBeenCalledWith({
    defaultBrowser: null,
    entries: [{
      id: expect.any(String), name: "Discord", icon: "discord",
      target: { kind: "app", appId: "picked-disc" },
    }],
  });
});

it("zeigt einen fehlenden ausgewählten Browser an und versucht beim Testen nur den gespeicherten Eintrag", async () => {
  const user = userEvent.setup();
  launcher.config.mockResolvedValue({
    defaultBrowser: { kind: "selected", appId: "chrome" },
    entries: [{ id: "ig", name: "Instagram", icon: "instagram", target: { kind: "web", url: "https://www.instagram.com/", browser: null } }],
  });
  launcher.open.mockRejectedValue(new Error("launcher-browser-missing"));
  show();
  expect(await screen.findByLabelText("Browser-Vorgabe")).toHaveValue("app:chrome");
  await user.click(screen.getByRole("button", { name: "Instagram testen" }));

  expect(launcher.open).toHaveBeenCalledExactlyOnceWith("ig", undefined);
  expect(await screen.findByRole("alert")).toHaveTextContent("Der gewählte Browser fehlt");
  expect(screen.getByRole("button", { name: "Browser neu auswählen" })).toBeEnabled();
});

it("übernimmt Umbenennen, Reihenfolge und Entfernen in die gespeicherten Einträge", async () => {
  const user = userEvent.setup();
  launcher.config.mockResolvedValue({
    defaultBrowser: null,
    entries: [
      { id: "ig", name: "Instagram", icon: "instagram", target: { kind: "web", url: "https://www.instagram.com/", browser: null } },
      { id: "discord", name: "Discord Web", icon: "discord", target: { kind: "web", url: "https://discord.com/app", browser: null } },
      { id: "studio", name: "YouTube Studio", icon: "youtube", target: { kind: "web", url: "https://studio.youtube.com/", browser: null } },
    ],
  });
  show();
  const name = (await screen.findAllByRole("textbox", { name: "Name" }))[0]!;
  await user.clear(name);
  await user.type(name, "Instagram Creator");
  await user.click(screen.getByRole("button", { name: "YouTube Studio nach oben" }));
  await user.click(screen.getByRole("button", { name: "YouTube Studio nach oben" }));
  await user.click(screen.getByRole("button", { name: "Discord Web entfernen" }));
  await user.click(screen.getByRole("button", { name: "Speichern" }));

  expect(launcher.save.mock.calls[0]?.[0].entries.map((entry: { id: string; name: string }) => [entry.id, entry.name])).toEqual([
    ["studio", "YouTube Studio"], ["ig", "Instagram Creator"],
  ]);
});

it("verhindert Speichern eines eigenen Links mit HTTP oder eingebetteten Zugangsdaten", async () => {
  const user = userEvent.setup();
  show();
  await user.selectOptions(await screen.findByLabelText("Neuer Eintrag"), "link");
  await user.click(screen.getByRole("button", { name: "Hinzufügen" }));
  const url = screen.getByLabelText("Webadresse");
  const save = screen.getByRole("button", { name: "Speichern" });
  for (const rejected of ["http://example.test", "https://user:pass@example.test"]) {
    await user.clear(url);
    await user.type(url, rejected);
    expect(url).toHaveAttribute("aria-invalid", "true");
    expect(save).toBeDisabled();
  }
  expect(launcher.save).not.toHaveBeenCalled();
  await user.clear(url);
  await user.type(url, "https://example.test/");
  expect(save).toBeEnabled();
});

it("setzt den Fokus nach dem Laden auf die Browser-Vorgabe aus dem Reparaturlink", async () => {
  show("/settings/localControl?focus=creator-default-browser");
  const browser = await screen.findByLabelText("Browser-Vorgabe");
  await waitFor(() => expect(browser).toHaveFocus());
});
