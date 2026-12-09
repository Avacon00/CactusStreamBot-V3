/**
 * Lief OBS schon vor der App, fanden die Browserquellen beim Laden kein Gateway. OBS versucht es nicht erneut, die
 * Quelle bleibt leer (Live-Probe 08.12.2026). Nach dem Verbinden lädt die App deshalb die eigenen Quellen neu, die
 * sich beim Gateway noch nie gemeldet haben. Funktionierende Quellen bleiben unangetastet.
 */

import { obsClient } from "./client";
import { parseOwnSource } from "./overlay-status";

/** Länger als die größte Wiederholpause einer geladenen Overlay-Seite (cactus-overlay.js: 15 s). */
const SETTLE_MS = 16_000;

/** `false` nur, wenn das Gateway das Pairing kennt und sich die Quelle noch nie gemeldet hat. */
async function isLoaded(source: URL, route: string): Promise<boolean> {
  try {
    const response = await fetch(`${source.origin}/api/obs/${route}`, {
      headers: { "X-Cactus-Token": source.searchParams.get("token") ?? "" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return true; // veraltetes Pairing oder fremder Port: Neuladen hülfe nicht
    return ((await response.json()) as { loaded?: unknown }).loaded !== false;
  } catch {
    return true;
  }
}

/** Liefert die Namen der neu geladenen Quellen. */
export async function reloadSourcesThatNeverLoaded(settleMs = SETTLE_MS): Promise<string[]> {
  await new Promise((resolve) => setTimeout(resolve, settleMs));
  if (!obsClient.isConnected()) return [];
  const list = await obsClient.request("GetInputList", { inputKind: "browser_source" });
  const inputs = Array.isArray(list.inputs) ? (list.inputs as Array<Record<string, unknown>>) : [];
  const reloaded: string[] = [];
  for (const input of inputs) {
    const name = input.inputName;
    if (typeof name !== "string") continue;
    const response = await obsClient.request("GetInputSettings", { inputName: name });
    const source = parseOwnSource((response.inputSettings as Record<string, unknown> | undefined)?.url);
    if (source === null || (await isLoaded(source.url, source.route))) continue;
    await obsClient.request("PressInputPropertiesButton", { inputName: name, propertyName: "refreshnocache" });
    reloaded.push(name);
  }
  return reloaded;
}
