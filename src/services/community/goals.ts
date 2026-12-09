/**
 * goalsService (§16/§17): Ziele (Follower/Sub/Spenden/Custom) & Subathon-Timer.
 * - Persistenz über registrierte Settings-Keys ("community.goals" und
 *   "community.subathon", §10) — keine eigene Tabelle erforderlich.
 * - `saveGoals` und `saveSubathon` liefern boolean und werfen NIE (§06).
 * - Alle Schreiber laufen nacheinander und lesen den Stand erst, wenn der vorige
 *   gespeichert ist. Sonst zählten zwei gleichzeitige Follows nur einmal.
 */

import type { GoalItem, SubathonState, TwitchEvent } from "@cactus/contracts";
import { settingsRepo } from "@/services/database/repositories/settings";

const KEY_GOALS = "community.goals";
const KEY_SUBATHON = "community.subathon";
const MAX_GOALS = 10;
const SUBATHON_MINUTES_PER_SUB = 5;
const SUBATHON_MINUTES_PER_100_BITS = 1;

const DEFAULT_SUBATHON: SubathonState = { label: "Subathon", endsAtMs: null };
const changeListeners = new Set<() => void>();

function notifyChange(): void {
  for (const listener of changeListeners) {
    try {
      listener();
    } catch {
      /* Listener-Fehler dürfen die Persistenz nicht stören. */
    }
  }
}

let writeQueue: Promise<unknown> = Promise.resolve();

function inOrder<T>(task: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(task);
  writeQueue = result.catch(() => undefined);
  return result;
}

function parseGoal(raw: unknown): GoalItem | null {
  if (typeof raw !== "object" || raw === null) return null;
  const g = raw as Record<string, unknown>;
  const id = typeof g.id === "string" && g.id.trim() !== "" ? g.id.trim() : "";
  const label = typeof g.label === "string" ? g.label.trim() : "";
  const current = typeof g.current === "number" && Number.isFinite(g.current) ? Math.max(0, g.current) : NaN;
  const target = typeof g.target === "number" && Number.isFinite(g.target) ? g.target : NaN;
  if (id === "" || label === "" || !Number.isFinite(current) || !Number.isFinite(target) || target <= 0) {
    return null;
  }
  return { id, label, current, target };
}

function normalizeGoals(goals: readonly GoalItem[]): GoalItem[] {
  const out: GoalItem[] = [];
  for (const item of goals) {
    const valid = parseGoal(item);
    if (valid !== null) out.push(valid);
    if (out.length >= MAX_GOALS) break;
  }
  return out;
}

function normalizeSubathon(raw: unknown): SubathonState {
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_SUBATHON };
  const s = raw as Record<string, unknown>;
  const label = typeof s.label === "string" && s.label.trim() !== "" ? s.label.trim() : DEFAULT_SUBATHON.label;
  const endsAtMs =
    typeof s.endsAtMs === "number" && Number.isFinite(s.endsAtMs) && s.endsAtMs > 0
      ? Math.trunc(s.endsAtMs)
      : null;
  const current =
    typeof s.current === "number" && Number.isFinite(s.current) && s.current >= 0
      ? s.current
      : undefined;
  const goal =
    typeof s.goal === "number" && Number.isFinite(s.goal) && s.goal > 0
      ? s.goal
      : undefined;
  return {
    label,
    endsAtMs,
    ...(current !== undefined ? { current } : {}),
    ...(goal !== undefined ? { goal } : {}),
  };
}

async function writeGoals(goals: readonly GoalItem[]): Promise<boolean> {
  try {
    const normalized = normalizeGoals(goals);
    if (normalized.length !== Math.min(goals.length, MAX_GOALS)) {
      return false;
    }
    await settingsRepo.setMany([[KEY_GOALS, normalized as unknown as Record<string, unknown>[]]]);
    notifyChange();
    return true;
  } catch {
    return false;
  }
}

async function writeSubathon(state: SubathonState): Promise<boolean> {
  try {
    const normalized = normalizeSubathon(state);
    await settingsRepo.setMany([[KEY_SUBATHON, normalized as unknown as Record<string, unknown>]]);
    notifyChange();
    return true;
  } catch {
    return false;
  }
}

