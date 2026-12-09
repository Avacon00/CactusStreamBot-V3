/**
 * Twitch-Fehler für die Oberfläche: bekannte Regeln und Fehlerklassen auf verständliche deutsche Texte
 * abbilden. Unbekanntes bleibt der Rohtext, damit nie etwas verschluckt wird.
 */

import { TwitchApiError } from "./api-error";

type Translate = (key: string, params?: Record<string, string | number>) => string;

const RULES: Array<[RegExp, string]> = [
  [/may not give themselves a shoutout/i, "twitchErrors.selfShoutout"],
  [/not streaming live or does not have one or more viewers/i, "twitchErrors.notLive"],
  [/cannot raid (themselves|yourself)|may not raid themselves/i, "twitchErrors.selfRaid"],
  [/shoutout.*(cooldown|too soon|recently)|cooldown.*shoutout/i, "twitchErrors.shoutoutCooldown"],
  [/missing scope|insufficient scope|requires.*scope|scope.*required/i, "twitchErrors.missingScope"],
  [/not a moderator|must be a moderator|moderator.*required|the user in the moderator_id.*moderator/i, "twitchErrors.notModerator"],
];

export function twitchErrorText(err: unknown, t: Translate): string {
  const raw = err instanceof Error ? err.message : String(err);
  const detail = err instanceof TwitchApiError ? err.helixMessage : raw;
  for (const [pattern, key] of RULES) {
    if (pattern.test(detail) || pattern.test(raw)) return t(key);
  }
  // Gespeicherte Fehlertexte (Stores) tragen den Status nur im Rohtext „Twitch API 429: …“.
  const status = err instanceof TwitchApiError ? err.status : Number(/^Twitch API (\d{3}):/.exec(raw)?.[1] ?? 0);
  if (status === 401) return t("twitchErrors.unauthorized");
  if (status === 429) return t("twitchErrors.rateLimited");
  if (status >= 500) return t("twitchErrors.serverError");
  return raw;
}
