/**
 * obsAudioService (§14): stellt die Browser-Audioquelle „Cactus" in OBS
 * sicher — Create ODER URL-Update, sonst nichts. Klar begrenzte Aktion:
 * KEINE Szenenwechsel, KEINE neuen Szenen, KEINE Änderungen an anderen
 * Quellen. Die Quelle landet in der aktuell aktiven Programmszene (Fallback:
 * erste Szene) — das ist der einzige, dokumentierte Seiteneffekt.
 *
 * URL: Pairing-URL der Overlay-Route "audio" (TTS-Signalweg obs-source,
 * tts/routing.ts). Existiert kein Pairing, wird eines erzeugt (Gateway muss
 * laufen — sonst ehrlicher Fehler, kein Scheinerfolg). Pairing-Tokens sind
 * Capability-gebundene Zufalls-IDs für den lokalen Gateway (§10) und dürfen
 * als URL-Parameter in die OBS-Quelle; App-Secrets tun das nie.
 *
 * Browser-Flags: shutdownSourceWhenNotVisible=false — Audio MUSS weiterspielen,
 * auch wenn die Quelle in einer inaktiven Szene liegt. restartWhenActive=false
 * — kein Reload (und damit kein Audio-Abriss) beim Szenenwechsel.
 *
 * Monitoring (§3.8b): Nach dem Source-Setup wird der OBS-Monitoring-Zustand
 * der Quelle GELESEN und als Snapshot verfügbar gemacht (monitoring.ts) — die
 * UI zeigt damit OBS' tatsächlichen Wert, nicht einen Wunsch. Gesetzt wird der
 * Typ, den der Aufrufer ausdrücklich übergibt; ohne ausdrücklichen Auftrag
 * kommt der Wunsch aus den GESPEICHERTEN Einstellungen — über genau die eine
 * Funktion `desiredMonitorType(audio)` aus `src/hooks/use-obs.ts`, die auch der
 * Runtime-Effekt dort benutzt (kein zweites Auslegungs-Exemplar von
 * `audio.monitoringEnabled`; Begründung der Auslegung in monitoring.ts). Ohne
 * OBS-Routing liefert `desiredMonitorType` null → reines Zurücklesen, die App
 * schreibt OBS also weiterhin nicht ungefragt um. Ein Setz-Auftrag, der
 * scheitert, wirft ehrlich; ein rein lesender Fehlschlag wirft nicht, weil
 * das Source-Setup selbst dann gelungen ist und der Lesezustand im Snapshot
 * sichtbar bleibt.
 *
 * Schichtausnahme (bewusst, dokumentiert): Services zeigen normally nicht in
 * die Hooks-Schicht. Hier wird ausnahmsweise DIE EINE Entscheidungsfunktion
 * `desiredMonitorType` aus `use-obs.ts` importiert, statt ihre Regel zweimal zu
 * haben. Saubere Auflösung (sobald `use-obs.ts` frei ist): die Funktion nach
 * `src/services/obs/monitoring.ts` verlegen und von beiden Seiten dort
 * importieren. Der Settings-Leseteil (useSettingsStore) fällt bereits unter die
 * dokumentierte Ausnahme in docs/ARCHITECTURE.md §3 („obs/audio-source …
 * lesen Settings-Zustand").
 */

import { OBS_TTS_SOURCE_NAME } from "@cactus/contracts";
import { gatewayService } from "@/services/gateway";
import { desiredMonitorType } from "@/hooks/use-obs";
import { useOverlayStore } from "@/stores/useOverlayStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { obsClient } from "./client";
import { obsMonitoringService, type ObsMonitorType } from "./monitoring";
import { verifyBrowserSettings } from "./verify-source";

const SOURCE_WIDTH = 640;
const SOURCE_HEIGHT = 360;

function browserSettings(url: string) {
  return {
    url,
    width: SOURCE_WIDTH,
    height: SOURCE_HEIGHT,
    // Audio darf nie an Sichtbarkeit/Neuladen gebunden sein (siehe Header).
    is_local_file: false,
    restart_when_active: false,
    shutdown: false,
    reroute_audio: true,
  };
}

/** Pairing-URL der Route "audio" — vorhandenes Pairing zuerst, sonst neu koppeln. */
async function resolveAudioOverlayUrl(): Promise<string> {
  const pairings = useOverlayStore.getState().pairings;
  const existing = pairings.find(
    (p) => p.route === "audio" && typeof p.url === "string" && p.url !== "",
  );
  if (existing !== undefined && await gatewayService.checkPairing(existing)) return existing.url;

  const created = await useOverlayStore.getState().pair("audio");
  if (created === null) {
    throw new Error(
      useOverlayStore.getState().saveError ??
        "audio overlay pairing failed — is the gateway running? (Overlays page)",
    );
  }
  if (!(await gatewayService.checkPairing(created))) {
    throw new Error("audio overlay pairing was rejected");
  }
  return created.url;
}

