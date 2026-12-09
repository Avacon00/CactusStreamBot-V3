import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { obsClient } = vi.hoisted(() => ({
  obsClient: {
    request: vi.fn<(type: string, data?: Record<string, unknown>) => Promise<Record<string, unknown>>>(),
    isConnected: vi.fn<() => boolean>(() => true),
  },
}));
vi.mock("./client", () => ({ obsClient }));

import { reloadSourcesThatNeverLoaded } from "./reload-sources";

const SOURCES: Record<string, string> = {
  Leer: "http://127.0.0.1:18455/overlay/alerts?token=leer",
  Läuft: "http://localhost:18455/overlay/music?token=laeuft",
  Veraltet: "http://127.0.0.1:18455/overlay/goals?token=alt",
  Fremd: "https://example.org/overlay/alerts?token=x",
};

const request = vi.fn<typeof fetch>();

beforeEach(() => {
  obsClient.isConnected.mockReturnValue(true);
  obsClient.request.mockReset().mockImplementation(async (type, data) => {
    if (type === "GetInputList") return { inputs: Object.keys(SOURCES).map((inputName) => ({ inputName })) };
    if (type === "GetInputSettings") return { inputSettings: { url: SOURCES[String(data?.inputName)] } };
    return {};
  });
  request.mockReset().mockImplementation(async (url) => {
    if (String(url).endsWith("/api/obs/goals")) return new Response(null, { status: 401 });
    return Response.json({ loaded: String(url).endsWith("/api/obs/music") });
  });
  vi.stubGlobal("fetch", request);
});

afterEach(() => vi.unstubAllGlobals());

const pressed = () =>
  obsClient.request.mock.calls.filter(([type]) => type === "PressInputPropertiesButton").map(([, data]) => data);

it("lädt nur die eigene Quelle neu, die sich noch nie gemeldet hat", async () => {
  expect(await reloadSourcesThatNeverLoaded(0)).toEqual(["Leer"]);
  expect(pressed()).toEqual([{ inputName: "Leer", propertyName: "refreshnocache" }]);
  // Der fremden Adresse wird nie ein Token geschickt.
  expect(request.mock.calls.map(([url]) => String(url))).not.toContainEqual(expect.stringContaining("example.org"));
  expect(new Headers(request.mock.calls[0]?.[1]?.headers).get("X-Cactus-Token")).toBe("leer");
});

it("lässt alles in Ruhe, wenn das Gateway nicht antwortet", async () => {
  request.mockReset().mockRejectedValue(new TypeError("offline"));
  expect(await reloadSourcesThatNeverLoaded(0)).toEqual([]);
  expect(pressed()).toEqual([]);
});

it("tut nichts, wenn OBS während der Wartezeit getrennt wurde", async () => {
  obsClient.isConnected.mockReturnValue(false);
  expect(await reloadSourcesThatNeverLoaded(0)).toEqual([]);
  expect(obsClient.request).not.toHaveBeenCalled();
});
