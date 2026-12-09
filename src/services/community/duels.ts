/**
 * Offene Duell-Einladungen (Audit M4). Jede Einladung ist fest an die Twitch-IDs beider Seiten, ihren Einsatz und eine
 * eigene Kennung gebunden. Je herausfordernder und je herausgeforderter Person ist höchstens eine offen: Eine zweite
 * verdrängt nie die erste, sonst nähme „!accept“ unbemerkt einen anderen Einsatz an.
 */

export interface DuelInvite {
  readonly id: string;
  readonly challengerId: string;
  readonly challengerName: string;
  readonly targetId: string;
  readonly targetName: string;
  readonly wager: number;
  readonly expiresAtMs: number;
}

export const DUEL_LIMITS = { ttlMs: 120_000, maxOpen: 100 } as const;

type DuelRequest = Omit<DuelInvite, "id" | "expiresAtMs">;
type DuelOpening = { ok: true; invite: DuelInvite } | { ok: false; reason: "challenger-busy" | "target-busy" | "full" };

export function createDuelBook(nowMs: () => number = () => Date.now()) {
  const byTarget = new Map<string, DuelInvite>();

  function sweep(): void {
    const now = nowMs();
    for (const [targetId, invite] of byTarget) {
      if (invite.expiresAtMs < now) byTarget.delete(targetId);
    }
  }

  function hasChallenger(userId: string): boolean {
    sweep();
    return [...byTarget.values()].some((invite) => invite.challengerId === userId);
  }

  return {
    hasChallenger,

    /** Prüfen und Eintragen in einem Schritt ohne `await`: Gleichzeitige Einladungen überschreiben sich nicht. */
    open(request: DuelRequest): DuelOpening {
      if (hasChallenger(request.challengerId)) return { ok: false, reason: "challenger-busy" };
      if (byTarget.has(request.targetId)) return { ok: false, reason: "target-busy" };
      if (byTarget.size >= DUEL_LIMITS.maxOpen) return { ok: false, reason: "full" };
      const invite: DuelInvite = { ...request, id: crypto.randomUUID(), expiresAtMs: nowMs() + DUEL_LIMITS.ttlMs };
      byTarget.set(invite.targetId, invite);
      return { ok: true, invite };
    },

    /** Die offene Einladung an diese Person entnehmen; sie kann nur einmal angenommen werden. */
    take(targetId: string): DuelInvite | null {
      sweep();
      const invite = byTarget.get(targetId) ?? null;
      byTarget.delete(targetId);
      return invite;
    },

    size(): number {
      sweep();
      return byTarget.size;
    },

    clear(): void {
      byTarget.clear();
    },
  };
}
