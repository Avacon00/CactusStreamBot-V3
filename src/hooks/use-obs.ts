/**
 * OBS-Laufzeit (§14, Hooks-Schicht): Auto-Connect beim App-Start + ehrlicher
 * Retry. obs-client.ts verbindet sich bewusst NICHT selbst neu (Retry ist
 * Hooks-Aufgabe, siehe Header dort).
 *
 * Semantik:
 * - Connect nur bei obs.enabled=true UND gesetztem obs.host — „aktiviert,
 *   aber nicht konfiguriert" bleibt still (die Settings-Seite zeigt den
 *   Zustand ehrlich; kein Raten von Host-Werten, §07).
 * - Fehlversuch → ConnectionStore steht bereits auf „error" mit Meldung
 *   (obsClient) — hier nur Debug-Log, kein doppeltes Fehler-Buch.
 * - Retry alle 45 s bei „disconnected"/„error", NIE nach manuellem Trennen
 *   (Detail „stopped by user" — Nutzerentscheid wird nicht überfahren).
 * - In-Flight-Guard gegen überlappende Connects (StrictMode/Intervall).
 *
 * CSP: connect-src in tauri.conf.json erlaubt ws: auch zu localhost und LAN-Hosts.
 *
 * OBS-Monitoring (§3.8b): useObsMonitoring() liefert den Snapshot aus
 * obs/services/monitoring.ts — also den bei OBS GELESENEN Zustand. Der
 * Runtime-Effekt liest ihn bei „connected" einmal nach (reines Lesen, die App
 * schreibt OBS nicht ungefragt um) und verwirft ihn bei Trennung: ein alter
 * „aktiv"-Wert wäre nach dem Trennen eine Behauptung, kein Faktum.
 */

import * as React from "react";
import type { AudioSettings } from "@cactus/contracts";
import { settingsRepo } from "@/services/database";
import { securityService } from "@/services/security";
import { obsClient } from "@/services/obs/client";
import {
  getObsMonitoringSnapshot,
  obsMonitoringService,
  subscribeObsMonitoring,
  type ObsMonitorType,
  type ObsMonitoringSnapshot,
} from "@/services/obs/monitoring";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useSettingsStore } from "@/stores/useSettingsStore";

const RETRY_INTERVAL_MS = 45_000;
const STOPPED_DETAIL = "stopped by user";

/**
 * §14 Signalweg 3: „Das eigene Mithören ist OBS-Monitoring und unabhängig von
 * der Ausgabe an Stream/Aufnahme." Der Schalter `audio.monitoringEnabled` ist
 * genau dieser Signalweg — die Webview-Wiedergabe ist der Fallback, wenn kein
 * OBS-Routing läuft, nicht die Erfüllung.
 *
 * `MONITOR_AND_OUTPUT` und bewusst NIE `MONITOR_ONLY`: letzteres nimmt den Ton
 * aus Stream/Aufnahme heraus, also das Gegenteil der Forderung.
 *
 * Rückgabe `null` = „OBS nicht anfassen, nur lesen": ohne OBS-Routing existiert
 * die Quelle „Cactus" für den Nutzer nicht, und ein Set-Auftrag würde dann
 * einen Fehler melden, den niemand bestellt hat.
 */
export function desiredMonitorType(audio?: AudioSettings | null): ObsMonitorType | null {
  if (audio === undefined || audio === null || !audio.obsRoutingEnabled) return null;
  return audio.monitoringEnabled
    ? "OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT"
    : "OBS_MONITORING_TYPE_NONE";
}

/**
 * Wendet den GESPEICHERTEN Wunsch an (nie den Draft — sonst schreibt die App
 * bei jedem Klick in OBS um). Reines Lesen, wenn OBS-Routing aus ist.
 */
async function applyObsMonitoringFromSettings(): Promise<void> {
  const desired = desiredMonitorType(useSettingsStore.getState().settings?.audio);
  if (desired === null) {
    await obsMonitoringService.refresh();
    return;
  }
  await obsMonitoringService.ensure(desired);
}

let connectInFlight = false;
let retryInterval: ReturnType<typeof setInterval> | null = null;

