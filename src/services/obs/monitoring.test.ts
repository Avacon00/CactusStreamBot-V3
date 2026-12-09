/**
 * OBS-Monitoring setzen + zurücklesen (§14 / §3.8b) — mit gemocktem obsClient.
 * Kern des Auftrags: die UI zeigt, was OBS gemeldet hat, nicht was die App
 * wollte. Deshalb prüft jede Case die gesendeten Requests UND den Snapshot.
 *
 * (a) bereits korrekt  → KEIN Set-Request           (Idempotenz, Reload)
 * (b) abweichend       → genau EIN Set-Request + Rücklesen
 * (c) Set-Fehler       → state "failed", kein "aktiv", Auftrag wiederholbar
 * (d) OBS offline      → "unknown" („nicht gelesen"), NICHT "inactive" („aus")
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { OBS_TTS_SOURCE_NAME } from "@cactus/contracts";
import type { ObsMonitoringSnapshot } from "@/services/obs/monitoring";

const { obsClient } = vi.hoisted(() => ({
  obsClient: {
    request: vi.fn<(type: string, data?: Record<string, unknown>) => Promise<Record<string, unknown>>>(),
    isConnected: vi.fn<() => boolean>(() => true),
  },
}));

vi.mock("./client", () => ({ obsClient }));

type MonitoringModule = typeof import("@/services/obs/monitoring");
type ObsMonitorType = import("@/services/obs/monitoring").ObsMonitorType;

const NONE: ObsMonitorType = "OBS_MONITORING_TYPE_NONE";
const MONITOR_ONLY: ObsMonitorType = "OBS_MONITORING_TYPE_MONITOR_ONLY";
const BOTH: ObsMonitorType = "OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT";

/** Frisches Modul pro Case: der Snapshot ist Modulkapsel-Zustand. */
let obsMonitoring: MonitoringModule;

function sentRequests(type: string): Array<Record<string, unknown> | undefined> {
  return obsClient.request.mock.calls
    .filter(([requestType]) => requestType === type)
    .map(([, data]) => data);
}

/**
 * Simuliert eine OBS-Quelle, deren Monitoring-Typ sich nur durch
 * SetInputAudioMonitorType ändert — inklusive Rücklese-Pflicht der App.
 */
function fakeObs(initial: ObsMonitorType): { reads: () => number; sets: () => number } {
  let current = initial;
  let reads = 0;
  let sets = 0;
  obsClient.request.mockImplementation(async (type: string, data?: Record<string, unknown>) => {
    if (type === "GetInputAudioMonitorType") {
      reads += 1;
      return { monitorType: current };
    }
    sets += 1;
    const wanted = data?.monitorType as ObsMonitorType | undefined;
    if (wanted === NONE || wanted === MONITOR_ONLY || wanted === BOTH) current = wanted;
    return {}; // OBS bestätigt das Setzen, meldet aber keinen Wert
  });
  return { reads: () => reads, sets: () => sets };
}

/**
 * Der Snapshot ist Modulkapsel-Zustand (eine OBS-Verbindung, ein Zustand),
 * deshalb bekommt jede Case ein frisches Modul und frische Client-Attrappen.
 */
beforeEach(async () => {
  vi.resetModules();
  obsClient.request.mockReset();
  obsClient.isConnected.mockReset();
  obsClient.isConnected.mockImplementation(() => true);
  obsMonitoring = await import("@/services/obs/monitoring");
});

