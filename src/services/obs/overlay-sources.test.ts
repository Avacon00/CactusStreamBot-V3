import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayRoute } from "@cactus/contracts";

const { obsClient, pairings, pair, checkPairing } = vi.hoisted(() => ({
  obsClient: {
    request: vi.fn<(type: string, data?: Record<string, unknown>) => Promise<Record<string, unknown>>>(),
    isConnected: vi.fn<() => boolean>(() => true),
  },
  pairings: { list: [] as Array<{ route: string; url: string; token: string }> },
  pair: vi.fn(),
  checkPairing: vi.fn(),
}));

vi.mock("./client", () => ({ obsClient }));
vi.mock("@/stores/useOverlayStore", () => ({
  useOverlayStore: { getState: () => ({ pairings: pairings.list, pair, saveError: null }) },
}));
vi.mock("@/services/gateway", () => ({
  gatewayService: { checkPairing },
}));

import { obsOverlayService } from "./overlay-sources";

const URL_ALERTS = "http://127.0.0.1:18455/overlay/alerts?token=new&theme=cactus-glass";

const OBS_DEFAULTS = { url: "https://obsproject.com/browser-source", width: 800, height: 600, shutdown: false, restart_when_active: false, reroute_audio: false };

/** OBS mit einer Liste vorhandener Browserquellen {name → url}. */
function fakeObs(sources: Record<string, string>, otherInputs: Record<string, string> = {}): void {
  const stored = new Map(Object.entries(sources).map(([n, url]) => [n, { url } as Record<string, unknown>]));
  obsClient.request.mockImplementation(async (type, data) => {
    switch (type) {
      case "GetInputList":
        return {
          inputs: [
            ...[...stored.keys()].map((inputName) => ({ inputName, inputKind: "browser_source" })),
            ...Object.entries(otherInputs).map(([inputName, inputKind]) => ({ inputName, inputKind })),
          ],
        };
      case "GetInputSettings":
        return { inputSettings: stored.get(String(data?.inputName)) ?? {} };
      case "SetInputSettings":
        stored.set(String(data?.inputName), { ...stored.get(String(data?.inputName)), ...(data?.inputSettings as object) });
        return {};
      case "CreateInput":
        stored.set(String(data?.inputName), data?.inputSettings as Record<string, unknown>);
        return {};
      case "GetSceneList":
        return { currentProgramSceneName: "Szene", scenes: [{ sceneName: "Szene" }] };
      case "GetInputDefaultSettings":
        return { defaultInputSettings: OBS_DEFAULTS };
      default:
        return {};
    }
  });
}

beforeEach(() => {
  obsClient.request.mockReset();
  obsClient.isConnected.mockReturnValue(true);
  pair.mockReset();
  checkPairing.mockReset().mockResolvedValue(true);
  pairings.list = [{ route: "alerts", url: URL_ALERTS, token: "new" }];
});

