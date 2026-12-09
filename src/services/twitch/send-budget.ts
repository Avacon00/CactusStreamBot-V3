/**
 * Gemeinsames Sendebudget aller Chat-Nachrichten, direkt vor dem IRC-Versand (Audit M13). Twitch erlaubt je 30
 * Sekunden 20 Nachrichten, dem Broadcaster und Moderatoren 100, und drosselt danach das ganze Konto. Automatische
 * Antworten schöpfen das nicht aus: Ein Rest bleibt für Nachrichten von Hand.
 */

import { setBounded } from "@/lib/bounded-map";

export const SEND_WINDOW_MS = 30_000;
const AUTO_SEND_LIMIT = { regular: 15, privileged: 75 } as const;
/** Dieselbe Art von Hinweis (Absage, Nutzungstext) höchstens einmal in diesem Abstand. */
const REPEAT_WINDOW_MS = 10_000;
const MAX_REPEAT_KEYS = 500;

export type SendRefusal = "limit" | "repeat";

export function createSendBudget() {
  let sentAtMs: number[] = [];
  const noticeAtMs = new Map<string, number>();

  return {
    /** Warum eine automatische Nachricht jetzt nicht raus darf; `null` = sie darf. */
    refusal(nowMs: number, privileged: boolean, repeatKey: string | undefined): SendRefusal | null {
      const last = repeatKey === undefined ? undefined : noticeAtMs.get(repeatKey);
      if (last !== undefined && nowMs - last < REPEAT_WINDOW_MS) return "repeat";
      sentAtMs = sentAtMs.filter((atMs) => nowMs - atMs < SEND_WINDOW_MS);
      return sentAtMs.length >= AUTO_SEND_LIMIT[privileged ? "privileged" : "regular"] ? "limit" : null;
    },

    /** Eine gesendete Nachricht buchen, auch eine von Hand. */
    record(nowMs: number, repeatKey?: string): void {
      sentAtMs.push(nowMs);
      if (repeatKey !== undefined) setBounded(noticeAtMs, repeatKey, nowMs, MAX_REPEAT_KEYS);
    },

    reset(): void {
      sentAtMs = [];
      noticeAtMs.clear();
    },
  };
}
