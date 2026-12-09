// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { devicesService } = vi.hoisted(() => ({
  devicesService: { keylightConfigured: vi.fn(), keylightGetAll: vi.fn(), keylightSetAll: vi.fn(), keylightSetOne: vi.fn() },
}));
vi.mock("@/services/devices", () => ({ devicesService }));

import { KeyLightWidget } from "./keylight-widget";
import { miredToKelvin, miredToWarmPercent, warmPercentToMired } from "@/services/devices/keylight";

const A = { name: "Lampe Links", host: "192.168.178.44", port: 9123 };
const B = { name: "Lampe Rechts", host: "192.168.178.45", port: 9123 };
const STATE_ON = { on: true, brightness: 7, temperature: 223 };

function show(): void {
  render(
    <LanguageProvider>
      <MemoryRouter>
        <KeyLightWidget />
      </MemoryRouter>
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  vi.clearAllMocks();
  devicesService.keylightConfigured.mockResolvedValue([A, B]);
  devicesService.keylightGetAll.mockResolvedValue([
    { entry: A, state: STATE_ON },
    { entry: B, state: STATE_ON },
  ]);
});
afterEach(() => cleanup());

describe("Umrechnung Temperatur", () => {
  it("rechnet mired in Wärme-Prozent und zurück, Grenzen 0 % kalt und 100 % warm", () => {
    expect(miredToWarmPercent(143)).toBe(0);
    expect(miredToWarmPercent(344)).toBe(100);
    expect(miredToWarmPercent(223)).toBe(40);
    expect(warmPercentToMired(0)).toBe(143);
    expect(warmPercentToMired(100)).toBe(344);
    expect(miredToKelvin(223)).toBe(4500);
  });
});

describe("KeyLightWidget", () => {
  it("steuert bei mehreren Lampen standardmäßig alle zusammen (synchron)", async () => {
    devicesService.keylightSetAll.mockResolvedValue([
      { entry: A, state: { ...STATE_ON, on: false } },
      { entry: B, state: { ...STATE_ON, on: false } },
    ]);
    show();
    const all = await screen.findByTestId("keylight-kl-sync");
    expect(within(all).getByText("Alle Lampen")).toBeVisible();
    expect(within(all).getByText("2 von 2 erreichbar")).toBeVisible();
    await userEvent.click(within(all).getByRole("button", { name: "Alle Lampen ausschalten" }));
    await waitFor(() => expect(devicesService.keylightSetAll).toHaveBeenCalledWith({ on: false }));
  });

  it("zeigt nach dem Ausschalten von „Synchron“ jede Lampe einzeln und steuert nur diese", async () => {
    devicesService.keylightSetOne.mockResolvedValue({ ...STATE_ON, on: false });
    show();
    await screen.findByTestId("keylight-kl-sync");
    await userEvent.click(screen.getByRole("switch", { name: "Synchron" }));
    const right = await screen.findByTestId("keylight-kl-1");
    await userEvent.click(within(right).getByRole("button", { name: "Lampe Rechts ausschalten" }));
    await waitFor(() => expect(devicesService.keylightSetOne).toHaveBeenCalledWith(B, { on: false }));
    expect(devicesService.keylightSetAll).not.toHaveBeenCalled();
    expect(localStorage.getItem("cactus.keylight.sync")).toBe("0");
  });

  it("zeigt Helligkeit in % und Temperatur in % mit Kelvin und setzt die Temperatur als mired", async () => {
    devicesService.keylightConfigured.mockResolvedValue([A]);
    devicesService.keylightGetAll.mockResolvedValue([{ entry: A, state: STATE_ON }]);
    devicesService.keylightSetOne.mockResolvedValue({ ...STATE_ON, temperature: 344 });
    show();
    const lamp = await screen.findByTestId("keylight-kl-0");
    expect(within(lamp).getByTestId("kl-0-brightness-value")).toHaveTextContent("7 %");
    expect(within(lamp).getByTestId("kl-0-temperature-value")).toHaveTextContent("40 %");
    expect(within(lamp).getByTestId("kl-0-temperature-value")).toHaveTextContent("4500 K");
    expect(screen.queryByRole("switch", { name: "Synchron" })).toBeNull(); // eine Lampe: kein Synchron-Schalter
    const temperature = within(lamp).getByLabelText("Temperatur");
    fireEvent.change(temperature, { target: { value: "100" } });
    fireEvent.pointerUp(temperature);
    await waitFor(() => expect(devicesService.keylightSetOne).toHaveBeenCalledWith(A, { temperature: 344 }));
  });

  it("nennt nicht erreichbare Lampen ehrlich und zeigt bei keiner erreichbaren eine Meldung", async () => {
    devicesService.keylightGetAll.mockResolvedValue([
      { entry: A, state: STATE_ON },
      { entry: B, state: null },
    ]);
    show();
    expect(await screen.findByText("1 von 2 erreichbar")).toBeVisible();
    expect(screen.getByText("Nicht erreichbar: Lampe Rechts")).toBeVisible();
    cleanup();
    devicesService.keylightGetAll.mockResolvedValue([
      { entry: A, state: null },
      { entry: B, state: null },
    ]);
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent("Keine Lampe erreichbar");
  });

  it("verweist ohne eingerichtete Lampe auf die Einrichtung", async () => {
    devicesService.keylightConfigured.mockResolvedValue([]);
    show();
    expect(await screen.findByText("Noch keine Lampe eingerichtet.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Lampen einrichten" })).toHaveAttribute("href", "/settings/localControl");
    expect(devicesService.keylightGetAll).not.toHaveBeenCalled();
  });
});