describe("obsMonitoringService (§14/§3.8b)", () => {
  it("(a) bereits korrekt gesetzt: kein Set-Request, Anzeige aus dem Lesewert", async () => {
    const obs = fakeObs(BOTH);

    const snapshot = await obsMonitoring.obsMonitoringService.ensure(BOTH);

    expect(obs.sets()).toBe(0);
    expect(sentRequests("SetInputAudioMonitorType")).toHaveLength(0);
    expect(snapshot.state).toBe("active");
    expect(snapshot.monitorType).toBe(BOTH);
    expect(snapshot.detail).toContain("no SetInputAudioMonitorType sent");
    expect(obsMonitoring.obsMonitoringIsActive(snapshot)).toBe(true);
  });

  it("(a2) Reload nach erfolgreichem Setzen konfiguriert OBS nicht erneut um", async () => {
    const obs = fakeObs(NONE);

    const first = await obsMonitoring.obsMonitoringService.ensure(MONITOR_ONLY);
    const second = await obsMonitoring.obsMonitoringService.ensure(MONITOR_ONLY);

    expect(obs.sets()).toBe(1); // nur der erste Umlauf schrieb
    expect(first.state).toBe("active");
    expect(second.state).toBe("active");
    expect(second.monitorType).toBe(MONITOR_ONLY);
    expect(obs.reads()).toBe(3); // read, Rücklesen, read beim zweiten Umlauf
  });

  it("(b) abweichend: genau EIN Set mit OBS-Payload, danach Rücklesen", async () => {
    const obs = fakeObs(NONE);

    const snapshot = await obsMonitoring.obsMonitoringService.ensure(BOTH);

    expect(obs.sets()).toBe(1);
    expect(sentRequests("SetInputAudioMonitorType")).toEqual([
      { inputName: OBS_TTS_SOURCE_NAME, monitorType: BOTH },
    ]);
    expect(obs.reads()).toBe(2);
    expect(snapshot.state).toBe("active");
    expect(snapshot.monitorType).toBe(BOTH);
    expect(snapshot.desired).toBe(BOTH);
    expect(snapshot.detail).toContain("OBS confirms");
  });

  it("(b2) Monitoring aus ist ein gelesener, kein gewünschter Zustand", async () => {
    const obs = fakeObs(BOTH);

    const snapshot = await obsMonitoring.obsMonitoringService.ensure(NONE);

    expect(obs.sets()).toBe(1);
    expect(snapshot.state).toBe("inactive");
    expect(snapshot.monitorType).toBe(NONE);
    expect(obsMonitoring.obsMonitoringIsActive(snapshot)).toBe(false);
  });

  it("(c) Set-Fehler: gemerkter Fehler, kein aktiv, Auftrag bleibt wiederholbar", async () => {
    obsClient.request.mockImplementation(async (type: string) => {
      if (type === "SetInputAudioMonitorType") {
        // requestStatus realer obs-websocket-5.x-Form (GenericError = 205).
        throw new Error(
          "OBS request failed (SetInputAudioMonitorType, code 205): Failed to set the audio monitor type",
        );
      }
      return { monitorType: NONE };
    });

    const snapshot = await obsMonitoring.obsMonitoringService.ensure(BOTH);

    expect(snapshot.state).toBe("failed");
    expect(snapshot.failedPhase).toBe("set");
    expect(snapshot.monitorType).toBeNull(); // der Wunsch wird nie zum Anzeigewert
    expect(obsMonitoring.obsMonitoringIsActive()).toBe(false);
    expect(snapshot.desired).toBe(BOTH);
    expect(snapshot.detail).toContain("OBS rejected SetInputAudioMonitorType");
    expect(snapshot.detail).toContain("code 205");
    expect(obsMonitoring.getObsMonitoringSnapshot()).toBe(snapshot);

    // Wiederholbar: derselbe Auftrag, nachdem OBS ihn durchlässt.
    const obs = fakeObs(NONE);
    const retry = await obsMonitoring.obsMonitoringService.retry();
    expect(retry.state).toBe("active");
    expect(retry.monitorType).toBe(BOTH);
    expect(obs.sets()).toBe(1);
  });

  it("(d) OBS offline: nicht gelesen, kein Request, nicht inactive", async () => {
    obsClient.isConnected.mockImplementation(() => false);

    const snapshot = await obsMonitoring.obsMonitoringService.ensure(BOTH);

    expect(obsClient.request).not.toHaveBeenCalled();
    expect(snapshot.state).toBe("unknown");
    expect(snapshot.monitorType).toBeNull();
    expect(obsMonitoring.obsMonitoringIsActive(snapshot)).toBe(false);
    expect(snapshot.detail).toContain("OBS is not connected");
    expect(snapshot.desired).toBe(BOTH); // Auftrag bleibt für retry() erhalten
  });

  it("(d2) rein lesend ohne Verbindung: derselbe unknown-Zustand", async () => {
    obsClient.isConnected.mockImplementation(() => false);

    const snapshot = await obsMonitoring.obsMonitoringService.refresh();

    expect(obsClient.request).not.toHaveBeenCalled();
    expect(snapshot.state).toBe("unknown");
  });

  it("(e) Get scheitert (OBS vor 27.0 / obs-websocket vor 5.0.0): kein blindes Setzen", async () => {
    obsClient.request.mockImplementation(async () => {
      // RequestStatus::UnknownRequestType = 204 (obs-websocket 5.x-Protokoll).
      throw new Error(
        "OBS request failed (GetInputAudioMonitorType, code 204): The request type does not exist",
      );
    });

    const snapshot = await obsMonitoring.obsMonitoringService.ensure(BOTH);

    expect(sentRequests("SetInputAudioMonitorType")).toHaveLength(0);
    expect(snapshot.state).toBe("failed");
    expect(snapshot.failedPhase).toBe("read");
    expect(snapshot.monitorType).toBeNull();
    expect(snapshot.desired).toBe(BOTH);
    expect(snapshot.detail).toContain("could not be read");
    expect(snapshot.detail).toContain("code 204");
  });

  it("(e1b) Quelle fehlt: RequestStatus::ResourceNotFound bleibt als Fehler sichtbar", async () => {
    obsClient.request.mockImplementation(async (type: string) => {
      if (type === "GetInputAudioMonitorType") {
        // RequestStatus::ResourceNotFound = 600 — OBS nennt so fehlende Inputs.
        throw new Error("OBS request failed (GetInputAudioMonitorType, code 600): Input not found");
      }
      return {};
    });

    const snapshot = await obsMonitoring.obsMonitoringService.ensure(BOTH);

    expect(sentRequests("SetInputAudioMonitorType")).toHaveLength(0);
    expect(snapshot.state).toBe("failed");
    expect(snapshot.detail).toContain("code 600");
    expect(obsMonitoring.presentObsMonitoring(snapshot).badge).toBe("danger");
  });

  it("(e2) unbekannter Monitor-Typ von OBS: Fehler, kein active", async () => {
    obsClient.request.mockImplementation(async () => ({ monitorType: "OBS_MONITORING_TYPE_FUTURE" }));

    const snapshot = await obsMonitoring.obsMonitoringService.refresh();

    expect(snapshot.state).toBe("failed");
    expect(snapshot.monitorType).toBeNull();
    expect(snapshot.detail).toContain("unknown audio monitor type");
  });

  it("(f) Set akzeptiert, Rücklesen widerspricht: die UI zeigt den Lesewert", async () => {
    // OBS lässt das Setzen durchgehen, ändert seinen Typ aber nicht.
    obsClient.request.mockImplementation(async (type: string) =>
      type === "SetInputAudioMonitorType" ? {} : { monitorType: NONE },
    );

    const snapshot = await obsMonitoring.obsMonitoringService.ensure(BOTH);

    expect(sentRequests("SetInputAudioMonitorType")).toHaveLength(1);
    expect(snapshot.state).toBe("inactive");
    expect(snapshot.monitorType).toBe(NONE);
    expect(obsMonitoring.obsMonitoringIsActive(snapshot)).toBe(false);
    expect(snapshot.detail).toContain("did not apply");
  });

  it("(g) Set ok, Rücklese-Fehler: erklärbarer Zustand statt Erfolgsmeldung", async () => {
    let reads = 0;
    obsClient.request.mockImplementation(async (type: string) => {
      if (type === "SetInputAudioMonitorType") return {};
      reads += 1;
      if (reads === 1) return { monitorType: NONE };
      throw new Error("OBS request timed out: GetInputAudioMonitorType");
    });

    const snapshot = await obsMonitoring.obsMonitoringService.ensure(BOTH);

    expect(snapshot.state).toBe("failed");
    expect(snapshot.failedPhase).toBe("read");
    expect(snapshot.monitorType).toBeNull();
    expect(snapshot.detail).toContain("accepted SetInputAudioMonitorType");
    expect(snapshot.detail).toContain("read-back failed");
  });

  it("(h) Verbindung weg: ein gelesenes active darf nicht weiterleuchten", async () => {
    fakeObs(BOTH);
    await obsMonitoring.obsMonitoringService.refresh();
    expect(obsMonitoring.getObsMonitoringSnapshot().state).toBe("active");

    obsMonitoring.obsMonitoringService.forget();
    const after = obsMonitoring.getObsMonitoringSnapshot();

    expect(after.state).toBe("unknown");
    expect(after.monitorType).toBeNull();
    expect(obsMonitoring.obsMonitoringIsActive()).toBe(false);
    expect(after.desired).toBeNull(); // nie ein Setz-Auftrag erteilt
  });

  it("(i) Snapshot-Referenz bleibt stabil, bis sich der Zustand ändert (Store-Tap)", async () => {
    const before = obsMonitoring.getObsMonitoringSnapshot();
    expect(obsMonitoring.getObsMonitoringSnapshot()).toBe(before);

    fakeObs(NONE);
    const notify = vi.fn();
    const unsubscribe = obsMonitoring.subscribeObsMonitoring(notify);
    await obsMonitoring.obsMonitoringService.refresh();
    unsubscribe();

    expect(notify.mock.calls.length).toBeGreaterThanOrEqual(1);
    const after = obsMonitoring.getObsMonitoringSnapshot();
    expect(after).not.toBe(before);
    expect(after.state).toBe("inactive");

    // Kein weiterer Emit ohne Zustandsänderung (Endlosschleifen-Guard).
    const callsBefore = notify.mock.calls.length;
    obsMonitoring.subscribeObsMonitoring(notify)();
    expect(notify.mock.calls.length).toBe(callsBefore);
  });
});

