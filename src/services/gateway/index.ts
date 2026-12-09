/**
 * Overlay-Gateway-Service (§4.9, §15): IPC gegen die Rust-Commands plus der
 * Publish-Pfad der App.
 *
 * - `getInfo/start/stop/pair/unpair` sind 1:1 die IPC-Commands aus §4.6 — die
 *   DTOs (GatewayInfo/OverlayPairing/OverlayUnpairResult) kommen camelCase aus
 *   Rust. `unpair` entwertet den Token SERVERSEITIG (§05/3); ein Overlay ohne
 *   aktiven Token wirft `not-found` mit der Marke "not-paired" — die UI muss
 *   das unterscheiden (veralteter Lokaleintrag vs. echtes Problem, §06).
 * - `publish(route, data)` ist DER Veröffentlichungspfad für Overlay-Zustände
 *   (Song-Queue, Alerts, Fusion-Chat, Audio …): `POST /api/control/{route}`.
 *   Den Envelope {route, updatedAtMs, generation+1, data} wickelt der Server —
 *   Generation wird NIE clientseitig diktiert (§06/§18).
 * - `sendTestAlert` nutzt denselben Weg wie remote.html (Route "alerts",
 *   {type:"test-alert", kind, atMs}) — kein simulierter Erfolg: ohne
 *   laufendes Gateway oder ohne Pairing wird geworfen (§01).
 * - Token-Quelle: dieselben localStorage-Pairings wie `useOverlayStore`
 *   (Schlüssel `cactus.overlay.pairings.v3`). Erst exaktes Routen-Pairing,
 *   dann Remote-Pairing (Remote-Token gilt routenübergreifend, begrenzt
 *   durch die Capability-Matrix der Zielroute).
 * - CORS: Der Gateway erlaubt exakt die App-Ursprünge (tauri.localhost /
 *   Dev-Server) — deshalb ist `application/json` ohne Wildcards möglich.
 */

import type {
  GatewayInfo,
  OverlayPairing,
  OverlayRoute,
  OverlayUnpairResult,
} from "@cactus/contracts";
import { GATEWAY_NOT_PAIRED_MARKER, OVERLAY_CAPABILITIES, REMOTE_ROUTE } from "@cactus/contracts";
import { errorHasMarker, ipc } from "@/services/ipc";
import { overlayPath, withSourceHost } from "./overlay-url";

// URL-Bau ist Teil der Gateway-Schnittstelle (§15) — Aufrufer importieren ihn
// von hier, damit es genau eine Bezugsquelle für Overlay-URLs gibt.
export {
  buildOverlayQuery,
  buildOverlayUrl,
  readOverlayOptions,
  type OverlayUrlOptions,
  
} from "./overlay-url";

/** Fehlertext, wenn die Musikquelle (noch) nicht gekoppelt ist. */
const MUSIC_NOT_PAIRED = "music source is not paired — pair the Music overlay on the Overlays page";

/** Antwort von `GET /api/music/status` (Rust: overlay_gateway/music.rs). */
export interface MusicSourceStatus {
  connected: boolean;
  requestId: string | null;
  state: "idle" | "ready" | "buffering" | "playing" | "paused" | "ended" | "error" | "blocked";
  reason: string | null;
  durationSec: number | null;
  /** Abspielposition in Sekunden laut OBS-Quelle (0 = Songanfang). */
  positionSec: number | null;
  volume: number | null;
}

export type MusicCommand =
  | { cmd: "load"; requestId: string; videoId: string; title: string; playing: boolean; volume: number }
  | { cmd: "play" | "pause"; requestId: string }
  | { cmd: "volume"; volume: number }
  | { cmd: "stop" };

/** Pairing-Speicher — IDENTISCH zu `useOverlayStore` (ein Source of Truth). */
const PAIRINGS_KEY = "cactus.overlay.pairings.v3";

/** Overlay-Routen plus die separate Remote-Seite (wie im Store). */
export type PairableRoute = OverlayRoute | typeof REMOTE_ROUTE;

interface StoredPairingLite {
  overlayId: string;
  route: string;
  token: string;
  url: string;
}

function readPairings(): StoredPairingLite[] {
  try {
    const raw = localStorage.getItem(PAIRINGS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredPairingLite[]) : [];
  } catch {
    return [];
  }
}

function hasToken(p: StoredPairingLite | undefined): p is StoredPairingLite {
  return Boolean(p && typeof p.token === "string" && p.token.length > 0);
}

/**
 * Deckt der Remote-Token die SCHREIB-Capabilities der Zielroute?
 *
 * Der Gateway-Server verlangt seit 11.11.2026 ALLE Schreib-Capabilities der
 * Zielmatrix (`routes::write_capabilities`). Das Remote-Pairing hat nur
 * `read-state` + `control` — für `audio` (control + audio) und
 * `audio-visualizer` (audio) reicht es nicht. Dort darf der Remote-Fallback gar
 * nicht versucht werden: sonst scheitert der Publish mit 403 statt ehrlich
 * „Route erst auf der Overlays-Seite paaren" zu melden (Befund 11.11.).
 */
