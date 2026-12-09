import { expect, it, vi } from "vitest";
import { obsClient } from "./client";
import { readObsOverlayStatus, readObsSourceSize } from "./overlay-status";

vi.mock("./client", () => ({ obsClient: { request: vi.fn(), listScenes: vi.fn() } }));

it("liest OBS-Sichtbarkeit verschachtelter Quellen und zeigt eine abweichende Kopplung ohne URL an", async () => {
  vi.mocked(obsClient.listScenes).mockResolvedValue({ currentProgramSceneName: "Gameplay", scenes: ["Gameplay", "Pause"] });
  vi.mocked(obsClient.request).mockImplementation(async (type, data) => {
    if (type === "GetInputList") return { inputs: [{ inputName: "Train" }] };
    if (type === "GetInputSettings") return { inputSettings: { url: "http://127.0.0.1:18455/overlay/hype-train?token=old" } };
    if (type === "GetInputMute") return { inputMuted: true };
    if (type === "GetSceneItemList") return { sceneItems: [{
      sourceName: "Overlays", isGroup: true, sceneItemEnabled: data?.sceneName !== "Gameplay",
    }] };
    if (type === "GetGroupSceneItemList") return { sceneItems: [{ sourceName: "Train", sceneItemEnabled: true }] };
    throw new Error("unexpected OBS request");
  });
  expect(await readObsOverlayStatus({ "hype-train": "http://127.0.0.1:18455/overlay/hype-train?token=new" })).toEqual({
    "hype-train": [{
      name: "Train", muted: true, urlMatchesPairing: false,
      scenes: [{ name: "Gameplay", visible: false, program: true }, { name: "Pause", visible: true, program: false }],
    }],
  });
  expect(vi.mocked(obsClient.request).mock.calls.filter(([type]) => type === "GetGroupSceneItemList")).toHaveLength(1);
});

it("wertet localhost und 127.0.0.1 als dieselbe Kopplung", async () => {
  vi.mocked(obsClient.listScenes).mockResolvedValue({ currentProgramSceneName: "Gameplay", scenes: [] });
  vi.mocked(obsClient.request).mockImplementation(async (type) => {
    if (type === "GetInputList") return { inputs: [{ inputName: "Musik" }] };
    if (type === "GetInputSettings") return { inputSettings: { url: "http://127.0.0.1:18455/overlay/music?token=t" } };
    if (type === "GetInputMute") return { inputMuted: false };
    return { sceneItems: [] };
  });
  const status = await readObsOverlayStatus({ music: "http://localhost:18455/overlay/music?token=t" });
  expect(status.music?.[0]?.urlMatchesPairing).toBe(true);
});

it("liest die Maße der Alert-Quelle, die zum Token passt, sonst die erste, sonst nichts", async () => {
  const sources: Record<string, Record<string, unknown>> = {
    Alt: { url: "http://127.0.0.1:18455/overlay/alerts?token=alt", width: 800, height: 250 },
    Neu: { url: "http://localhost:18455/overlay/alerts?token=neu", height: 400 },
    Chat: { url: "http://127.0.0.1:18455/overlay/fusion-chat?token=neu", width: 100, height: 100 },
  };
  vi.mocked(obsClient.request).mockImplementation(async (type, data) => type === "GetInputList"
    ? { inputs: Object.keys(sources).map((inputName) => ({ inputName })) }
    : { inputSettings: sources[(data as { inputName: string }).inputName] });
  expect(await readObsSourceSize("alerts", "http://127.0.0.1:18455/overlay/alerts?token=neu")).toEqual({ width: 800, height: 400 });
  expect(await readObsSourceSize("alerts", "http://127.0.0.1:18455/overlay/alerts?token=x")).toEqual({ width: 800, height: 250 });
  expect(await readObsSourceSize("goals", "http://127.0.0.1:18455/overlay/goals?token=x")).toBeNull();
});