describe("presentObsMonitoring (§3.8 Akzeptanz 2: die UI zeigt Gelesenes)", () => {
  function snapshotOf(partial: Partial<ObsMonitoringSnapshot>): ObsMonitoringSnapshot {
    return {
      state: "unknown",
      monitorType: null,
      desired: null,
      detail: "",
      failedPhase: null,
      checkedAt: "2026-11-12T12:00:00.000Z",
      ...partial,
    };
  }

  it("nicht gelesen bleibt nicht gelesen: weder aktiv noch aus", () => {
    const view = obsMonitoring.presentObsMonitoring(
      snapshotOf({ detail: "OBS is not connected — the monitoring state has not been read" }),
    );
    expect(view.labelKey).toBe("settings.audio.obsMonitoring.notRead");
    expect(view.badge).toBe("neutral");
    expect(view.monitoring).toBe(false);
    expect(view.retryable).toBe(false); // nie ein Auftrag erteilt
  });

  it("Fehler: danger plus wiederholbar, Text bleibt die OBS-Meldung", () => {
    const view = obsMonitoring.presentObsMonitoring(
      snapshotOf({ state: "failed", failedPhase: "set", desired: BOTH, detail: "OBS rejected ..." }),
    );
    expect(view.labelKey).toBe("settings.audio.obsMonitoring.failed");
    expect(view.badge).toBe("danger");
    expect(view.retryable).toBe(true);
    expect(view.monitoring).toBe(false);
    expect(view.detail).toBe("OBS rejected ...");
  });

  it("gelesen und übereinstimmend: Erfolg", () => {
    const view = obsMonitoring.presentObsMonitoring(
      snapshotOf({ state: "active", monitorType: BOTH, desired: BOTH }),
    );
    expect(view.badge).toBe("success");
    expect(view.monitoring).toBe(true);
    expect(view.retryable).toBe(false);
  });

  it("Set akzeptiert, OBS meldet aber weiter aus: Warnung, kein Erfolg", () => {
    const view = obsMonitoring.presentObsMonitoring(
      snapshotOf({ state: "inactive", monitorType: NONE, desired: BOTH }),
    );
    expect(view.badge).toBe("warning");
    expect(view.monitoring).toBe(false);
    expect(view.retryable).toBe(true);
    expect(view.labelKey).toBe("settings.audio.obsMonitoring.inactive");
  });
});

