/**
 * Welche Scopes trägt das gespeicherte Twitch-Token? `null` heißt „unbekannt“ (nichts gespeichert);
 * dann wird nichts gesperrt, Twitch antwortet bei Bedarf selbst mit 401/403 (siehe api.ts).
 */

import { settingsRepo } from "@/services/database";

/** Gespeicherte Rechte des Tokens; `null` = unbekannt. */
export async function grantedScopes(): Promise<string[] | null> {
  const stored = (await settingsRepo.getAll())["twitch.scopes"];
  return Array.isArray(stored) ? stored.filter((s): s is string => typeof s === "string") : null;
}

/** Fehlende Scopes aus `required`; leer = alles vorhanden, `null` = unbekannt. */
export async function missingScopes(required: readonly string[]): Promise<string[] | null> {
  const granted = await grantedScopes();
  return granted === null ? null : required.filter((scope) => !granted.includes(scope));
}
