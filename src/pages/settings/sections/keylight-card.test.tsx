// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { settingsRepo, devicesService } = vi.hoisted(() => ({
  settingsRepo: { getAll: vi.fn(), setMany: vi.fn() },
  devicesService: { keylightGetAll: vi.fn(), keylightSetOne: vi.fn(), keylightSetAll: vi.fn() },
}));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo }));
vi.mock("@/services/devices", () => ({ devicesService }));
vi.mock("@/stores/useUnsavedStore", () => ({ useRegisterDirty: vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

import { entriesFromRows, KeyLightCard } from "./keylight-card";

const LAMP_A = { name: "Links", host: "192.168.178.44", port: 9123 };
const LAMP_B = { name: "", host: "192.168.178.45", port: 9123 };
const ON = { on: true, brightness: 60, temperature: 200 };

function show(): void {
  render(
    <LanguageProvider>
      <KeyLightCard />
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  vi.clearAllMocks();
  settingsRepo.getAll.mockResolvedValue({ "devices.keylight.lights": [LAMP_A, LAMP_B] });
  settingsRepo.setMany.mockResolvedValue(undefined);
});
afterEach(() => cleanup());

describe("entriesFromRows", () => {
  it("macht aus einer Zeile mit mehreren Adressen mehrere Lampen und entfernt Doppelte", () => {
    expect(
      entriesFromRows([
        { name: "Links", host: "192.168.178.44; 192.168.178.45", port: "9123" },
        { name: "", host: "192.168.178.45", port: "9123" },
        { name: "", host: "", port: "9123" },
      ]),
    ).toEqual([
      { name: "Links", host: "192.168.178.44", port: 9123 },
      { name: "", host: "192.168.178.45", port: 9123 },
    ]);
  });
});

describe("KeyLightCard", () => {
  it("zeigt jede gespeicherte Lampe als eigene Zeile", async () => {
    show();
    await waitFor(() => expect(screen.getAllByTestId("keylight-row")).toHaveLength(2));
    expect(within(screen.getAllByTestId("keylight-row")[0]!).getByDisplayValue("192.168.178.44")).toBeVisible();
    expect(within(screen.getAllByTestId("keylight-row")[1]!).getByDisplayValue("192.168.178.45")).toBeVisible();
  });

  it("speichert mehrere Adressen aus einem Feld als mehrere Lampen", async () => {
    settingsRepo.getAll.mockResolvedValue({});
    show();
    await waitFor(() => expect(settingsRepo.getAll).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0)); // geladene Einstellungen übernehmen, bevor getippt wird
    const host = await screen.findByLabelText("Host/IP");
    await userEvent.type(host, "192.168.178.44; 192.168.178.45");
    await userEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(settingsRepo.setMany).toHaveBeenCalled());
    const rows = settingsRepo.setMany.mock.calls[0]?.[0] as Array<[string, unknown]>;
    const lights = rows.find(([key]) => key === "devices.keylight.lights")?.[1] as Array<{ host: string }>;
    expect(lights.map((l) => l.host)).toEqual(["192.168.178.44", "192.168.178.45"]);
  });

  it("steuert nach „Aktualisieren“ Lampe 2 einzeln und alle zusammen", async () => {
    devicesService.keylightGetAll.mockResolvedValue([
      { entry: LAMP_A, state: ON },
      { entry: LAMP_B, state: ON },
    ]);
    devicesService.keylightSetOne.mockResolvedValue({ ...ON, on: false });
    devicesService.keylightSetAll.mockResolvedValue([
      { entry: LAMP_A, state: { ...ON, on: false } },
      { entry: LAMP_B, state: { ...ON, on: false } },
    ]);
    show();
    await waitFor(() => expect(screen.getAllByTestId("keylight-row")).toHaveLength(2));
    await userEvent.click(screen.getByRole("button", { name: "Aktualisieren" }));
    const second = await screen.findByTestId("keylight-kl-1");
    await userEvent.click(within(second).getByRole("button", { name: "Licht aus" }));
    await waitFor(() => expect(devicesService.keylightSetOne).toHaveBeenCalledWith(LAMP_B, { on: false }));
    const all = screen.getByTestId("keylight-kl-all");
    await userEvent.click(within(all).getByRole("button", { name: "Licht aus" }));
    await waitFor(() => expect(devicesService.keylightSetAll).toHaveBeenCalledWith({ on: false }));
  });

  it("nennt eine nicht erreichbare Lampe ehrlich beim Namen", async () => {
    devicesService.keylightGetAll.mockResolvedValue([
      { entry: LAMP_A, state: ON },
      { entry: LAMP_B, state: null },
    ]);
    show();
    await waitFor(() => expect(screen.getAllByTestId("keylight-row")).toHaveLength(2));
    await userEvent.click(screen.getByRole("button", { name: "Aktualisieren" }));
    expect(await screen.findByText(/Lampe 2 \(192.168.178.45\) ist nicht erreichbar/)).toBeVisible();
  });
});