function remoteCoversRoute(route: PairableRoute): boolean {
  const required = OVERLAY_CAPABILITIES[route] ?? [];
  const remote = OVERLAY_CAPABILITIES[REMOTE_ROUTE] ?? [];
  return required.every((capability) => remote.includes(capability));
}

/** Token für eine Route: exaktes Pairing zuerst, dann Remote-Fallback. */
export function findTokenForRoute(route: PairableRoute): string | null {
  const pairings = readPairings();
  const exact = pairings.find((p) => p && p.route === route && hasToken(p));
  if (hasToken(exact)) return exact.token;
  if (!remoteCoversRoute(route)) return null; // Remote darf hier nicht scheitern, sondern gar nicht erst antreten
  const remote = pairings.find((p) => p && p.route === REMOTE_ROUTE && hasToken(p));
  return hasToken(remote) ? remote.token : null;
}

/**
 * Gateway-Info-Cache: Publish-Aufrufe (z. B. Chat-Nachrichten in Serie)
 * dürfen nicht jedes Mal einen IPC-Roundtrip kosten. Der Cache wird bei
 * Start/Stop/getInfo gepflegt und bei Netzwerkfehlern verworfen.
 */
let cachedInfo: GatewayInfo | null = null;

async function resolveInfo(): Promise<GatewayInfo> {
  if (cachedInfo && cachedInfo.running && cachedInfo.baseUrl) return cachedInfo;
  cachedInfo = await ipc<GatewayInfo>("gateway_info");
  return cachedInfo;
}

/** Ehrliches Fehler-Detail aus der Gateway-Antwort (JSON .error oder Rohtext). */
async function readErrorDetail(res: Response): Promise<string> {
  try {
    const text = await res.text();
    try {
      const parsed = JSON.parse(text) as { error?: unknown };
      if (parsed && typeof parsed.error === "string" && parsed.error) return parsed.error;
    } catch {
      // kein JSON — Rohtext (gekürzt) verwenden
    }
    return text.slice(0, 200) || res.statusText;
  } catch {
    return res.statusText;
  }
}

