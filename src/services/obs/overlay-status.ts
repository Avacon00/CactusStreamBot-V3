import { GATEWAY_PORT_RANGE_END, GATEWAY_PORT_RANGE_START, OVERLAY_ROUTES, type OverlayRoute } from "@cactus/contracts";
import { obsClient } from "./client";

interface SceneUse { name: string; visible: boolean; program: boolean }
interface ObsOverlaySourceStatus {
  name: string;
  urlMatchesPairing: boolean | null;
  muted: boolean | null;
  scenes: SceneUse[];
}

export type ObsOverlayStatus = Partial<Record<OverlayRoute, ObsOverlaySourceStatus[]>>;

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => item !== null && typeof item === "object")
    : [];
}

/** `localhost` und `127.0.0.1` sind dasselbe Gateway. */
function loopbackOrigin(url: URL): string {
  return url.origin.replace("//localhost:", "//127.0.0.1:");
}

function parseSource(value: unknown): { route: OverlayRoute; url: URL } | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    const route = OVERLAY_ROUTES.find(key => url.pathname === "/overlay/" + key);
    return route ? { route, url } : null;
  } catch { return null; }
}

/**
 * Overlay-Quelle des eigenen Gateways (Loopback, Port aus dessen Bereich) oder `null`.
 * Der Pfad allein reicht nicht: Auch fremde Browserquellen können `/overlay/…` heißen.
 */
export function parseOwnSource(value: unknown): { route: OverlayRoute; url: URL } | null {
  const source = parseSource(value);
  if (source === null) return null;
  const { protocol, hostname, port } = source.url;
  const local = hostname === "127.0.0.1" || hostname === "localhost";
  const inRange = Number(port) >= GATEWAY_PORT_RANGE_START && Number(port) <= GATEWAY_PORT_RANGE_END;
  return protocol === "http:" && local && inRange ? source : null;
}

/**
 * Maße der OBS-Browserquelle einer Route (die mit dem eigenen Token zuerst); `null`, wenn OBS keine hat.
 * Fehlen die Werte, gilt der OBS-Standard 800 × 600.
 */
export async function readObsSourceSize(
  route: OverlayRoute,
  pairingUrl: string,
): Promise<{ width: number; height: number } | null> {
  const token = parseSource(pairingUrl)?.url.searchParams.get("token") ?? null;
  const inputList = await obsClient.request("GetInputList", { inputKind: "browser_source" });
  let found: { width: number; height: number } | null = null;
  for (const input of records(inputList.inputs)) {
    if (typeof input.inputName !== "string") continue;
    const response = await obsClient.request("GetInputSettings", { inputName: input.inputName });
    const settings = (response.inputSettings ?? {}) as Record<string, unknown>;
    const source = parseOwnSource(settings.url);
    if (source?.route !== route) continue;
    const size = {
      width: typeof settings.width === "number" && settings.width > 0 ? settings.width : 800,
      height: typeof settings.height === "number" && settings.height > 0 ? settings.height : 600,
    };
    if (source.url.searchParams.get("token") === token) return size;
    found ??= size;
  }
  return found;
}

export async function readObsOverlayStatus(pairingUrls: Partial<Record<OverlayRoute, string>>): Promise<ObsOverlayStatus> {
  const inputList = await obsClient.request("GetInputList", { inputKind: "browser_source" });
  const browserSources = await Promise.all(records(inputList.inputs).map(async (input) => {
    const name = input.inputName;
    if (typeof name !== "string") return null;
    const settings = await obsClient.request("GetInputSettings", { inputName: name });
    const source = parseSource((settings.inputSettings as Record<string, unknown> | undefined)?.url);
    if (!source) return null;
    const paired = parseSource(pairingUrls[source.route]);
    const same = paired ? loopbackOrigin(paired.url) === loopbackOrigin(source.url) &&
      paired.url.searchParams.get("token") === source.url.searchParams.get("token") : null;
    const muteResponse = await obsClient.request("GetInputMute", { inputName: name }).catch(() => null);
    return { name, route: source.route, muted: typeof muteResponse?.inputMuted === "boolean" ? muteResponse.inputMuted : null, same };
  }));

  const result: ObsOverlayStatus = {};
  const byInput = new Map<string, ObsOverlaySourceStatus>();
  for (const input of browserSources) {
    if (!input) continue;
    const status: ObsOverlaySourceStatus = { name: input.name, muted: input.muted, urlMatchesPairing: input.same, scenes: [] };
    (result[input.route] ??= []).push(status);
    byInput.set(input.name, status);
  }
  if (byInput.size === 0) return result;

  const { currentProgramSceneName, scenes } = await obsClient.listScenes();
  const allScenes = new Set(scenes);
  const cache = new Map<string, Promise<Record<string, unknown>[]>>();
  function items(name: string, group: boolean): Promise<Record<string, unknown>[]> {
    const key = (group ? "group:" : "scene:") + name;
    let pending = cache.get(key);
    if (!pending) {
      pending = obsClient.request(group ? "GetGroupSceneItemList" : "GetSceneItemList", { sceneName: name })
        .then(response => records(response.sceneItems));
      cache.set(key, pending);
    }
    return pending;
  }

  async function walk(name: string, group: boolean, enabled: boolean, path: Set<string>, root: string): Promise<void> {
    if (path.has(name)) return;
    const ancestors = new Set(path).add(name);
    for (const item of await items(name, group)) {
      if (typeof item.sourceName !== "string") continue;
      const visible = enabled && item.sceneItemEnabled === true;
      const source = byInput.get(item.sourceName);
      if (source) {
        const prior = source.scenes.find(entry => entry.name === root);
        if (prior) prior.visible ||= visible;
        else source.scenes.push({ name: root, visible, program: root === currentProgramSceneName });
      } else if (item.isGroup === true || allScenes.has(item.sourceName)) {
        await walk(item.sourceName, item.isGroup === true, visible, ancestors, root);
      }
    }
  }

  await Promise.all(scenes.map(scene => walk(scene, false, true, new Set(), scene)));
  return result;
}
