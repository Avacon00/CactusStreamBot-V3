/**
 * Einordnung der Wiedergabefehler: Welche liegen am Player (Song bleibt, Nutzer kann es beheben),
 * welche am Video (Song wird als fehlgeschlagen markiert, die Warteschlange läuft weiter)?
 */

/** Der Player im App-Fenster braucht das lokale Gateway. */
export const APP_PLAYER_GATEWAY_STOPPED = "app-player-gateway-stopped";
export const PLAYER_NOT_READY = "youtube-player-not-ready";

export function youtubeErrorCode(error: string): number | null {
  const match = /^youtube-playback-error \((\d+)\)$/.exec(error);
  return match ? Number(match[1]) : null;
}

/**
 * Fehler am Player selbst: Der nächste Titel würde genauso scheitern, also bleibt der aktuelle
 * ausgewählt. 153 = YouTube erkennt die einbettende Seite nicht.
 */
export function keepsSong(error: string): boolean {
  return youtubeErrorCode(error) === 153 || error === PLAYER_NOT_READY || error === APP_PLAYER_GATEWAY_STOPPED;
}

/** Hinweis zur Wiedergabe: „Erneut versuchen“ startet den Titel, andere Aktionen löschen ihn nicht. */
export function isPlaybackError(error: string): boolean {
  return error.startsWith("playback-") || youtubeErrorCode(error) !== null || keepsSong(error);
}