async function postControl(
  route: OverlayRoute,
  data: unknown,
  token: string,
  allowCacheRetry: boolean,
): Promise<void> {
  const info = await resolveInfo();
  if (!info.running || !info.baseUrl) {
    throw new Error("gateway is not running — start it first");
  }
  let res: Response;
  try {
    res = await fetch(`${info.baseUrl}/api/control/${route}?token=${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(5_000),
    });
  } catch (err) {
    // Netzwerkfehler: Cache könnte veraltet sein (Gateway-Neustart, anderer
    // Port) → EIN Mal mit frischer Info versuchen, dann ehrlich scheitern.
    if (allowCacheRetry) {
      cachedInfo = null;
      return postControl(route, data, token, false);
    }
    throw new Error(`gateway unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) {
    if (res.status === 401) {
      // Pairings überleben seit 16.11.2026 einen Neustart; 401 heißt: Token
      // entfernt/rotiert oder Pairing aus einer älteren Version.
      throw new Error(
        `token for "${route}" was rejected — re-pair it on the Overlays page`,
      );
    }
    throw new Error(`publish to "${route}" failed: HTTP ${res.status}: ${await readErrorDetail(res)}`);
  }
}

/**
 * „Kein aktiver Token für dieses Overlay" (Rust-Marke `not-paired`)?
 *
 * Der Fall ist kein Fehler der Bedienung, sondern ein veralteter Lokaleintrag:
 * Der Gateway kennt den Token nicht (mehr) — entfernt, rotiert oder aus einer
 * Version vor dem 16.11.2026, als Pairings nur im Speicher lagen (heute:
 * overlay_gateway/pairing_store.rs). Die UI darf den Eintrag dann entfernen —
 * aber nur, NACHDEM der Server das bestätigt hat, und sichtbar gemeldet wird es
 * ebenfalls (§06, kein stiller Erfolg).
 */
export function isNotPairedError(err: unknown): boolean {
  return errorHasMarker(err, GATEWAY_NOT_PAIRED_MARKER);
}

/**
 * Veraltet = andere App-Instanz oder anderer Ursprung/Pfad/Token.
 *
 * Die DARSTELLUNGS-OPTIONEN (`theme`, `scale`, …) sind ausdrücklich NICHT Teil
 * der Prüfung: sie ändern nichts an der Gültigkeit des Tokens. Vor dem
 * Parameter-System stand hier ein exakter Stringvergleich mit der nackten
 * Token-URL — jede gültige URL mit Theme wäre damit fälschlich als abgelaufen
 * markiert worden und die UI hätte Kopieren/Öffnen gesperrt.
 */
export function isStalePairing(pairing: OverlayPairing, info: GatewayInfo | null): boolean {
  if (!info) return false;
  if (info.instanceId && info.instanceId !== pairing.instanceId) return true;
  if (!info.baseUrl) return false;
  let actual: URL;
  try {
    actual = new URL(withSourceHost(pairing.route, pairing.url));
  } catch {
    return true; // unlesbare URL ist kein brauchbares Pairing
  }
  const expected = new URL(
    withSourceHost(pairing.route, `${info.baseUrl.replace(/\/+$/, "")}${overlayPath(pairing.route)}`),
  );
  if (actual.origin !== expected.origin || actual.pathname !== expected.pathname) return true;
  return actual.searchParams.get("token") !== pairing.token;
}

export const gatewayService = {
  getInfo(): Promise<GatewayInfo> {
    return ipc<GatewayInfo>("gateway_info").then((info) => {
      cachedInfo = info;
      return info;
    });
  },

  start(): Promise<GatewayInfo> {
    return ipc<GatewayInfo>("gateway_start").then((info) => {
      cachedInfo = info;
      return info;
    });
  },

  stop(): Promise<GatewayInfo> {
    return ipc<GatewayInfo>("gateway_stop").then((info) => {
      cachedInfo = info;
      return info;
    });
  },

  pair(route: PairableRoute): Promise<OverlayPairing> {
    return ipc<OverlayPairing>("gateway_pair", { route });
  },

  async checkPairing(pairing: OverlayPairing): Promise<boolean> {
    const info = await gatewayService.getInfo();
    if (!info.running || !info.baseUrl) throw new Error("gateway is not running");
    if (isStalePairing(pairing, info)) return false;
    const response = await fetch(`${info.baseUrl}${overlayPath(pairing.route)}`, {
      headers: { "X-Cactus-Token": pairing.token },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status === 401 || response.status === 403) return false;
    if (!response.ok) throw new Error(`gateway pairing check failed (HTTP ${response.status})`);
    return true;
  },

  async audioStatus(): Promise<{ jobId?: string; state: string; reason?: string }> {
    const token = findTokenForRoute("audio");
    const info = await resolveInfo();
    if (!token || !info.running || !info.baseUrl) throw new Error("audio pairing is unavailable");
    const response = await fetch(`${info.baseUrl}/api/audio/status`, {
      headers: { "X-Cactus-Token": token },
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`OBS audio status failed (HTTP ${response.status})`);
    return response.json();
  },

  /**
   * IST-Zustand der OBS-Musikquelle (Route `music`, 16.11.2026): ob eine
   * Browserquelle verbunden ist und was ihr Player zum aktuellen Titel meldet.
   */
  async musicStatus(): Promise<MusicSourceStatus> {
    const token = findTokenForRoute("music");
    if (!token) throw new Error(MUSIC_NOT_PAIRED);
    const info = await resolveInfo();
    if (!info.running || !info.baseUrl) throw new Error("gateway is not running — start it first");
    let response: Response;
    try {
      response = await fetch(`${info.baseUrl}/api/music/status`, {
        headers: { "X-Cactus-Token": token },
        cache: "no-store",
        signal: AbortSignal.timeout(5_000),
      });
    } catch (err) {
      cachedInfo = null; // Gateway-Neustart/anderer Port: nächster Poll fragt frisch
      throw new Error(`gateway unreachable: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (response.status === 401) throw new Error(MUSIC_NOT_PAIRED);
    if (!response.ok) throw new Error(`OBS music status failed (HTTP ${response.status})`);
    return (await response.json()) as MusicSourceStatus;
  },

  /** SOLL-Befehl an die OBS-Musikquelle (load/play/pause/volume/stop). */
  async musicCommand(command: MusicCommand): Promise<void> {
    const token = findTokenForRoute("music");
    if (!token) throw new Error(MUSIC_NOT_PAIRED);
    await postControl("music", command, token, true);
  },

  /**
   * Entwertet den/die Token eines Overlays SERVERSEITIG (§05/3).
   *
   * Rust meldet `not-found` (Marke "not-paired"), wenn kein aktiver Token zu
   * dem Overlay existiert — das ist kein Erfolg. Aufrufer prüfen das über
   * `isNotPairedError` (der Fehler kommt als Objekt an, `saveDraft`-Strings
   * wären dafür bereits entkernt).
   */
  unpair(overlayId: string): Promise<OverlayUnpairResult> {
    return ipc<OverlayUnpairResult>("gateway_unpair", { overlayId });
  },

  /**
   * Publiziert `data` auf `route` — Basis für alle Feature-Services, die
   * Overlay-Zustände speisen (songrequests → song-queue, tts → audio, …).
   */
  async publish(route: OverlayRoute, data: unknown): Promise<void> {
    const token = findTokenForRoute(route);
    if (!token) {
      throw new Error(
        `no pairing for overlay route "${route}" — pair it on the Overlays page first`,
      );
    }
    await postControl(route, data, token, true);
  },

  /** Test-Alert (follow/sub/bits) — identischer Weg wie die Remote-Seite. */
  async sendTestAlert(kind: "follow" | "sub" | "bits"): Promise<void> {
    await gatewayService.publish("alerts", { type: "test-alert", kind, atMs: Date.now() });
  },
};
