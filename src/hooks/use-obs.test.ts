// @vitest-environment jsdom
/**
 * useObsRuntime/useObsMonitoring (§3.8b): die Hook-Schicht macht den bei OBS
 * GELESENEN Monitoring-Zustand verfügbar — sie behauptet ihn nie.
 *
 * 1. Mount ohne Verbindung: "unknown" (nicht "inactive") und null Requests.
 * 2. OBS wird "connected": ein lesender Request (GetInputAudioMonitorType),
 *    KEIN Setzen — die App schreibt OBS nicht ungefragt um.
 * 3. OBS geht wieder: der gelesene Wert wird verworfen, damit "active" nicht
 *    ohne Verbindung weiterleuchtet (§3.8 Akzeptanz 3).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

const { obsClient, settingsRepo } = vi.hoisted(() => ({
  obsClient: {
    request: vi.fn<(type: string, data?: Record<string, unknown>) => Promise<Record<string, unknown>>>(),
    isConnected: vi.fn<() => boolean>(() => true),
    connect: vi.fn(),
    disconnect: vi.fn(),
  },
  settingsRepo: { getAll: vi.fn(), set: vi.fn(), setMany: vi.fn() },
}));

vi.mock("@/services/obs/client", () => ({ obsClient }));
vi.mock("@/services/database", () => ({ settingsRepo }));

import { useObsMonitoring, useObsRuntime } from "./use-obs";
import { DEFAULT_APPEARANCE, DEFAULT_AUDIO } from "@cactus/contracts";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { obsMonitoringService } from "@/services/obs/monitoring";

function renderMonitoringHook() {
  return renderHook(() => {
    useObsRuntime(true);
    return useObsMonitoring();
  });
}

describe("useObsMonitoring (§3.8b)", () => {
  beforeEach(() => {
    obsClient.request.mockReset();
    obsClient.isConnected.mockReset();
    obsClient.isConnected.mockImplementation(() => true);
    settingsRepo.getAll.mockReset();
    settingsRepo.getAll.mockResolvedValue({ "obs.enabled": false }); // Auto-Connect bleibt still
    useConnectionStore.getState().setObs("disconnected", "stopped by user");
  });

  afterEach(() => {
    cleanup();
  });

  it("Start ohne OBS: unknown, kein Request, kein behauptetes Aus", async () => {
    const { result } = renderMonitoringHook();

    expect(result.current.state).toBe("unknown");
    expect(result.current.monitorType).toBeNull();
    await waitFor(() => expect(obsClient.request).not.toHaveBeenCalled());
  });

  it("verbunden werden liest den Zustand einmal — setzen tut die Hook nichts", async () => {
    obsClient.request.mockResolvedValue({ monitorType: "OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT" });
    const { result } = renderMonitoringHook();

    act(() => useConnectionStore.getState().setObs("connected", "127.0.0.1:4455"));

    await waitFor(() => expect(result.current.state).toBe("active"));
    expect(obsClient.request.mock.calls.map(([type]) => type)).toEqual(["GetInputAudioMonitorType"]);
    expect(result.current.monitorType).toBe("OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT");
    expect(result.current.desired).toBeNull();
  });

  it("gelesenes Monitoring aus bleibt aus — und umgekehrt wird aus dem Wunsch nichts", async () => {
    obsClient.request.mockResolvedValue({ monitorType: "OBS_MONITORING_TYPE_NONE" });
    const { result } = renderMonitoringHook();

    act(() => useConnectionStore.getState().setObs("connected", "127.0.0.1:4455"));

    await waitFor(() => expect(result.current.state).toBe("inactive"));
  });

  it("Trennung verwirft den Lesewert: unknown statt aktiv", async () => {
    obsClient.request.mockResolvedValue({ monitorType: "OBS_MONITORING_TYPE_MONITOR_ONLY" });
    const { result } = renderMonitoringHook();

    act(() => useConnectionStore.getState().setObs("connected", "127.0.0.1:4455"));
    await waitFor(() => expect(result.current.state).toBe("active"));

    act(() => useConnectionStore.getState().setObs("disconnected", "OBS closed the connection (code 1006)"));

    expect(result.current.state).toBe("unknown");
    expect(result.current.monitorType).toBeNull();
  });

  it("Fehlerzustand OBS: ebenfalls unknown, kein alter Erfolgszustand", async () => {
    obsClient.request.mockResolvedValue({ monitorType: "OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT" });
    const { result } = renderMonitoringHook();

    act(() => useConnectionStore.getState().setObs("connected", "127.0.0.1:4455"));
    await waitFor(() => expect(result.current.state).toBe("active"));

    act(() => useConnectionStore.getState().setObs("error", "OBS websocket error"));

    expect(result.current.state).toBe("unknown");
  });

  it("Ablehnung durch OBS bleibt als erklärbarer Fehler sichtbar", async () => {
    obsClient.request.mockRejectedValue(
      new Error("OBS request failed (GetInputAudioMonitorType, code 1104): Request type does not exist"),
    );
    const { result } = renderMonitoringHook();

    act(() => useConnectionStore.getState().setObs("connected", "127.0.0.1:4455"));

    await waitFor(() => expect(result.current.state).toBe("failed"));
    expect(result.current.monitorType).toBeNull();
    expect(result.current.detail).toContain("could not be read");
  });
});

/**
 * §14 Signalweg 3: „Das eigene Mithören ist OBS-Monitoring" — der Schalter
 * `audio.monitoringEnabled` IST dieser Auftrag, die Hook wendet ihn an. Drei
 * Grenzen gehören dazu: ohne OBS-Routing wird OBS nicht angefasst, es wird nie
 * `MONITOR_ONLY` gesetzt (das nähme den Ton aus dem Stream), und ein
 * ungespeicherter Draft ist kein Auftrag.
 */