describe("obsOverlayService.ensure", () => {
  it("frischt eine vorhandene Quelle des Overlays auf, auch mit altem Token und fremdem Namen, und lässt Größe und Namen", async () => {
    fakeObs({ "Browser 3": "http://127.0.0.1:18455/overlay/alerts?token=old", Anderes: "http://127.0.0.1:18455/overlay/goals?token=x" });
    const result = await obsOverlayService.ensure("alerts" as OverlayRoute, "Alerts");
    expect(result).toEqual({ name: "Browser 3", created: false });
    const set = obsClient.request.mock.calls.find((call) => call[0] === "SetInputSettings");
    expect(set?.[1]).toEqual({
      inputName: "Browser 3",
      inputSettings: { url: URL_ALERTS, reroute_audio: true, shutdown: false, restart_when_active: false },
      overlay: true,
    });
    expect(obsClient.request.mock.calls.some((call) => call[0] === "CreateInput")).toBe(false);
  });

  it("legt sonst „Cactus <Name>“ mit empfohlener Größe und Audio über OBS in der Programmszene an", async () => {
    fakeObs({});
    const result = await obsOverlayService.ensure("alerts" as OverlayRoute, "Alerts");
    expect(result).toEqual({ name: "Cactus Alerts", created: true, scene: expect.any(String) });
    const create = obsClient.request.mock.calls.find((call) => call[0] === "CreateInput");
    expect(create?.[1]).toMatchObject({
      sceneName: "Szene", inputName: "Cactus Alerts", inputKind: "browser_source", sceneItemEnabled: true,
      inputSettings: { url: URL_ALERTS, width: 800, height: 250, reroute_audio: true, shutdown: false },
    });
  });

  it("Overlays ohne Ton bekommen kein „Audio über OBS“", async () => {
    pairings.list = [{ route: "goals", url: "http://127.0.0.1:18455/overlay/goals?token=g", token: "g" }];
    fakeObs({});
    await obsOverlayService.ensure("goals" as OverlayRoute, "Goals");
    const create = obsClient.request.mock.calls.find((call) => call[0] === "CreateInput");
    expect(create?.[1]?.inputSettings).not.toHaveProperty("reroute_audio");
    expect(create?.[1]?.inputSettings).toMatchObject({ width: 600, height: 260 });
  });

  it("koppelt neu, wenn die Kopplung nicht mehr gilt", async () => {
    checkPairing.mockResolvedValue(false);
    pair.mockResolvedValue({ route: "alerts", url: "http://127.0.0.1:18455/overlay/alerts?token=fresh", token: "fresh" });
    fakeObs({});
    await obsOverlayService.ensure("alerts" as OverlayRoute, "Alerts");
    expect(pair).toHaveBeenCalledWith("alerts");
    const create = obsClient.request.mock.calls.find((call) => call[0] === "CreateInput");
    expect(create?.[1]?.inputSettings).toMatchObject({ url: expect.stringContaining("token=fresh") });
  });

  it("meldet ehrlich: OBS nicht verbunden, Namenskonflikt mit fremder Quellenart", async () => {
    obsClient.isConnected.mockReturnValue(false);
    await expect(obsOverlayService.ensure("alerts" as OverlayRoute, "Alerts")).rejects.toThrow(/not connected/);
    obsClient.isConnected.mockReturnValue(true);
    fakeObs({}, { "Cactus Alerts": "image_source" });
    await expect(obsOverlayService.ensure("alerts" as OverlayRoute, "Alerts")).rejects.toThrow(/already exists \(image_source\)/);
    expect(obsClient.request.mock.calls.some((call) => call[0] === "CreateInput")).toBe(false);
  });

  const writes = () => obsClient.request.mock.calls.filter((call) => call[0] === "SetInputSettings").map((call) => call[1]?.inputName);

  it("fasst fremde Quellen mit gleichem Pfad nicht an, egal in welcher Reihenfolge", async () => {
    const fremd = { Wetter: "https://studio.example.invalid/overlay/alerts", Werkzeug: "http://127.0.0.1:8765/overlay/alerts" };
    const eigen = { Meine: "http://127.0.0.1:18455/overlay/alerts?token=old" };
    for (const sources of [{ ...fremd, ...eigen }, { ...eigen, ...fremd }]) {
      obsClient.request.mockReset();
      fakeObs(sources);
      await obsOverlayService.ensure("alerts" as OverlayRoute, "Alerts");
      expect(writes()).toEqual(["Meine"]);
    }
    obsClient.request.mockReset();
    fakeObs(fremd);
    await expect(obsOverlayService.ensure("alerts" as OverlayRoute, "Alerts")).resolves.toEqual({ name: "Cactus Alerts", created: true, scene: expect.any(String) });
    expect(writes()).toEqual([]);
  });

  it("erkennt eigene Quellen auch mit `localhost` und einem anderen Gateway-Port", async () => {
    fakeObs({ Alt: "http://localhost:18460/overlay/alerts?token=old" });
    await expect(obsOverlayService.ensure("alerts" as OverlayRoute, "Alerts")).resolves.toEqual({ name: "Alt", created: false });
  });

  it("nimmt bei mehreren eigenen Quellen „Cactus <Name>“ und schreibt sonst nichts", async () => {
    const links = "http://127.0.0.1:18455/overlay/alerts?token=a";
    fakeObs({ "Alerts links": links, "Cactus Alerts": links });
    await obsOverlayService.ensure("alerts" as OverlayRoute, "Alerts");
    expect(writes()).toEqual(["Cactus Alerts"]);

    obsClient.request.mockReset();
    fakeObs({ "Alerts links": links, "Alerts rechts": links });
    await expect(obsOverlayService.ensure("alerts" as OverlayRoute, "Alerts"))
      .rejects.toMatchObject({ sources: "Alerts links, Alerts rechts", preferred: "Cactus Alerts" });
    expect(writes()).toEqual([]);
    expect(obsClient.request.mock.calls.some((call) => call[0] === "CreateInput")).toBe(false);
  });

  /** OBS nimmt das Anlegen an, liest danach aber `stored` zurück. */
  function readback(stored: Record<string, unknown>): void {
    obsClient.request.mockImplementation(async (type) => {
      if (type === "GetInputList") return { inputs: [] };
      if (type === "GetSceneList") return { currentProgramSceneName: "Szene" };
      if (type === "GetInputSettings") return { inputSettings: stored };
      if (type === "GetInputDefaultSettings") return { defaultInputSettings: { ...OBS_DEFAULTS, is_local_file: false } };
      return {};
    });
  }

  it("meldet keinen Erfolg, wenn OBS die Adresse nicht zurückbestätigt", async () => {
    readback({});
    await expect(obsOverlayService.ensure("alerts" as OverlayRoute, "Alerts")).rejects.toMatchObject({ unconfirmed: "Cactus Alerts" });
  });

  it("akzeptiert ausgelassene Felder, wenn der OBS-Standard dazu passt", async () => {
    readback({ url: URL_ALERTS, width: 800, height: 250, reroute_audio: true });
    await expect(obsOverlayService.ensure("alerts" as OverlayRoute, "Alerts")).resolves.toEqual({ name: "Cactus Alerts", created: true, scene: expect.any(String) });
  });
});