/**
 * Serie statt Parallelität (§14/§3.8b, Befund 12.11.2026 aus dem Review von
 * Welle 14): `use-obs.ts` ruft den Auftrag aus zwei Abonnements — Verbindung
 * wird "connected" UND gespeicherte Einstellungen ändern sich. Ohne Kette
 * lesen beide Läufe denselben alten OBS-Wert und senden doppelt.
 */
describe("obsMonitoringService ist serialisiert (Befund 12.11.)", () => {
  it("(e) zwei parallele gleiche Aufträge schreiben OBS genau einmal an", async () => {
    let current: ObsMonitorType = NONE;
    let sets = 0;
    obsClient.request.mockImplementation(async (type, data) => {
      if (type === "GetInputAudioMonitorType") {
        // Der Wert wird BEIM ANRUF eingefroren, nicht bei der Antwort — genau
        // so antwortet ein echter Round-Trip. Ohne diese Ehrlichkeit wäre der
        // Race nicht reproduzierbar und der Test ein Blindgänger (gemessen:
        // mit späterem Lesen blieb sets auch ohne Serie bei 1).
        const seenAtCallTime = current;
        await new Promise((resolve) => {
          setTimeout(resolve, 5);
        });
        return { monitorType: seenAtCallTime };
      }
      sets += 1;
      const wanted = data?.monitorType as ObsMonitorType | undefined;
      if (wanted !== undefined) current = wanted;
      return {};
    });

    const { obsMonitoringService } = obsMonitoring;
    const [first, second] = await Promise.all([
      obsMonitoringService.ensure(BOTH),
      obsMonitoringService.ensure(BOTH),
    ]);

    expect(sets).toBe(1);
    expect(first.monitorType).toBe(BOTH);
    expect(second.monitorType).toBe(BOTH);
  });

  it("(f) zwei verschiedene Aufträge: keiner geht verloren, der letzte bleibt stehen", async () => {
    let current: ObsMonitorType = NONE;
    const order: ObsMonitorType[] = [];
    obsClient.request.mockImplementation(async (type, data) => {
      if (type === "GetInputAudioMonitorType") return { monitorType: current };
      const wanted = data?.monitorType as ObsMonitorType;
      order.push(wanted);
      current = wanted;
      return {};
    });

    const { obsMonitoringService } = obsMonitoring;
    const [, second] = await Promise.all([
      obsMonitoringService.ensure(MONITOR_ONLY),
      obsMonitoringService.ensure(BOTH),
    ]);

    // Ausgeführt in Reihenfolge des Wunsches, nicht im Wettlauf.
    expect(order).toEqual([MONITOR_ONLY, BOTH]);
    expect(current).toBe(BOTH);
    expect(second.monitorType).toBe(BOTH);
  });
});
