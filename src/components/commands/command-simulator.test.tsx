// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CommandWithTimer } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { CommandHelp } from "./command-help";
import { CommandSimulator } from "./command-simulator";

const command = {
  id: "c1",
  name: "!gegossen",
  response: "@{user}: Der Kaktus wurde {count}-mal gegossen! {text} {game}",
  enabled: true,
  userLevel: "everyone",
  cooldownSeconds: 5,
  origin: "custom",
  count: 4,
} as unknown as CommandWithTimer;

beforeEach(() => localStorage.setItem(LANG_STORAGE_KEY, "de"));
afterEach(() => {
  cleanup();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("CommandSimulator (Prototyp-Aufbau)", () => {
  const second = { ...command, id: "c2", name: "liebe", response: "Liebe für {user}" } as unknown as CommandWithTimer;
  const first = { ...command, id: "c1", name: "willkommen", response: "Hallo {user}" } as unknown as CommandWithTimer;

  it("zeigt die Überschrift auch ohne Befehle und erklärt den leeren Zustand darin", () => {
    render(<LanguageProvider><CommandSimulator commands={[]} /></LanguageProvider>);
    expect(screen.getByRole("heading", { name: /Chat-Befehl Simulator/ })).toBeVisible();
    expect(screen.getByText("Lege zuerst einen Befehl an, um ihn zu simulieren.")).toBeVisible();
  });

  it("wählt den Befehl über Chips und zeigt dessen Vorlage", async () => {
    const user = userEvent.setup();
    render(<LanguageProvider><CommandSimulator commands={[first, second]} /></LanguageProvider>);
    const group = screen.getByRole("radiogroup", { name: "Gewählter Befehl" });
    expect(group).toBeVisible();
    expect(screen.getByRole("radio", { name: "!willkommen" })).toBeChecked();
    expect(screen.getByTestId("sim-template")).toHaveTextContent("Hallo {user}");
    await user.click(screen.getByRole("radio", { name: "!liebe" }));
    expect(screen.getByRole("radio", { name: "!liebe" })).toBeChecked();
    expect(screen.getByTestId("sim-template")).toHaveTextContent("Liebe für {user}");
  });
});

describe("CommandSimulator", () => {
  it("ersetzt bekannte Variablen, lässt Live-Variablen stehen und verändert den Befehl nicht", async () => {
    const user = userEvent.setup();
    render(
      <LanguageProvider>
        <CommandSimulator commands={[command]} />
      </LanguageProvider>,
    );
    await user.clear(screen.getByLabelText("Benutzername"));
    await user.type(screen.getByLabelText("Benutzername"), "Moosbeere");
    await user.type(
      screen.getByLabelText("Chatnachricht (nach dem Befehl)"),
      "hallo",
    );
    await user.click(
      screen.getByRole("button", { name: "Simulation ausführen" }),
    );
    const log = screen.getByTestId("sim-log");
    expect(log).toHaveTextContent("Moosbeere: !gegossen hallo");
    expect(log).toHaveTextContent(
      "CactusBot: @Moosbeere: Der Kaktus wurde 5-mal gegossen! hallo {game}",
    );
    expect(command.count).toBe(4);
  });

  it("zeigt ohne Befehle einen Hinweis", () => {
    render(
      <LanguageProvider>
        <CommandSimulator commands={[]} />
      </LanguageProvider>,
    );
    expect(
      screen.getByText("Lege zuerst einen Befehl an, um ihn zu simulieren."),
    ).toBeVisible();
  });
});

describe("CommandHelp", () => {
  it("übergibt ein Beispiel an den Editor und listet alle Vorlagen-Variablen", async () => {
    const user = userEvent.setup();
    const onUse = vi.fn();
    render(
      <LanguageProvider>
        <CommandHelp onUseExample={onUse} />
      </LanguageProvider>,
    );
    await user.click(screen.getAllByRole("button", { name: "Übernehmen" })[0]!);
    expect(onUse).toHaveBeenCalledWith({
      name: "!willkommen",
      response: expect.stringContaining("{user}"),
    });
    expect(screen.getByText("{uptime}")).toBeVisible();
    expect(screen.getByText("{command}")).toBeVisible();
  });
});

it("löst die Spezialvariablen mit lokalen Beispielen auf", async () => {
  render(<LanguageProvider><CommandSimulator commands={[{ ...command, response: "{user}: {coinflip} • {top} • {followage}" }]} /></LanguageProvider>);
  await userEvent.click(screen.getByRole("button", { name: "Simulation ausführen" }));
  expect(screen.getByTestId("sim-log")).toHaveTextContent("PixelFuchs: Kopf • 1. PixelFuchs (120) • 3 Tage");
});
