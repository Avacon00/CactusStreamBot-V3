/**
 * Eskalationsleiter (§12): wählt zur Zahl der bisherigen Verstöße die passende Maßnahme.
 *
 * Reine Funktion; das Zählen der Verstöße (mit Frist) übernimmt der Moderationsdienst.
 * Eine Regel mit schärferer Maßnahme als die Leiter gewinnt immer (ein Ban wird nie zum Timeout).
 */

import type { EscalationConfig, ModActionKind } from "@cactus/contracts";

export interface ModAction {
  action: ModActionKind;
  /** Nur bei action === "timeout". */
  timeoutSeconds?: number;
}

const SEVERITY: Record<ModActionKind, number> = { delete: 0, timeout: 1, ban: 2 };

/** Ist `a` mindestens so scharf wie `b`? Bei zwei Timeouts entscheidet die Dauer. */
function atLeastAsSevere(a: ModAction, b: ModAction): boolean {
  if (SEVERITY[a.action] !== SEVERITY[b.action]) return SEVERITY[a.action] > SEVERITY[b.action];
  if (a.action === "timeout") return (a.timeoutSeconds ?? 0) >= (b.timeoutSeconds ?? 0);
  return true;
}

/**
 * @param base    Maßnahme, die die verletzte Regel allein ergäbe.
 * @param strike  Wievielter Verstoß innerhalb der Frist (1 = der erste).
 */
export function escalate(base: ModAction, strike: number, config: EscalationConfig): ModAction {
  if (!config.enabled || config.steps.length === 0) return base;
  const count = Number.isFinite(strike) ? Math.trunc(strike) : 1;
  const index = Math.min(Math.max(1, count), config.steps.length) - 1;
  const step = config.steps[index];
  if (step === undefined) return base;
  const fromLadder: ModAction = {
    action: step.action,
    ...(step.action === "timeout" && step.timeoutSeconds !== undefined ? { timeoutSeconds: step.timeoutSeconds } : {}),
  };
  return atLeastAsSevere(base, fromLadder) ? base : fromLadder;
}
