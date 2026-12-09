/**
 * useAppRuntime (§4.9 Hooks-Schicht): Komposition der gesamten Laufzeit an
 * EINER Stelle (App.tsx ruft nur diesen Hook). Reihenfolge/Gatter:
 *
 * 1. DB-Bootstrap — Fehler werden zurückgegeben und in App SICHTBAR
 *    gerendert (§08: keine stille tote Laufzeit).
 * 2. Settings-Bootstrap (hinter DB-Gatter): AppSettings, TTS-Settings,
 *    Commands/Sounds/Songrequests-Bestände.
 * 3. Plattform-Laufzeiten (hinter DB-Gatter): Twitch (Orchestrator inkl.
 *    Chat-Pipeline + Event-Routing), YouTube (Chat-Polling + Retry),
 *    OBS (Auto-Connect + Retry).
 * 4. Scheduler/Anbindungen: Befehls-Timer (15s) + Song-Queue→Overlay-Sync +
 *    Overlay-Publisher-Registry (§15) + OBS-Statistik-Polling (§3.8a) — alle
 *    idempotent über Modul-Guards. Der Effect gibt JEGLICHEN Start auch wieder
 *    frei (`stopOverlayPublishers`, `obsStatsPolling.stop`, `stopTimers`):
 *    beim echten Stop der Runtime (Unmount, `ready`-Rückfall, HMR) dürften
 *    keine Intervalle doppelt weiterlaufen — der nächste Mount würde ein
 *    zweites Set anlegen, weil die Guards beim Stop zurückgesetzt werden.
 * 5. Guards: beforeunload bei dirty Draft + localStorage-Autosave.
 * 6. Fenster-Lebenszyklus (§176): Close-Listener + Steuerstate des
 *    Beenden-Dialogs — wird an App durchgereicht, dort auf Fenster-Ebene
 *    gerendert (außerhalb der Routes, damit auch im Setup-Wizard gefragt wird).
 *
 * Die Feature-Laufzeiten (use-commands/use-tts/use-sounds/use-community/
 * use-overlays) sind KEINE eigenen Hooks — sie exportieren Funktionen, die
 * der Twitch-Orchestrator in garantierter Reihenfolge aufruft (einzelne
 * unabhängige Chat-Abonnenten könnten die Reihenfolge Moderation→Befehl→
 * TTS→Loyalty nicht garantieren).
 */

import * as React from "react";
import { useLiveStreamStore } from "@/stores/useLiveStreamStore";
import { useOverlayStore } from "@/stores/useOverlayStore";
import { useCloseLifecycle, type CloseRequestState } from "./use-close-lifecycle";
import { startActionTimers } from "./use-actions";
import { startCommandTimers } from "./use-commands";
import { useDatabaseBootstrap } from "./use-database";
import { useObsRuntime } from "./use-obs";
import { obsStatsService as obsStatsPolling } from "@/services/obs/stats";
import { startOverlayPublishers, stopOverlayPublishers } from "@/services/overlays/registry";
import { startSongQueueOverlaySync } from "./use-overlays";
import { useSettingsAutosave } from "./use-autosave";
import { useSettingsBootstrap } from "./use-settings";
import { useTwitchRuntime } from "./use-twitch";
import { useUnsavedChangesGuard } from "./use-unsaved-changes";
import { useYoutubeRuntime } from "./use-youtube";
import { startTwitchTokenWatch } from "./use-twitch-token";

export interface AppRuntimeState {
  dbReady: boolean;
  /** DB-Bootstrap-Fehler (sichtbar rendern) — null = bereit/ok. */
  dbError: string | null;
  /**
   * Steuerstate des Beenden-Dialogs (§176): `open` wird wahr, wenn die Politik
   * „fragen" lautet ODER ein dirty Entwurf die automatische Aktion überstimmt.
   * App rendert den Dialog AUSSERHALB der Routes — sonst fehlt er im Wizard.
   */
  closeRequest: CloseRequestState;
}

export function useAppRuntime(): AppRuntimeState {
  const { ready, error } = useDatabaseBootstrap();

  useSettingsBootstrap(ready);
  useTwitchRuntime(ready);
  useYoutubeRuntime(ready);
  useObsRuntime(ready);
  useSettingsAutosave(ready);
  useUnsavedChangesGuard(); // unabhängig von DB (reiner Store-Zugriff)
  // Fenster-Schließen liest die Politik beim EVENT über settingsRepo, braucht
  // also kein DB-Bootstrap-Gatter (dasselbe Muster wie der Unsaved-Guard).
  const closeRequest = useCloseLifecycle();

  React.useEffect(() => {
    if (!ready) return;
    void useOverlayStore.getState().refresh();
    const stopTimers = startCommandTimers();
    const stopActionTimers = startActionTimers();
    startSongQueueOverlaySync();
    // Alle Overlay-Datenanbindungen (Registry, idempotent) — §15: Renderer
    // dürfen nicht dauerhaft leer bleiben, nur weil kein Publisher existiert.
    startOverlayPublishers();
    // OBS-Statistik-Polling (§3.8a) & zentrale Stream-Telemetrie: nur solange die Runtime steht.
    obsStatsPolling.start();
    useLiveStreamStore.getState().startPolling();
    // Twitch-Token: Restlaufzeit prüfen und vor Ablauf erneuern (16.11.2026).
    const stopTokenWatch = startTwitchTokenWatch();
    return () => {
      stopTokenWatch();
      // Teardown ist Pflicht, nicht Kür: startOverlayPublishers/obsStatsPolling
      // sind Modul-guard-idempotent, ein Unmount OHNE stop ließ beim nächsten
      // Mount (StrictMode, HMR, DB-Re-Bootstrap, Router-Neuaufbau) die alten
      // Abos UND die neuen laufen — Intervalle und Store-Abonnements doppelt.
      stopOverlayPublishers();
      obsStatsPolling.stop();
      useLiveStreamStore.getState().stopPolling();
      stopTimers();
      stopActionTimers();
    };
  }, [ready]);

  return { dbReady: ready, dbError: error, closeRequest };
}