export const goalsService = {
  async listGoals(): Promise<GoalItem[]> {
    const all = await settingsRepo.getAll();
    const raw = all[KEY_GOALS];
    if (!Array.isArray(raw)) return [];
    const out: GoalItem[] = [];
    for (const item of raw) {
      const parsed = parseGoal(item);
      if (parsed !== null) out.push(parsed);
      if (out.length >= MAX_GOALS) break;
    }
    return out;
  },

  /** Ersetzt alle Ziele. Für Änderungen an vorhandenen Zählern `updateGoals` nehmen. */
  saveGoals(goals: readonly GoalItem[]): Promise<boolean> {
    return inOrder(() => writeGoals(goals));
  },

  /**
   * Ändert die Ziele ausgehend vom gespeicherten Stand, nicht von einer (womöglich
   * veralteten) Anzeige. Liefert den neuen Stand oder `null`, wenn nichts gespeichert wurde.
   */
  updateGoals(change: (stored: GoalItem[]) => GoalItem[]): Promise<GoalItem[] | null> {
    return inOrder(async () => {
      try {
        const next = change(await goalsService.listGoals());
        return (await writeGoals(next)) ? next : null;
      } catch {
        return null;
      }
    });
  },

  async getSubathon(): Promise<SubathonState> {
    const all = await settingsRepo.getAll();
    return normalizeSubathon(all[KEY_SUBATHON]);
  },

  saveSubathon(state: SubathonState): Promise<boolean> {
    return inOrder(() => writeSubathon(state));
  },

  /** Wie `updateGoals`: die Änderung setzt auf dem gespeicherten Timer auf. */
  updateSubathon(change: (stored: SubathonState) => SubathonState): Promise<SubathonState | null> {
    return inOrder(async () => {
      try {
        const next = change(await goalsService.getSubathon());
        return (await writeSubathon(next)) ? next : null;
      } catch {
        return null;
      }
    });
  },

  onChange(listener: () => void): () => void {
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
  },

  /**
   * Automatische Fortschreibung von Zielen (Follow / Sub / Bits) und
   * laufendem Subathon-Timer (+5 Min. je Sub/Gift-Sub, +1 Min. je 100 Bits)
   * bei echten Twitch-EventSub-Ereignissen. Wirft nie (§06).
   */
  async applyTwitchEvent(event: TwitchEvent, nowMs: number = Date.now()): Promise<boolean> {
    try {
      let followDelta = 0;
      let subDelta = 0;
      let bitsDelta = 0;

      switch (event.subscriptionType) {
        case "channel.follow":
          followDelta = 1;
          break;
        case "channel.subscribe":
          if (event.isGift) return false;
          subDelta = 1;
          break;
        case "channel.subscription.message":
          subDelta = 1;
          break;
        case "channel.subscription.gift":
          subDelta = Math.max(1, Math.trunc(event.count || 1));
          break;
        case "channel.cheer":
          bitsDelta = Math.max(0, Math.trunc(event.bits || 0));
          break;
        default:
          return false;
      }

      return await inOrder(async () => {
        const [goals, subathon] = await Promise.all([goalsService.listGoals(), goalsService.getSubathon()]);
        let goalsChanged = false;
        const nextGoals = goals.map((g) => {
          const lower = g.label.toLowerCase();
          let add = 0;
          if (followDelta > 0 && /follow/.test(lower)) {
            add += followDelta;
          }
          if (subDelta > 0 && /(sub|abo)/.test(lower)) {
            add += subDelta;
          }
          if (bitsDelta > 0 && /(bit|cheer)/.test(lower)) {
            add += bitsDelta;
          }
          if (add <= 0) return g;
          goalsChanged = true;
          return { ...g, current: g.current + add };
        });

        let subathonChanged = false;
        let nextSubathon = subathon;
        if (subathon.endsAtMs !== null && subathon.endsAtMs > 0) {
          const addMs =
            subDelta * SUBATHON_MINUTES_PER_SUB * 60_000 +
            Math.round((bitsDelta / 100) * SUBATHON_MINUTES_PER_100_BITS * 60_000);
          if (addMs > 0) {
            const base = Math.max(subathon.endsAtMs, nowMs);
            const trackCount = subathon.current !== undefined || subathon.goal !== undefined;
            nextSubathon = {
              ...subathon,
              endsAtMs: base + addMs,
              ...(trackCount && subDelta > 0
                ? { current: (subathon.current ?? 0) + subDelta }
                : {}),
            };
            subathonChanged = true;
          }
        }

        if (!goalsChanged && !subathonChanged) return false;

        const entries: Array<readonly [string, Record<string, unknown> | Record<string, unknown>[]]> = [];
        if (goalsChanged) {
          entries.push([KEY_GOALS, normalizeGoals(nextGoals) as unknown as Record<string, unknown>[]]);
        }
        if (subathonChanged) {
          entries.push([KEY_SUBATHON, normalizeSubathon(nextSubathon) as unknown as Record<string, unknown>]);
        }
        await settingsRepo.setMany(entries);
        notifyChange();
        return true;
      });
    } catch {
      return false;
    }
  },
};
