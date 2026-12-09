/**
 * Source-Setup × Monitoring (§14 / §3.8b): ensureCactusAudioSource() liest nach
 * dem Anlegen/Auffrischen den OBS-Monitoring-Zustand und setzt ihn, wenn ein
 * Auftrag vorliegt — ausdrücklich vom Aufrufer übergeben ODER aus den
 * gespeicherten Einstellungen abgeleitet (dieselbe Funktion
 * `desiredMonitorType` aus src/hooks/use-obs.ts, die auch der Runtime-Pfad
 * dort benutzt; Auslegung des Flags siehe services/obs/monitoring.ts).
 *
 * Bewusst NICHT enthalten: ein zweites Auslegungs-Exemplar von
 * audio.monitoringEnabled und niemals OBS_MONITORING_TYPE_MONITOR_ONLY — das
 * nähme den Ton aus Stream/Aufnahme. Ohne OBS-Routing (Wunsch null) darf das
 * Setup OBS nicht umschreiben, dann wird nur zurückgelesen.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_AUDIO,
  OBS_TTS_SOURCE_NAME,
  type AudioSettings,
  type OverlayPairing,
} from "@cactus/contracts";

const { obsClient, useOverlayStore, checkPairing, pair, useSettingsStore } = vi.hoisted(() => ({
  obsClient: {
    request: vi.fn<(type: string, data?: Record<string, unknown>) => Promise<Record<string, unknown>>>(),
    isConnected: vi.fn<() => boolean>(() => true),
  },
  useOverlayStore: { getState: vi.fn() },
  checkPairing: vi.fn(),
  pair: vi.fn(),
  useSettingsStore: { getState: vi.fn<() => { settings: { audio: AudioSettings } | null }>() },
}));

vi.mock("./client", () => ({ obsClient }));
vi.mock("@/stores/useOverlayStore", () => ({ useOverlayStore }));
vi.mock("@/stores/useSettingsStore", () => ({ useSettingsStore }));
vi.mock("@/services/gateway", () => ({ gatewayService: { checkPairing } }));

const PAIRING: OverlayPairing = {
  overlayId: "ov-audio",
  route: "audio",
  token: "tok",
  url: "http://127.0.0.1:18455/overlay/audio?token=tok",
};

type AudioSourceModule = typeof import("@/services/obs/audio-source");
type MonitoringModule = typeof import("@/services/obs/monitoring");
type ObsMonitorType = import("@/services/obs/monitoring").ObsMonitorType;

const NONE: ObsMonitorType = "OBS_MONITORING_TYPE_NONE";
const BOTH: ObsMonitorType = "OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT";

let obsAudioService: AudioSourceModule["obsAudioService"];
let obsMonitoring: MonitoringModule;

/** Eine OBS-Instanz, die eine Quelle und einen Monitoring-Typ besitzt. */
function fakeObs(options: {
  sourceExists: boolean;
  monitorType: ObsMonitorType;
  setRejects?: Error;
  getRejects?: Error;
  ignoreRouting?: boolean;
}): { sets: () => number } {
  let current = options.monitorType;
  let sets = 0;
  let inputSettings: Record<string, unknown> = {};
  obsClient.request.mockImplementation(async (type: string, data?: Record<string, unknown>) => {
    switch (type) {
      case "GetInputList":
        return {
          inputs: options.sourceExists
            ? [{ inputName: OBS_TTS_SOURCE_NAME, inputKind: "browser_source" }]
            : [],
        };
      case "GetSceneList":
        return { currentProgramSceneName: "Scene", scenes: [{ sceneName: "Scene" }] };
      case "CreateInput":
      case "SetInputSettings": {
        inputSettings = { ...data?.inputSettings as Record<string, unknown> };
        // GetInputSettings may omit source defaults.
        delete inputSettings.is_local_file;
        delete inputSettings.restart_when_active;
        delete inputSettings.shutdown;
        if (options.ignoreRouting) inputSettings.reroute_audio = false;
        return {};
      }
      case "GetInputSettings":
        return { inputSettings };
      case "GetInputDefaultSettings":
        return { defaultInputSettings: { is_local_file: false, restart_when_active: false, shutdown: false } };
      case "GetInputAudioMonitorType":
        if (options.getRejects) throw options.getRejects;
        return { monitorType: current };
      case "SetInputAudioMonitorType":
        if (options.setRejects) throw options.setRejects;
        sets += 1;
        current = (data?.monitorType as ObsMonitorType) ?? current;
        return {};
      default:
        return {}; // SetInputSettings / CreateInput
    }
  });
  return { sets: () => sets };
}

