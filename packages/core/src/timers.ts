/**
 * Timer-Entscheidungen (§12) — rein, rng/now injiziert.
 *
 * Commit-/Versandsemantik (verbindlich): `timerCommit` wird NUR bei tatsächlichem
 * Versand-Commit aufgerufen. Ein Retry nach Provider-Fehler darf timerLastRunAt und
 * den Zähler NICHT erneut erhöhen — Doppelzählung durch Retries ist ausgeschlossen,
 * weil der Commit genau einmal pro erfolgreichem Versand erfolgt (von den Tests
 * spezifiziert).
 */

import type { CommandWithTimer } from "@cactus/contracts";

export interface TimerContext {
  nowMs: number;
  /** Aus command.timerLastRunAt — null = noch nie gelaufen (Neustart/Erstanlage). */
  lastRunAtMs: number | null;
  /** Zeitpunkt, ab dem die erste Ausführung in dieser Sitzung geplant wird. */
  firstRunAnchorMs?: number;
  /** Chat-Nachrichten seit letztem Lauf (0 bei Neustart bis zum ersten Lauf). */
  chatMessagesSinceLastRun: number;
  isLive: boolean;
  /** Injizierter Zufall [0,1) für timerRandomDelayMinutes — deterministisch testbar. */
  rng: () => number;
}

export type TimerDenyReason =
  | "timer-disabled"
  | "command-disabled"
  | "initial-delay"
  | "interval"
  | "not-live"
  | "insufficient-activity"
  | "random-delay";

export interface TimerDecision {
  due: boolean;
  reason?: TimerDenyReason;
  /** Frühester Zeitpunkt (Epoch-ms) für eine erneute Prüfung. */
  nextEarliestMs?: number;
}

export function timerDue(command: CommandWithTimer, ctx: TimerContext): TimerDecision {
  if (!command.timerEnabled) return { due: false, reason: "timer-disabled" };
  if (!command.enabled) return { due: false, reason: "command-disabled" };
  if (command.timerOnlyWhenLive && !ctx.isLive) return { due: false, reason: "not-live" };

  const intervalMs = command.timerIntervalMinutes * 60_000;
  const initialDelayMs = command.timerInitialDelayMinutes * 60_000;

  if (ctx.lastRunAtMs === null) {
    const deadline = (ctx.firstRunAnchorMs ?? command.createdAtMs ?? ctx.nowMs) + initialDelayMs;
    if (initialDelayMs > 0 && ctx.nowMs < deadline) {
      return { due: false, reason: "initial-delay", nextEarliestMs: deadline };
    }
  } else {
    const elapsed = ctx.nowMs - ctx.lastRunAtMs;
    if (elapsed < intervalMs) {
      return { due: false, reason: "interval", nextEarliestMs: ctx.lastRunAtMs + intervalMs };
    }
    const randomDelayMs = command.timerRandomDelayMinutes * 60_000;
    if (randomDelayMs > 0) {
      // rng injiziert; Zufallsverzögerung verschiebt den Lauf um 0..randomDelayMs.
      const jitter = Math.floor(ctx.rng() * randomDelayMs);
      if (elapsed < intervalMs + jitter) {
        return { due: false, reason: "random-delay", nextEarliestMs: ctx.lastRunAtMs + intervalMs + jitter };
      }
    }
  }

  if (command.timerMinChatMessages > 0 && ctx.chatMessagesSinceLastRun < command.timerMinChatMessages) {
    return { due: false, reason: "insufficient-activity" };
  }

  return { due: true };
}

/**
 * Commit NACH erfolgreichem Versand. Gibt den neuen timerLastRunAt-Wert zurück;
 * Aufrufer persistiert ihn zusammen mit count+1 in EINER Transaktion.
 */
export function timerCommit(nowMs: number): number {
  return nowMs;
}

/**
 * Idempotenz-Hilfe: Darf der Commit ausgeführt werden, ohne doppelt zu zählen?
 * Ein bereits committeter Lauf (attemptId schon gesehen) wird abgelehnt.
 */
export function shouldCommit(alreadyCommittedAttemptIds: ReadonlySet<string>, attemptId: string): boolean {
  return !alreadyCommittedAttemptIds.has(attemptId);
}
