/**
 * Twitch-Token-Lebensdauer (16.11.2026): Wann wird ein Access-Token
 * vorsorglich erneuert, und wann warnt die Oberfläche?
 *
 * Hintergrund: Tokens laufen nach wenigen Stunden ab. Bisher wurde nur nach
 * einem 401 erneuert — mitten im Stream. Jetzt prüft die App regelmäßig die
 * Restlaufzeit (oauth2/validate liefert `expires_in`) und erneuert rechtzeitig.
 */

/** Wie oft die Restlaufzeit geprüft wird. */
export const TWITCH_TOKEN_CHECK_INTERVAL_MS = 5 * 60_000;
/** Ab dieser Restlaufzeit wird vorsorglich erneuert (mehr als zwei Prüfintervalle). */
export const TWITCH_TOKEN_REFRESH_MARGIN_MS = 20 * 60_000;
/** Ab dieser Restlaufzeit warnt die Oberfläche (z. B. wenn Erneuern nicht geht). */
export const TWITCH_TOKEN_WARN_MS = 60 * 60_000;

export type TwitchTokenLevel = "ok" | "warn" | "expired";

/**
 * Ablaufzeitpunkt aus `expires_in` (Sekunden). Twitch meldet 0 für Tokens
 * ohne Ablauf — dann `null` (= läuft nicht ab).
 */
export function twitchTokenExpiresAt(expiresInSec: number, nowMs: number): number | null {
  if (!Number.isFinite(expiresInSec) || expiresInSec <= 0) return null;
  return nowMs + Math.floor(expiresInSec) * 1000;
}

/** Ampel für die Anzeige; `null` (kein Ablauf) ist immer ok. */
export function twitchTokenLevel(expiresAtMs: number | null, nowMs: number): TwitchTokenLevel {
  if (expiresAtMs === null) return "ok";
  const remaining = expiresAtMs - nowMs;
  if (remaining <= 0) return "expired";
  if (remaining <= TWITCH_TOKEN_WARN_MS) return "warn";
  return "ok";
}

/** Vorsorglich erneuern? Nur mit Refresh-Token und nur kurz vor Ablauf. */
export function twitchTokenRefreshDue(
  expiresAtMs: number | null,
  nowMs: number,
  hasRefreshToken: boolean,
): boolean {
  if (!hasRefreshToken || expiresAtMs === null) return false;
  return expiresAtMs - nowMs <= TWITCH_TOKEN_REFRESH_MARGIN_MS;
}
