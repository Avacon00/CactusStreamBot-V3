/**
 * Browser-Overlays + Gateway-Vertrag (§15).
 *
 * 20 Overlay-Routen nach aktuellem Routenbestand; einige teilen denselben HTML-Handler.
 * Zusätzlich existiert /remote (keine Overlay-Route, eigene Gateway-Seite).
 * Der Gateway-Portbereich beginnt bei 18455 — es zählt der TATSÄCHLICH gebundene Port.
 */

export const OVERLAY_ROUTES = [
  "song-queue",
  "alerts",
  "community",
  "channel-points",
  "session-recap",
  "shoutout",
  "raid-outgoing",
  "commercial-break",
  "hype-train",
  "stream-info",
  "clip-replay",
  "subathon",
  "goals",
  "poll-prediction",
  "fusion-chat",
  "audio",
  "audio-visualizer",
  "emote-gigantify",
  "kofi",
  "music",
] as const;

export type OverlayRoute = (typeof OVERLAY_ROUTES)[number];

/** /remote ist eine eigene Seite, kein OverlayRoute. */
export const REMOTE_ROUTE = "remote";

export const GATEWAY_PORT_RANGE_START = 18455;
export const GATEWAY_PORT_RANGE_END = 18484;

export interface GatewayInfo {
  /** Identifiziert die App-Instanz mit ihrem eigenen Token-Speicher. */
  instanceId?: string;
  running: boolean;
  /** Tatsächlich gebundener Port — niemals eine Konstante annehmen (§15). */
  port?: number;
  baseUrl?: string;
  startedAt?: string;
}

/**
 * Pairing-Token sind capability-gebundene Zufalls-IDs für Browser-Quellen,
 * KEINE App-Secrets. App-Geheimnisse gehören nicht in Overlay-URLs (§15).
 */
export interface OverlayPairing {
  /** Fehlt bei lokal gespeicherten Pairings aus früheren Versionen. */
  instanceId?: string;
  overlayId: string;
  route: OverlayRoute | typeof REMOTE_ROUTE;
  token: string;
  /** Fertige URL für die OBS-Browser-Quelle. */
  url: string;
}

/**
 * Zustandsumschlag je Route mit Generation — alte Polls/Events dürfen neuere
 * Zustände nicht überschreiben (§06/§18).
 */
export interface OverlayStateEnvelope<T = unknown> {
  route: OverlayRoute | typeof REMOTE_ROUTE;
  updatedAtMs: number;
  generation: number;
  data: T;
}

/** Capability-Matrix je Route (§15: Capability-Prüfungen je Route bewusst erhalten). */
export type OverlayCapability = "read-state" | "control" | "audio";

export const OVERLAY_CAPABILITIES: Record<OverlayRoute | typeof REMOTE_ROUTE, OverlayCapability[]> = {
  "song-queue": ["read-state", "control"],
  alerts: ["read-state", "control"],
  community: ["read-state", "control"],
  "channel-points": ["read-state", "control"],
  "session-recap": ["read-state", "control"],
  shoutout: ["read-state", "control"],
  "raid-outgoing": ["read-state", "control"],
  "commercial-break": ["read-state", "control"],
  "hype-train": ["read-state", "control"],
  // "control" ist hier Absicht, nicht Versehen: der Stream-Info-Publisher
  // (src/services/overlays/pub/stream.ts) speist diese Route — ohne Schreibrecht
  // blieb das Overlay dauerhaft leer (Befund 11.11.).
  "stream-info": ["read-state", "control"],
  "clip-replay": ["read-state", "control"],
  subathon: ["read-state", "control"],
  goals: ["read-state", "control"],
  "poll-prediction": ["read-state", "control"],
  "fusion-chat": ["read-state", "control"],
  audio: ["read-state", "control", "audio"],
  "audio-visualizer": ["read-state", "audio"],
  "emote-gigantify": ["read-state", "control"],
  kofi: ["read-state", "control"],
  // Song-Request-Musik als eigene OBS-Quelle (16.11.2026): Audio-Ausgabe wie
  // `audio`, damit ein Remote-Token keine Titel einspielen kann.
  music: ["read-state", "control", "audio"],
  remote: ["read-state", "control"],
};

/** Live-Zustand der separaten Hype-Train-Browserquelle. */
export interface HypeTrainOverlayState {
  trainId: string | null;
  active: boolean;
  level: number;
  total: number;
  progress: number;
  goal: number;
  /** Absolute Twitch-Ablaufzeit in Millisekunden. */
  expiresAtMs: number | null;
  /** Lokale Vorgabe der App. Ohne Vorgabe entscheidet der URL-Parameter. */
  soundEnabled?: boolean;
  isTest?: true;
}
