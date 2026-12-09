import { beforeEach, describe, expect, it, vi } from "vitest";

const { getAll, soundsList, executeDeck } = vi.hoisted(() => ({
  getAll: vi.fn(),
  soundsList: vi.fn(),
  executeDeck: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@/services/ipc", () => ({ ipc: vi.fn() }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll } }));
vi.mock("@/services/database/repositories/sounds", () => ({ soundsRepo: { list: soundsList } }));
vi.mock("./deck", () => ({ executeDeckRequest: executeDeck, describeDeckError: (e: unknown) => String(e) }));

import { handleRemoteRequest, isAllowedRemoteHost } from "./remote";

beforeEach(() => {
  vi.clearAllMocks();
  getAll.mockResolvedValue({});
  soundsList.mockResolvedValue([
    { id: "s1", name: "Airhorn", enabled: true },
    { id: "s2", name: "Aus", enabled: false },
  ]);
  executeDeck.mockResolvedValue({ ok: true });
});

describe("isAllowedRemoteHost", () => {
  it("nur private Heimnetz-Adressen", () => {
    for (const ok of ["192.168.1.20", "10.0.0.5", "172.16.0.1", "172.31.9.9", "100.64.0.1", "100.127.255.255", " 192.168.0.2 "]) {
      expect(isAllowedRemoteHost(ok), ok).toBe(true);
    }
    for (const bad of ["", "0.0.0.0", "127.0.0.1", "8.8.8.8", "172.32.0.1", "100.128.0.1", "192.168.1", "192.168.1.256", "::1", "example.com", "192.168.1.1:80"]) {
      expect(isAllowedRemoteHost(bad), bad).toBe(false);
    }
  });
});

describe("handleRemoteRequest: die App entscheidet nach den Einstellungen", () => {
  it("ohne Freigaben läuft nichts, auch wenn der Listener die Anfrage durchlässt", async () => {
    await expect(handleRemoteRequest({ action: "sound", target: "s1" })).rejects.toThrow(/not enabled/);
    await expect(handleRemoteRequest({ action: "clip" })).rejects.toThrow(/not enabled/);
    await expect(handleRemoteRequest({ action: "marker" })).rejects.toThrow(/not enabled/);
    expect(executeDeck).not.toHaveBeenCalled();
  });

  it("mit Freigabe laufen genau Sound, Clip und Marker (Marker und Clip ohne Ziel)", async () => {
    getAll.mockResolvedValue({ "devices.remote.sound": true, "devices.remote.clipMarker": true });
    await handleRemoteRequest({ action: "sound", target: "s1" });
    await handleRemoteRequest({ action: "clip", target: "ignoriert" });
    await handleRemoteRequest({ action: "marker", target: "ignoriert" });
    expect(executeDeck.mock.calls).toEqual([
      [{ action: "sound", target: "s1" }],
      [{ action: "clip" }],
      [{ action: "marker" }],
    ]);
  });

  it("Szenen, Aktionen und Shoutouts sind nie erlaubt, auch nicht bei voller Freigabe", async () => {
    getAll.mockResolvedValue({ "devices.remote.sound": true, "devices.remote.clipMarker": true });
    for (const action of ["scene", "action", "shoutout", "exec"]) {
      await expect(handleRemoteRequest({ action, target: "x" })).rejects.toThrow(/Not allowed/);
    }
    expect(executeDeck).not.toHaveBeenCalled();
  });

  it("die Optionen nennen nur eingeschaltete Sounds und nur freigegebene Arten", async () => {
    expect(await handleRemoteRequest({ action: "options" })).toEqual({ sounds: [], clipMarker: false });
    getAll.mockResolvedValue({ "devices.remote.sound": true });
    expect(await handleRemoteRequest({ action: "options" })).toEqual({ sounds: [{ id: "s1", name: "Airhorn" }], clipMarker: false });
    getAll.mockResolvedValue({ "devices.remote.clipMarker": true });
    expect(await handleRemoteRequest({ action: "options" })).toEqual({ sounds: [], clipMarker: true });
  });
});
