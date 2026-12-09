/**
 * Verbindungszustände (§07, §11).
 *
 * Kernregel: "Nicht konfiguriert", "Prüfung läuft", "verbunden" und "eingeschränkt"
 * dürfen nicht in einem gemeinsamen grünen Online-Punkt zusammenfallen.
 * Ein erfolgreich gespeicherter Token ist KEIN Verbindungsnachweis (§11).
 */

export type ConnectionState =
  | "not-configured"
  | "checking"
  | "connected"
  | "degraded"
  | "reconnecting"
  | "error"
  | "disconnected";

/** Einzelner Verbindungskanal mit Zustand + nutzerverständlichem Detail. */
export interface ProviderConnection {
  state: ConnectionState;
  /** Kurztext für UI/Tooltip, z. B. Fehlerursache oder "Token wird geprüft". */
  detail?: string;
  /** ISO-Zeitstempel der letzten Zustandsprüfung. */
  checkedAt?: string;
}

/**
 * Twitch führt DREI getrennte Zustände (§11): Chat-Transport, EventSub und API
 * sind unabhängig autorisiert und verbunden.
 */
export interface TwitchConnectionStates {
  chat: ProviderConnection;
  events: ProviderConnection;
  api: ProviderConnection;
}

export interface YoutubeConnectionStates {
  chat: ProviderConnection;
}

/** Konfigurationszustand vor jeder Verbindung: existieren gespeicherte Credentials? */
export type ConfiguredState = "configured" | "not-configured";

export function isTerminalConnectionError(state: ConnectionState): boolean {
  return state === "error";
}