function callsOf(type: string): Array<Record<string, unknown> | undefined> {
  return obsClient.request.mock.calls.filter(([t]) => t === type).map(([, data]) => data);
}

/** Gespeicherter Audio-Wunsch (nie der Draft — use-obs.ts gilt als Maßstab). */
function storedAudio(patch: Partial<AudioSettings>): void {
  useSettingsStore.getState.mockReturnValue({ settings: { audio: { ...DEFAULT_AUDIO, ...patch } } });
}

describe("obsAudioService.ensureCactusAudioSource + Monitoring (§3.8b)", () => {
  beforeEach(async () => {
    vi.resetModules();
    obsClient.request.mockReset();
    obsClient.isConnected.mockReset();
    obsClient.isConnected.mockImplementation(() => true);
    checkPairing.mockReset().mockResolvedValue(true);
    pair.mockReset();
    useSettingsStore.getState.mockReset().mockReturnValue({ settings: null });
    useOverlayStore.getState.mockReturnValue({
      pairings: [PAIRING],
      pair,
      saveError: null,
    });
    obsAudioService = (await import("@/services/obs/audio-source")).obsAudioService;
    obsMonitoring = await import("@/services/obs/monitoring");
  });

  it("bestehende Quelle, Monitoring bereits korrekt: kein Set-Request, Snapshot gelesen", async () => {
    const obs = fakeObs({ sourceExists: true, monitorType: BOTH });

    await obsAudioService.ensureCactusAudioSource({ monitorType: BOTH });

    expect(callsOf("SetInputSettings")).toHaveLength(1); // URL/Flags aufgefrischt
    expect(obs.sets()).toBe(0);
    expect(callsOf("SetInputAudioMonitorType")).toHaveLength(0);
    expect(obsMonitoring.getObsMonitoringSnapshot().state).toBe("active");
    expect(obsMonitoring.getObsMonitoringSnapshot().monitorType).toBe(BOTH);
  });

  it("neue Quelle + Auftrag Abweichung: genau EIN Set, dann Rücklesen", async () => {
    const obs = fakeObs({ sourceExists: false, monitorType: NONE });

    await obsAudioService.ensureCactusAudioSource({ monitorType: BOTH });

    expect(callsOf("CreateInput")).toEqual([{
      inputName: OBS_TTS_SOURCE_NAME,
      inputKind: "browser_source",
      sceneName: "Scene",
      sceneItemEnabled: true,
      inputSettings: {
        url: PAIRING.url, width: 640, height: 360,
        is_local_file: false, restart_when_active: false, shutdown: false, reroute_audio: true,
      },
    }]);
    expect(obs.sets()).toBe(1);
    expect(callsOf("SetInputAudioMonitorType")).toEqual([
      { inputName: OBS_TTS_SOURCE_NAME, monitorType: BOTH },
    ]);
    expect(obsMonitoring.getObsMonitoringSnapshot().monitorType).toBe(BOTH);
  });

  it("ersetzt eine abgelaufene Audio-URL durch ein bestätigtes Pairing", async () => {
    fakeObs({ sourceExists: true, monitorType: NONE });
    const updated = { ...PAIRING, token: "fresh", url: PAIRING.url.replace("=tok", "=fresh") };
    checkPairing.mockResolvedValueOnce(false);
    pair.mockResolvedValue(updated);

    await obsAudioService.ensureCactusAudioSource();

    expect(pair).toHaveBeenCalledWith("audio");
    expect(checkPairing.mock.calls).toEqual([[PAIRING], [updated]]);
    expect(callsOf("SetInputSettings")).toEqual([
      expect.objectContaining({ inputSettings: expect.objectContaining({ url: updated.url }) }),
    ]);
  });

  it("meldet Fehler, wenn OBS das Audio-Routing beim Rücklesen ablehnt", async () => {
    fakeObs({ sourceExists: true, monitorType: NONE, ignoreRouting: true });
    await expect(obsAudioService.ensureCactusAudioSource()).rejects.toThrow("did not confirm");
    expect(callsOf("GetInputAudioMonitorType")).toHaveLength(0);
  });

  it("ohne Auftrag wird nur gelesen — OBS wird nicht umgeschrieben", async () => {
    const obs = fakeObs({ sourceExists: true, monitorType: NONE });

    await obsAudioService.ensureCactusAudioSource();

    expect(obs.sets()).toBe(0);
    const snapshot = obsMonitoring.getObsMonitoringSnapshot();
    expect(snapshot.state).toBe("inactive");
    expect(snapshot.desired).toBeNull();
  });

  // ── monitorType erreichbar machen (Befund Klasse E: beide UI-Aufrufer
  //    rufen ensureCactusAudioSource() argumentlos auf, der Parameter war
  //    toter Code). Genau dieser argumentlose Aufruf ist hier der Prüfweg.

  it("Einstellungen (OBS-Routing + Mithören an): argumentloser Aufruf setzt MONITOR_AND_OUTPUT", async () => {
    const obs = fakeObs({ sourceExists: true, monitorType: NONE });
    storedAudio({ obsRoutingEnabled: true, monitoringEnabled: true });

    await obsAudioService.ensureCactusAudioSource();

    expect(obs.sets()).toBe(1);
    expect(callsOf("SetInputAudioMonitorType")).toEqual([
      { inputName: OBS_TTS_SOURCE_NAME, monitorType: BOTH },
    ]);
    const snapshot = obsMonitoring.getObsMonitoringSnapshot();
    expect(snapshot.desired).toBe(BOTH);
    expect(snapshot.state).toBe("active"); // Rücklesen: OBS meldet BOTH
  });

  it("Einstellungen (OBS-Routing an, Mithören aus): Auftrag NONE — und NIE MONITOR_ONLY", async () => {
    const obs = fakeObs({ sourceExists: true, monitorType: BOTH });
    storedAudio({ obsRoutingEnabled: true, monitoringEnabled: false });

    await obsAudioService.ensureCactusAudioSource();

    expect(obs.sets()).toBe(1);
    const sets = callsOf("SetInputAudioMonitorType");
    expect(sets).toEqual([{ inputName: OBS_TTS_SOURCE_NAME, monitorType: NONE }]);
    expect(sets.some((call) => call?.monitorType === "OBS_MONITORING_TYPE_MONITOR_ONLY")).toBe(false);
    expect(obsMonitoring.getObsMonitoringSnapshot().state).toBe("inactive");
  });

  it("Mithören an, aber OBS-Routing aus: das Setup schreibt OBS nicht um (nur gelesen)", async () => {
    const obs = fakeObs({ sourceExists: true, monitorType: BOTH });
    storedAudio({ obsRoutingEnabled: false, monitoringEnabled: true });

    await obsAudioService.ensureCactusAudioSource();

    expect(obs.sets()).toBe(0);
    const snapshot = obsMonitoring.getObsMonitoringSnapshot();
    expect(snapshot.desired).toBeNull();
    expect(snapshot.state).toBe("active");
  });

  it("ausdrücklicher Auftrag des Aufrufers schlägt die Einstellung", async () => {
    const obs = fakeObs({ sourceExists: true, monitorType: NONE });
    storedAudio({ obsRoutingEnabled: true, monitoringEnabled: true });

    await obsAudioService.ensureCactusAudioSource({ monitorType: NONE });

    // Wunsch wäre BOTH, Auftrag ist NONE → OBS bleibt, wie es ist (NONE), kein Set.
    expect(obs.sets()).toBe(0);
    expect(obsMonitoring.getObsMonitoringSnapshot().desired).toBe(NONE);
  });

  it("Set scheitert bei ausdrücklichem Auftrag: ehrlicher Fehler, kein stiller Erfolg", async () => {
    fakeObs({
      sourceExists: true,
      monitorType: NONE,
      // RequestStatus::GenericError = 205
      setRejects: new Error("OBS request failed (SetInputAudioMonitorType, code 205): Failed to set it"),
    });

    await expect(obsAudioService.ensureCactusAudioSource({ monitorType: BOTH })).rejects.toThrow(
      /OBS rejected SetInputAudioMonitorType/,
    );

    const snapshot = obsMonitoring.getObsMonitoringSnapshot();
    expect(snapshot.state).toBe("failed");
    expect(snapshot.monitorType).toBeNull();
    expect(snapshot.desired).toBe(BOTH); // wiederholbar
  });

  it("Get scheitert (alte OBS-Version): rein lesend wirft das Setup nicht", async () => {
    const obs = fakeObs({
      sourceExists: true,
      monitorType: NONE,
      // RequestStatus::UnknownRequestType = 204
      getRejects: new Error("OBS request failed (GetInputAudioMonitorType, code 204): Unknown request type"),
    });

    await expect(obsAudioService.ensureCactusAudioSource()).resolves.toBeUndefined();

    expect(obs.sets()).toBe(0); // kein blindes Setzen hinter einem fehlgeschlagenen Lesen
    expect(obsMonitoring.getObsMonitoringSnapshot().state).toBe("failed");
  });
});