export interface EnsureCactusAudioSourceOptions {
  /**
   * OBS-Monitoring, das nach dem Setup gesetzt werden soll.
   * - Wert übergeben: ausdrücklicher Auftrag des Aufrufers (gewinnt immer).
   * - `null`: ausdrücklich NUR zurücklesen, OBS wird nicht geschrieben.
   * - weggelassen: der Wunsch kommt aus den gespeicherten Einstellungen
   *   (`desiredMonitorType(settings.audio)`) — genau wie der Runtime-Pfad in
   *   `use-obs.ts`. Ohne OBS-Routing ist der Wunsch null → reines Lesen.
   *   (Vorher war dieser Zweig unerreichbar: beide UI-Aufrufer rufen
   *   argumentlos auf, der Parameter war toter Code — Befund Klasse E.)
   */
  monitorType?: ObsMonitorType | null;
}

/**
 * Auftragsauflösung: expliziter Wert (auch `null`) schlägt die Einstellung;
 * nur wenn der Aufrufer die Option GAR NICHT nennt, entscheidet der
 * gespeicherte Wunsch. `undefined` und `null` sind hier verschiedene Dinge.
 */
function resolveMonitorType(explicit: ObsMonitorType | null | undefined): ObsMonitorType | null {
  if (explicit !== undefined) return explicit;
  return desiredMonitorType(useSettingsStore.getState().settings?.audio);
}

/**
 * Monitoring-Schritt nach dem Source-Setup (idempotent, in monitoring.ts).
 * Wirft nur, wenn der Aufrufer einen Typ ausdrücklich verlangt hat und OBS
 * am Ende einen ANDEREN meldet (Fehler oder nicht angewendet) — §08: kein
 * stiller Erfolg, der Auftrag bleibt über obsMonitoringService.retry()
 * wiederholbar. Rein lesend wirft der Schritt nie: das Source-Setup selbst
 * ist dann gelungen, der Lesezustand steht im Snapshot.
 */
async function syncCactusMonitoring(name: string, monitorType: ObsMonitorType | null): Promise<void> {
  const result =
    monitorType === null
      ? await obsMonitoringService.refresh(name)
      : await obsMonitoringService.ensure(monitorType, name);
  if (monitorType !== null && result.monitorType !== monitorType) {
    throw new Error(result.detail);
  }
}

export const obsAudioService = {
  /**
   * Erzeugt oder aktualisiert die Quelle „Cactus" und liest ihr OBS-Monitoring
   * zurück. Wirft ehrliche Fehler: OBS nicht verbunden, Gateway aus,
   * Namenskonflikt mit fremder Quellenart, keine Szene in OBS, OBS-Request
   * abgelehnt (code/comment), Monitoring-Auftrag von OBS nicht bestätigt.
   */
  async ensureCactusAudioSource(
    options: EnsureCactusAudioSourceOptions = {},
  ): Promise<void> {
    if (!obsClient.isConnected()) throw new Error("OBS is not connected — connect under Settings → OBS first");
    const url = await resolveAudioOverlayUrl();
    const name = OBS_TTS_SOURCE_NAME;
    const settings = browserSettings(url);
    const monitorType = resolveMonitorType(options.monitorType);

    // 1) Existiert die Quelle bereits?
    const list = await obsClient.request("GetInputList");
    const inputs = Array.isArray(list.inputs)
      ? (list.inputs as Array<Record<string, unknown>>)
      : [];
    const existing = inputs.find((input) => input.inputName === name);

    if (existing !== undefined) {
      if (existing.inputKind !== "browser_source") {
        throw new Error(
          `an OBS input named "${name}" already exists but is a ${String(existing.inputKind)} — rename or remove it in OBS first`,
        );
      }
      // URL/Flags auffrischen (Token könnte nach Re-Pairing rotiert sein).
      await obsClient.request("SetInputSettings", {
        inputName: name,
        inputSettings: settings,
        overlay: true,
      });
      await verifyBrowserSettings(name, settings);
      await syncCactusMonitoring(name, monitorType);
      return;
    }

    // 2) Neu anlegen — in der aktuellen Programmszene (Fallback: erste Szene).
    const sceneList = await obsClient.request("GetSceneList");
    const scenes = Array.isArray(sceneList.scenes)
      ? (sceneList.scenes as Array<Record<string, unknown>>)
      : [];
    const current =
      typeof sceneList.currentProgramSceneName === "string"
        ? sceneList.currentProgramSceneName
        : "";
    const first = scenes[0];
    const sceneName =
      current !== ""
        ? current
        : typeof first?.sceneName === "string"
          ? first.sceneName
          : "";
    if (sceneName === "") {
      throw new Error("OBS has no scenes — create a scene in OBS first");
    }

    await obsClient.request("CreateInput", {
      sceneName,
      inputName: name,
      inputKind: "browser_source",
      inputSettings: settings,
      sceneItemEnabled: true,
    });
    await verifyBrowserSettings(name, settings);
    await syncCactusMonitoring(name, monitorType);
  },
};
