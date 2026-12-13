/**
 * obsOverlayService: legt die Browserquelle eines Overlays in OBS an oder frischt sie auf — ein Klick statt
 * „Quelle hinzufügen → Browser → URL einfügen → Größe → Audio“.
 *
 * Klar begrenzt, wie die Cactus-Audioquelle (audio-source.ts): nur Create ODER URL-Update, keine
 * Szenenwechsel, keine Änderung an fremden Quellen.
 * - Gibt es schon eine Browserquelle mit der Adresse dieses Overlays (eigenes Gateway und
 *   `/overlay/<route>`, egal mit welchem Token), wird NUR deren URL aufgefrischt (bei Audio-Overlays zusätzlich
 *   „Audio über OBS steuern“). Größe, Name und alles Übrige bleiben, wie Sie es in OBS eingestellt haben.
 * - Gibt es mehrere davon, wird die mit dem Namen „Cactus <Name>“ genommen; fehlt sie, wird nichts geschrieben,
 *   sondern nach dem Umbenennen gefragt.
 * - Sonst entsteht eine neue Quelle „Cactus <Name>“ in der aktuellen Programmszene (Fallback: erste Szene) mit
 *   den empfohlenen Maßen.
 * - Liegt die aufgefrischte Quelle (auch verschachtelt, etwa in einer Bausteinszene) nicht in der Programmszene, meldet
 *   `ensure` diese Szene als `missingInScene`. Eingefügt wird NICHT von selbst, sondern erst, wenn die Oberfläche
 *   `addToScene` aufruft (ausdrücklicher Klick): als Verweis, wie „Referenz einfügen“ in OBS.
 * Die URL ist die vom Aufrufer gewählte (Overlays-Seite: genau die angezeigte, mit dem aktuellen Aussehen);
 * ohne Angabe die gekoppelte Overlay-URL mit den zuletzt verwendeten Darstellungs-Optionen. Der Token ist
 * Pairing-Material für den lokalen Gateway, kein App-Secret.
 *
 * Audio: Alerts, Musik, Audio-Player und Clip-Replay bekommen „Audio über OBS steuern“ und werden nicht
 * heruntergefahren, wenn sie nicht sichtbar sind. Auf welche Audiospur die Quelle gehört, bleibt Ihre Sache in
 * OBS (Erweiterte Audioeigenschaften).
 */

import type { OverlayRoute } from "@cactus/contracts";
import { gatewayService } from "@/services/gateway";
import { useOverlayStore } from "@/stores/useOverlayStore";
import { OVERLAY_ROUTE_DIMENSIONS } from "@/services/overlays/dimensions";
import { obsClient } from "./client";
import { parseOwnSource, readObsOverlayStatus } from "./overlay-status";
import { verifyBrowserSettings } from "./verify-source";

/** Overlays, die Ton liefern: OBS muss ihn als eigene Quelle führen. */
const OBS_AUDIO_OVERLAYS: ReadonlySet<OverlayRoute> = new Set<OverlayRoute>([
  "alerts",
  "music",
  "audio",
  "clip-replay",
  "hype-train",
]);

export interface EnsuredObsSource {
  name: string;
  /** `true`: neu angelegt; `false`: bestehende Quelle aufgefrischt. */
  created: boolean;
  /** Szene, in der eine neue Quelle liegt — nur dort; in anderen Szenen fehlt sie. */
  scene?: string;
  /**
   * Nur bei einer aufgefrischten Quelle: die Programmszene, in der sie (auch verschachtelt, etwa über eine
   * Bausteinszene) NICHT vorkommt. Die Oberfläche bietet dann „In diese Szene einfügen“ an; ohne Klick bleibt OBS unberührt.
   */
  missingInScene?: string;
}

/** Mehrere eigene Quellen und keine eindeutige: Die Oberfläche übersetzt anhand dieser Felder. */
export type AmbiguousSourceError = Error & { sources: string; preferred: string };

function size(route: OverlayRoute): { width: number; height: number } {
  const match = /^(\d+)\s*×\s*(\d+)/.exec(OVERLAY_ROUTE_DIMENSIONS[route]);
  return match ? { width: Number(match[1]), height: Number(match[2]) } : { width: 800, height: 450 };
}

/** Gekoppelte, gültige URL der Route; fehlt die Kopplung oder gilt sie nicht mehr, wird neu gekoppelt. */
async function resolveUrl(route: OverlayRoute): Promise<string> {
  const existing = useOverlayStore.getState().pairings.find((p) => p.route === route && p.url !== "");
  if (existing !== undefined && (await gatewayService.checkPairing(existing))) return existing.url;
  const created = await useOverlayStore.getState().pair(route);
  if (created === null) {
    throw new Error(
      useOverlayStore.getState().saveError ?? `pairing "${route}" failed — is the gateway running? (Overlays page)`,
    );
  }
  return created.url;
}

