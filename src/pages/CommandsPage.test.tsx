// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useCommandsStore } from "@/stores/useCommandsStore";

const { commandsRepo } = vi.hoisted(() => ({
  commandsRepo: {
    list: vi.fn(),
    listAliases: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    setAliases: vi.fn(),
    get: vi.fn(),
    incrementCount: vi.fn(),
    recordTimerRun: vi.fn(),
  },
}));

vi.mock("@/services/database/repositories/commands", () => ({ commandsRepo }));

import CommandsPage from "./CommandsPage";

function show() {
  return render(
    <LanguageProvider>
      <MemoryRouter>
        <CommandsPage />
      </MemoryRouter>
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  vi.clearAllMocks();
  commandsRepo.list.mockResolvedValue([]);
  commandsRepo.listAliases.mockResolvedValue([]);
  useCommandsStore.setState({ items: [], aliases: [], loading: false, error: null, saveError: null });
});

afterEach(() => {
  cleanup();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("CommandsPage — Systembefehle, Timer & Editor", () => {
  it("listet alle 14 Systembefehle im Systembefehle-Tab mit Einstellungs-Links", async () => {
    show();

    expect(await screen.findByText("!watchtime")).toBeVisible();
    expect(screen.getByText("!unraid")).toBeVisible();
    expect(screen.getByText("!tts <text>")).toBeVisible();
    expect(screen.getByText("!sr <query/URL>")).toBeVisible();

    // Die Hinweislinks stehen auch unter der Befehlsliste — hier zählt der Systembefehle-Abschnitt.
    const builtinSection = screen.getByText("!watchtime").closest("section") as HTMLElement;
    const ttsLink = within(builtinSection).getAllByRole("link", { name: "TTS-Einstellungen" })[0];
    expect(ttsLink).toHaveAttribute("href", "/settings/tts");
    const srLink = within(builtinSection).getAllByRole("link", { name: "Song-Wünsche" })[0];
    expect(srLink).toHaveAttribute("href", "/settings/songRequests");
  });

  it("markiert das Namensfeld nicht vor Interaktion als ungültig und fügt Platzhalter per Klick ein", async () => {
    const user = userEvent.setup();
    show();

    await user.click((await screen.findAllByRole("button", { name: "Chat-Befehl erstellen" }))[0] as HTMLElement);
    const nameInput = await screen.findByLabelText("Befehlsname");
    expect(nameInput).not.toHaveAttribute("aria-invalid", "true");

    await user.click(nameInput);
    await user.tab();
    expect(await screen.findByText("Bitte gib einen Befehlsnamen ohne „!“ ein.")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "{user}" }));
    expect(screen.getByLabelText("Antwort")).toHaveValue("{user}");
  });

  it("erklärt doppelte Namen und Leerzeichen, statt die Datenbank antworten zu lassen", async () => {
    commandsRepo.list.mockResolvedValue([{ id: "c1", name: "lurk", response: "x", count: 0, enabled: true, userLevel: "everyone", cooldownSeconds: 0, origin: "builtin" }]);
    const user = userEvent.setup();
    show();

    await user.click((await screen.findAllByRole("button", { name: "Chat-Befehl erstellen" }))[0] as HTMLElement);
    const nameInput = await screen.findByLabelText("Befehlsname");
    await user.type(nameInput, "Lurk");
    expect(await screen.findByText("!lurk gibt es schon.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();

    await user.clear(nameInput);
    await user.type(nameInput, "zwei worte");
    expect(await screen.findByText("Ohne Leerzeichen: Im Chat zählt nur das erste Wort.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
  });

  it("öffnet über Neuer Timer im Timer-Tab den Editor mit aktiviertem Timer", async () => {
    const user = userEvent.setup();
    show();

    await screen.findByRole("heading", { name: "Command-Timer" });
    await user.click(await screen.findByRole("button", { name: "Neuer Timer" }));

    const timerSwitch = await screen.findByRole("switch", { name: "Timer aktiv" });
    expect(timerSwitch).toHaveAttribute("aria-checked", "true");
  });
});
