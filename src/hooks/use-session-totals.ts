/** Zähler der laufenden Session aus dem Ereignisprotokoll (Dashboard-Hero und Session-KPI). */

import * as React from "react";
import { eventsRepo } from "@/services/database/repositories/events";

export interface SessionTotals {
  follows: number;
  subs: number;
  raids: number;
  rewards: number;
  bits: number;
}

/** Neue Ereignisse melden sich über `subscribeRecentActivity`; der Takt fängt nur Sitzungsstart/-ende ab. */
const FALLBACK_POLL_MS = 60_000;
const COUNTED_KINDS = ["follow", "sub", "resub", "giftsub", "raid", "reward-redemption", "bits"] as const;

/** `null` solange keine Session läuft oder das Protokoll nicht lesbar ist. */
export function useSessionTotals(): SessionTotals | null {
  const [totals, setTotals] = React.useState<SessionTotals | null>(null);

  React.useEffect(() => {
    let disposed = false;
    async function read(): Promise<void> {
      try {
        const sessionId = await eventsRepo.getCurrentSessionId();
        if (!sessionId) {
          if (!disposed) setTotals(null);
          return;
        }
        const events = await eventsRepo.listForSessionKinds(sessionId, COUNTED_KINDS);
        const sum: SessionTotals = { follows: 0, subs: 0, raids: 0, rewards: 0, bits: 0 };
        for (const event of events) {
          if (event.kind === "follow") sum.follows += 1;
          else if (event.kind === "sub" || event.kind === "resub") sum.subs += 1;
          else if (event.kind === "giftsub") sum.subs += event.count;
          else if (event.kind === "raid") sum.raids += 1;
          else if (event.kind === "reward-redemption") sum.rewards += 1;
          else if (event.kind === "bits") sum.bits += event.amount;
        }
        if (!disposed) setTotals(sum);
      } catch {
        if (!disposed) setTotals(null);
      }
    }
    const readIfVisible = (): void => {
      if (document.visibilityState !== "hidden") void read();
    };
    void read();
    const unsubscribe = eventsRepo.subscribeRecentActivity(readIfVisible);
    const timer = setInterval(readIfVisible, FALLBACK_POLL_MS);
    return () => {
      disposed = true;
      unsubscribe();
      clearInterval(timer);
    };
  }, []);

  return totals;
}