describe("OBS-Monitoring folgt dem gespeicherten Wunsch (§14)", () => {
  const BOTH = "OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT";
  const NONE = "OBS_MONITORING_TYPE_NONE";

  /** OBS-Attrappe, die ihren Monitor-Typ wirklich ändert (kein Festwert-Mock). */
  function fakeObs(initial: string): () => string {
    let monitorType = initial;
    obsClient.request.mockImplementation(
      async (type: string, data?: Record<string, unknown>) => {
        if (type === "GetInputAudioMonitorType") return { monitorType };
        if (type === "SetInputAudioMonitorType") {
          monitorType = String(data?.monitorType ?? monitorType);
          return {};
        }
        return {};
      },
    );
    return () => monitorType;
  }

  /** Gespeicherter Zustand — so, wie `save()` ihn nach bestätigter Persistenz setzt. */
  function savedAudio(obsRoutingEnabled: boolean, monitoringEnabled: boolean): void {
    useSettingsStore.setState({
      settings: {
        appearance: DEFAULT_APPEARANCE,
        audio: { ...DEFAULT_AUDIO, obsRoutingEnabled, monitoringEnabled },
        dashboard: { layout: [] },
      },
    });
  }

  beforeEach(() => {
    // Requests sind ein Modul-Mock: ohne Reset zählt jeder Fall die Calls
    // seiner Vorgänger mit — die Sequenz-Assertions wären dann Zufall.
    obsClient.request.mockReset();
    obsClient.isConnected.mockReset();
    // true, nicht false: obsMonitoringService prüft die Verbindung, bevor es
    // Requests schickt — mit false bliebe der Snapshot "unknown" und jeder
    // dieser Fälle wäre eine leere Aussage.
    obsClient.isConnected.mockImplementation(() => true);
    settingsRepo.getAll.mockReset();
    settingsRepo.getAll.mockResolvedValue({ "obs.enabled": false }); // Auto-Connect bleibt still
    obsMonitoringService.forget();
    useSettingsStore.setState({ settings: null, draft: null, isDirty: false, saveError: null });
    // Verbindungszustand ist global — ohne diesen Reset sähe der Effekt beim
    // Mount „schon connected" und der setObs-Aufruf wäre kein Wechsel.
    useConnectionStore.getState().setObs("disconnected", "stopped by user");
  });

  afterEach(() => {
    // Hooks aus früheren Fällen bleiben sonst gemountet und reagieren auf
    // dieselbe Verbindungsänderung — Requests wären nicht mehr zählbar.
    cleanup();
  });

  it("Routing an, Monitoring an: Set auf MONITOR_AND_OUTPUT, dann Rücklesen", async () => {
    const readBack = fakeObs(NONE);
    savedAudio(true, true);
    const { result } = renderMonitoringHook();

    act(() => useConnectionStore.getState().setObs("connected", "127.0.0.1:4455"));

    await waitFor(() => expect(result.current.state).toBe("active"));
    expect(readBack()).toBe(BOTH);
    expect(result.current.desired).toBe(BOTH);
    expect(obsClient.request.mock.calls.map(([type]) => type)).toEqual([
      "GetInputAudioMonitorType",
      "SetInputAudioMonitorType",
      "GetInputAudioMonitorType",
    ]);
  });

  it("Routing an, Monitoring aus: Set auf NONE — nicht auf MONITOR_ONLY", async () => {
    const readBack = fakeObs(BOTH);
    savedAudio(true, false);
    renderMonitoringHook();

    act(() => useConnectionStore.getState().setObs("connected", "127.0.0.1:4455"));

    await waitFor(() => expect(readBack()).toBe(NONE));
    const setCall = obsClient.request.mock.calls.find(([type]) => type === "SetInputAudioMonitorType");
    expect(setCall?.[1]?.monitorType).toBe(NONE);
  });

  it("Routing aus: OBS wird nicht angefasst, nur gelesen", async () => {
    const readBack = fakeObs(BOTH);
    savedAudio(false, true);
    renderMonitoringHook();

    act(() => useConnectionStore.getState().setObs("connected", "127.0.0.1:4455"));
    await waitFor(() => expect(obsClient.request).toHaveBeenCalled());

    expect(obsClient.request.mock.calls.map(([type]) => type)).toEqual(["GetInputAudioMonitorType"]);
    expect(readBack()).toBe(BOTH);
  });

  it("ein ungespeicherter Draft ist kein Auftrag: kein weiteres OBS-Schreiben", async () => {
    fakeObs(NONE);
    savedAudio(true, false);
    renderMonitoringHook();

    act(() => useConnectionStore.getState().setObs("connected", "127.0.0.1:4455"));
    await waitFor(() => expect(obsClient.request).toHaveBeenCalled());
    const callsAfterConnect = obsClient.request.mock.calls.length;

    act(() => useSettingsStore.getState().updateAudio({ monitoringEnabled: true }));

    expect(obsClient.request.mock.calls.length).toBe(callsAfterConnect);
  });

  it("gespeicherte Änderung während der Verbindung wird angewendet", async () => {
    const readBack = fakeObs(NONE);
    savedAudio(true, false);
    renderMonitoringHook();

    act(() => useConnectionStore.getState().setObs("connected", "127.0.0.1:4455"));
    await waitFor(() => expect(obsClient.request).toHaveBeenCalled());
    expect(readBack()).toBe(NONE);

    savedAudio(true, true);

    await waitFor(() => expect(readBack()).toBe(BOTH));
  });
});