/** Die eigene Browserquelle dieses Overlays (an der URL erkannt) oder `null`. */
async function findExisting(route: OverlayRoute, preferred: string): Promise<string | null> {
  const list = await obsClient.request("GetInputList", { inputKind: "browser_source" });
  const inputs = Array.isArray(list.inputs) ? (list.inputs as Array<Record<string, unknown>>) : [];
  const matches: string[] = [];
  for (const input of inputs) {
    const name = input.inputName;
    if (typeof name !== "string") continue;
    const result = await obsClient.request("GetInputSettings", { inputName: name });
    const url = (result.inputSettings as Record<string, unknown> | undefined)?.url;
    if (parseOwnSource(url)?.route === route) matches.push(name);
  }
  if (matches.length <= 1) return matches[0] ?? null;
  if (matches.includes(preferred)) return preferred;
  const sources = matches.join(", ");
  throw Object.assign(
    new Error(`several OBS sources show this overlay (${sources}) — rename the one to update to "${preferred}"`),
    { sources, preferred },
  );
}

async function programScene(): Promise<string> {
  const list = await obsClient.request("GetSceneList");
  const scenes = Array.isArray(list.scenes) ? (list.scenes as Array<Record<string, unknown>>) : [];
  const current = typeof list.currentProgramSceneName === "string" ? list.currentProgramSceneName : "";
  const first = scenes[0]?.sceneName;
  const name = current !== "" ? current : typeof first === "string" ? first : "";
  if (name === "") throw new Error("OBS has no scenes — create a scene in OBS first");
  return name;
}

/**
 * Programmszene, in der die Quelle nicht vorkommt, sonst `null`. Ein Fehler beim Nachsehen ist kein Exportfehler:
 * Die Quelle ist aufgefrischt, es gibt dann nur keinen Einfügen-Hinweis.
 */
async function sceneWithoutSource(route: OverlayRoute, name: string): Promise<string | null> {
  try {
    const scene = await programScene();
    const status = await readObsOverlayStatus({});
    const entry = (status[route] ?? []).find((source) => source.name === name);
    return entry?.scenes.some((where) => where.name === scene) ? null : scene;
  } catch {
    return null;
  }
}

export const obsOverlayService = {
  /**
   * Legt die Quelle an oder frischt sie auf. Wirft ehrliche Fehler: OBS nicht verbunden, Gateway aus,
   * Namenskonflikt mit fremder Quellenart, keine Szene, Request von OBS abgelehnt.
   */
  async ensure(route: OverlayRoute, displayName: string, targetUrl?: string): Promise<EnsuredObsSource> {
    if (!obsClient.isConnected()) throw new Error("OBS is not connected — connect under Settings → OBS first");
    const url = targetUrl ?? (await resolveUrl(route));
    const audio = OBS_AUDIO_OVERLAYS.has(route);
    const audioFlags = audio ? { reroute_audio: true, shutdown: false, restart_when_active: false } : {};

    const name = `Cactus ${displayName}`;
    const existing = await findExisting(route, name);
    if (existing !== null) {
      const patch = { url, ...audioFlags };
      await obsClient.request("SetInputSettings", { inputName: existing, inputSettings: patch, overlay: true });
      await verifyBrowserSettings(existing, patch);
      const missingInScene = await sceneWithoutSource(route, existing);
      return missingInScene === null ? { name: existing, created: false } : { name: existing, created: false, missingInScene };
    }

    const all = await obsClient.request("GetInputList");
    const clash = (Array.isArray(all.inputs) ? (all.inputs as Array<Record<string, unknown>>) : []).find(
      (input) => input.inputName === name,
    );
    if (clash !== undefined) {
      throw new Error(
        `an OBS input named "${name}" already exists (${String(clash.inputKind)}) — rename or remove it in OBS first`,
      );
    }
    const settings = { url, ...size(route), is_local_file: false, ...audioFlags };
    const scene = await programScene();
    await obsClient.request("CreateInput", {
      sceneName: scene,
      inputName: name,
      inputKind: "browser_source",
      inputSettings: settings,
      sceneItemEnabled: true,
    });
    await verifyBrowserSettings(name, settings);
    return { name, created: true, scene };
  },

  /**
   * Fügt eine vorhandene Quelle als Verweis in eine Szene ein (wie „Referenz einfügen“ in OBS). Nur auf ausdrücklichen
   * Klick: Die Quelle selbst, ihre Einstellungen und andere Szenen bleiben unverändert.
   */
  async addToScene(sourceName: string, sceneName: string): Promise<void> {
    if (!obsClient.isConnected()) throw new Error("OBS is not connected — connect under Settings → OBS first");
    await obsClient.request("CreateSceneItem", { sceneName, sourceName, sceneItemEnabled: true });
  },
};
