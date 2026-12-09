/**
 * Regeln der fest eingebauten Aktionsbefehle: laden, speichern, im Speicher halten.
 *
 * Der Chat-Ablauf fragt bei JEDER Nachricht, die ein eingebauter Befehl sein könnte, nach den Regeln.
 * Deshalb liegen sie nach dem ersten Lesen im Speicher; `saveBuiltinPolicies` aktualisiert diesen Stand
 * in derselben Sitzung, die Einstellungsseite wirkt also sofort. Schlägt das Lesen fehl, sind alle
 * eingebauten Befehle bis zum nächsten erfolgreichen Lesen gesperrt (der Chat selbst läuft weiter), und
 * der Fehlschlag wird NICHT zwischengespeichert, sodass der nächste Versuch erneut liest.
 */

import {
  BUILTIN_COMMAND_KEYS,
  resolveBuiltinPolicies,
  type BuiltinCommandKey,
  type BuiltinCommandPolicy,
} from "@cactus/contracts";
import { settingsRepo } from "@/services/database/repositories/settings";
import { reportStorageFailure } from "@/services/database/storage-health";

export type BuiltinPolicyMap = Record<BuiltinCommandKey, BuiltinCommandPolicy>;

const SETTING_KEY = "commands.builtinPolicies";
let cached: BuiltinPolicyMap | null = null;
/** Der Lesefehler wird nur einmal gemeldet, nicht bei jeder Chat-Nachricht. */
let failureReported = false;

/** Alle eingebauten Befehle aus; Rolle und Cooldown bleiben gültig (Bei Unsicherheit wird gesperrt). */
function lockedPolicies(): BuiltinPolicyMap {
  const base = resolveBuiltinPolicies(undefined);
  return Object.fromEntries(
    BUILTIN_COMMAND_KEYS.map((key) => [key, { ...base[key], enabled: false }]),
  ) as BuiltinPolicyMap;
}

export async function getBuiltinPolicies(): Promise<BuiltinPolicyMap> {
  if (cached !== null) return cached;
  try {
    const all = await settingsRepo.getAll();
    cached = resolveBuiltinPolicies(all[SETTING_KEY]);
    return cached;
  } catch (err) {
    // Nicht zwischenspeichern: Der nächste Aufruf liest erneut. Bis dahin lieber sperren als Standardregeln
    // anwenden, sonst wäre ein vom Betreiber deaktivierter oder eingeschränkter Befehl wieder für alle frei.
    if (!failureReported) {
      failureReported = true;
      reportStorageFailure("commands.builtinPolicies.read", err);
    }
    return lockedPolicies();
  }
}

/** Speichert die vollständige Regelmenge (nur echte Abweichungen von den Standardwerten landen in der Datenbank). */
export async function saveBuiltinPolicies(next: BuiltinPolicyMap): Promise<void> {
  const defaults = resolveBuiltinPolicies(undefined);
  const deviations: Record<string, BuiltinCommandPolicy> = {};
  for (const key of BUILTIN_COMMAND_KEYS) {
    const policy = next[key];
    const base = defaults[key];
    if (policy.enabled !== base.enabled || policy.userLevel !== base.userLevel || policy.cooldownSeconds !== base.cooldownSeconds) {
      deviations[key] = policy;
    }
  }
  await settingsRepo.set(SETTING_KEY, Object.keys(deviations).length === 0 ? null : deviations);
  cached = resolveBuiltinPolicies(deviations);
}

/** Nur für Tests: Speicherstand vergessen. */
export function resetBuiltinPoliciesCache(): void {
  cached = null;
  failureReported = false;
}
