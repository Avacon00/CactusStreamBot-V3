// @vitest-environment jsdom
/**
 * Tests für LAN-Geräte-Services (Key Light + Ulanzi/AWTRIX):
 * prüft Tauri-IPC-Transport (`__TAURI_INTERNALS__`), Browser-fetch-Fallback,
 * Clamp/Ehrlichkeit (null bei Fehlern) und Ulanzi-Stats/Notify.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { ipcMock, settingsGetAllMock } = vi.hoisted(() => ({
  ipcMock: vi.fn(),
  settingsGetAllMock: vi.fn(),
}));

vi.mock("@/services/ipc", () => ({ ipc: ipcMock }));
vi.mock("@/services/database", () => ({ settingsRepo: { getAll: settingsGetAllMock } }));

import { devicesService } from "./index";

function setTauriFlag(enabled: boolean): void {
  const win = window as unknown as Record<string, unknown>;
  if (enabled) {
    win.__TAURI_INTERNALS__ = {};
  } else {
    delete win.__TAURI_INTERNALS__;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  setTauriFlag(false);
  settingsGetAllMock.mockResolvedValue({
    "devices.keylight.host": "192.168.178.40",
    "devices.keylight.port": 9123,
  });
});

afterEach(() => {
  setTauriFlag(false);
  vi.unstubAllGlobals();
});

describe("devicesService (Key Light & Ulanzi)", () => {
  it("leitet Key-Light-GET und -PUT in Tauri-Umgebung über device_keylight_request IPC", async () => {
    setTauriFlag(true);
    ipcMock
      .mockResolvedValueOnce({
        lights: [{ on: 0, brightness: 150, temperature: 100 }],
      })
      .mockResolvedValueOnce({
        lights: [{ on: 1, brightness: 80, temperature: 200 }],
      });

    const next = await devicesService.keylightSetState({ on: true, brightness: 80, temperature: 200 });

    expect(ipcMock).toHaveBeenNthCalledWith(1, "device_keylight_request", {
      host: "192.168.178.40",
      port: 9123,
      path: "/elgato/lights",
      method: "GET",
    });
    expect(ipcMock).toHaveBeenNthCalledWith(2, "device_keylight_request", {
      host: "192.168.178.40",
      port: 9123,
      path: "/elgato/lights",
      method: "PUT",
      body: {
        numberOfLights: 1,
        lights: [{ on: 1, brightness: 80, temperature: 200 }],
      },
    });
    expect(next).toEqual({ on: true, brightness: 80, temperature: 200 });
  });

  it("fällt außerhalb von Tauri sauber auf fetch zurück und klemmt Extremwerte", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ lights: [{ on: 1, brightness: 200, temperature: 100 }] }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const state = await devicesService.keylightGetState();

    expect(ipcMock).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://192.168.178.40:9123/elgato/lights");
    expect(state).toEqual({ on: true, brightness: 100, temperature: 143 });
  });

  it("gibt bei IPC-/Netzwerkfehlern ehrlich null zurück statt Zustand zu erfinden", async () => {
    setTauriFlag(true);
    ipcMock.mockRejectedValue(new Error("device unreachable"));

    const state = await devicesService.keylightGetState();
    const ulanziStats = await devicesService.ulanziGetStats();

    expect(state).toBeNull();
    expect(ulanziStats).toBeNull();
  });

  it("prüft Ulanzi-Stats und sendet Notify über device_ulanzi_request IPC", async () => {
    setTauriFlag(true);
    await devicesService.saveUlanzi({ host: "awtrix.local", port: 8080, enabled: true });

    ipcMock
      .mockResolvedValueOnce({ bat: 100, lux: 12 })
      .mockResolvedValueOnce({ ok: true, text: "OK" });

    const stats = await devicesService.ulanziGetStats();
    expect(stats).toEqual({ bat: 100, lux: 12 });
    expect(ipcMock).toHaveBeenNthCalledWith(1, "device_ulanzi_request", {
      host: "awtrix.local",
      port: 8080,
      path: "/api/stats",
      method: "GET",
    });

    await devicesService.ulanziSendNotify({ text: "Raid Incoming!", duration: 6, color: "#00ff88" });
    expect(ipcMock).toHaveBeenNthCalledWith(2, "device_ulanzi_request", {
      host: "awtrix.local",
      port: 8080,
      path: "/api/notify",
      method: "POST",
      body: { text: "Raid Incoming!", duration: 6, color: "#00ff88" },
    });
  });

  it("lehnt Ulanzi-Notify ohne Konfiguration oder mit leerem Text ab", async () => {
    await expect(devicesService.ulanziSendNotify({ text: "Hi" })).rejects.toThrow("not configured");
    await devicesService.saveUlanzi({ host: "192.168.1.99", port: 80, enabled: true });
    await expect(devicesService.ulanziSendNotify({ text: "   " })).rejects.toThrow("empty");
  });
});

describe("Key Light mit mehreren Lampen", () => {
  const light = (on: 0 | 1, brightness: number) => ({ numberOfLights: 1, lights: [{ on, brightness, temperature: 200 }] });

  beforeEach(() => {
    setTauriFlag(true);
    settingsGetAllMock.mockResolvedValue({
      "devices.keylight.lights": [
        { name: "Links", host: "192.168.178.44", port: 9123 },
        { name: "", host: "192.168.178.45", port: 9123 },
      ],
    });
  });

  it("liest beide Lampen einzeln und nennt eine nicht erreichbare ehrlich null", async () => {
    ipcMock.mockImplementation(async (_cmd: string, args: { host: string }) => {
      if (args.host === "192.168.178.45") throw new Error("timeout");
      return light(1, 60);
    });
    const all = await devicesService.keylightGetAll();
    expect(all.map((s) => s.entry.host)).toEqual(["192.168.178.44", "192.168.178.45"]);
    expect(all[0]?.state).toMatchObject({ on: true, brightness: 60 });
    expect(all[1]?.state).toBeNull();
  });

  it("steuert eine einzelne Lampe, ohne die andere anzufassen", async () => {
    ipcMock.mockImplementation(async (_cmd: string, args: { method: string }) => (args.method === "GET" ? light(0, 30) : light(1, 30)));
    const entry = { name: "Links", host: "192.168.178.44", port: 9123 };
    const next = await devicesService.keylightSetOne(entry, { on: true });
    expect(next?.on).toBe(true);
    const hosts = ipcMock.mock.calls.map((call) => (call[1] as { host: string }).host);
    expect(new Set(hosts)).toEqual(new Set(["192.168.178.44"]));
  });

  it("setzt bei „alle“ jede konfigurierte Lampe", async () => {
    ipcMock.mockImplementation(async (_cmd: string, args: { method: string }) => (args.method === "GET" ? light(1, 50) : light(0, 50)));
    const all = await devicesService.keylightSetAll({ on: false });
    expect(all).toHaveLength(2);
    const putHosts = ipcMock.mock.calls
      .filter((call) => (call[1] as { method: string }).method === "PUT")
      .map((call) => (call[1] as { host: string }).host);
    expect(putHosts.sort()).toEqual(["192.168.178.44", "192.168.178.45"]);
  });

  it("liest die alte Einzel-Adresse weiter als eine Lampe", async () => {
    settingsGetAllMock.mockResolvedValue({ "devices.keylight.host": "192.168.178.40", "devices.keylight.port": 9123 });
    const list = await devicesService.keylightConfigured();
    expect(list).toEqual([{ name: "", host: "192.168.178.40", port: 9123 }]);
  });
});

describe("parseKeylightHosts", () => {
  it("teilt mehrere Adressen an Semikolon, Komma und Leerzeichen und entfernt Doppelte", async () => {
    const { parseKeylightHosts } = await import("./keylight");
    expect(parseKeylightHosts("192.168.178.44; 192.168.178.45, 192.168.178.44", 9123, "Links")).toEqual([
      { name: "Links", host: "192.168.178.44", port: 9123 },
      { name: "", host: "192.168.178.45", port: 9123 },
    ]);
    expect(parseKeylightHosts("  ", 9123)).toEqual([]);
  });
});