async function attemptConnect(): Promise<void> {
  if (connectInFlight || obsClient.isConnected()) return;
  // Guard VOR dem ersten await setzen (Befund 11.11.): Zwei gleichzeitige
  // Aufrufe — StrictMode-Doppelmount, oder Retry-Tick plus Konfig-Änderung —
  // kamen sonst beide durch die Prüfung, lasen beide die Settings und riefen
  // beide obsClient.connect() auf. client.ts weist `socket` erst NACH dem await
  // zu, also traf socket?.disconnect() ins Leere und der zweite WebSocket blieb
  // verwaist (nie wieder geschlossen).
  connectInFlight = true;
  try {
    let enabled = false;
    let host = "";
    let port = 4455;
    try {
      const all = await settingsRepo.getAll();
      enabled = all["obs.enabled"] === true;
      host = typeof all["obs.host"] === "string" ? (all["obs.host"] as string).trim() : "";
      const rawPort = all["obs.port"];
      if (typeof rawPort === "number" && Number.isFinite(rawPort)) {
        port = rawPort;
      } else if (typeof rawPort === "string" && rawPort.trim() !== "" && Number.isFinite(Number(rawPort))) {
        port = Number(rawPort); // defensiv: UI-Eingabe könnte als String persistiert sein
      }
    } catch (err) {
      console.debug("[obs] settings unreadable:", err instanceof Error ? err.message : String(err));
      return; // Lesefehler → kein Verbindungsversuch mit geratenen Werten (§06)
    }

    const current = useConnectionStore.getState().obs;
    if (!enabled || host === "" || current.state === "checking" || current.detail === STOPPED_DETAIL) return;

    await obsClient.connect(host, port);
  } catch (err) {
    console.debug("[obs] connect:", err instanceof Error ? err.message : String(err));
  } finally {
    connectInFlight = false;
  }
}

/** Auto-Connect governs retries; a manually opened connection stays active. */
function retryTick(): void {
  const obs = useConnectionStore.getState().obs;
  if (obs.state !== "disconnected" && obs.state !== "error" && obs.state !== "not-configured") return;
  if (obs.detail === STOPPED_DETAIL) return; // manueller Stopp bleibt stehen
  void attemptConnect();
}

export function useObsRuntime(dbReady: boolean): void {
  React.useEffect(() => {
    if (!dbReady) return;
    void attemptConnect();
    const unsubscribeVault = securityService.onAvailable(retryTick);
    retryInterval ??= setInterval(retryTick, RETRY_INTERVAL_MS);
    return () => {
      unsubscribeVault();
      // Cleanup (Befund 11.11.): ohne ihn lief das Intervall nach Unmount/HMR
      // weiter, und der nächste Mount legte ein zweites an — zwei Tick-Quellen
      // mit doppelten Connect-Versuchen.
      if (retryInterval !== null) {
        clearInterval(retryInterval);
        retryInterval = null;
      }
    };
  }, [dbReady]);

  // Monitoring (§14 / §3.8b): bei Verbindung wird der GESPEICHERTE Wunsch
  // angewendet und danach von OBS zurückgelesen; ohne OBS-Routing bleibt es
  // reines Lesen. Trennung → Lesewert verwerfen, damit „aktiv" nicht ohne
  // Verbindung weiterleuchtet.
  React.useEffect(() => {
    let previous = useConnectionStore.getState().obs.state;
    const unsubscribeConnection = useConnectionStore.subscribe((state) => {
      const next = state.obs.state;
      if (next === previous) return;
      previous = next;
      if (next === "connected") {
        void applyObsMonitoringFromSettings();
        return;
      }
      if (next === "disconnected" || next === "error" || next === "not-configured") {
        obsMonitoringService.forget();
      }
    });

    // Einstellungen, die SPEICHERUNG durchlaufen haben, sind der Auftrag. Ein
    // verworfener Draft (resetDraft) ändert `settings` nicht und löst daher
    // auch kein OBS-Schreiben aus.
    const keyOf = (): string => {
      const audio = useSettingsStore.getState().settings?.audio;
      return `${audio?.obsRoutingEnabled === true}|${audio?.monitoringEnabled === true}`;
    };
    let previousKey = keyOf();
    const unsubscribeSettings = useSettingsStore.subscribe(() => {
      const nextKey = keyOf();
      if (nextKey === previousKey) return;
      previousKey = nextKey;
      if (useConnectionStore.getState().obs.state !== "connected") return;
      void applyObsMonitoringFromSettings();
    });

    return () => {
      unsubscribeConnection();
      unsubscribeSettings();
    };
  }, []);
}

/**
 * GELESENER OBS-Monitoring-Zustand der Quelle „Cactus" (§3.8b): "active" /
 * "inactive" nur nach einem successfulen GetInputAudioMonitorType,
 * "unknown" = nie gelesen bzw. OBS getrennt, "failed" = erklärbarer
 * Fehlschlag mit wiederholbarem Auftrag (snapshot.desired).
 */
export function useObsMonitoring(): ObsMonitoringSnapshot {
  return React.useSyncExternalStore(
    subscribeObsMonitoring,
    getObsMonitoringSnapshot,
    getObsMonitoringSnapshot,
  );
}
