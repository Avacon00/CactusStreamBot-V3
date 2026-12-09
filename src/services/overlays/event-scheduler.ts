import { create } from "zustand";

export const OVERLAY_EVENT_KINDS = ["raid", "ad", "hype", "alerts", "clip"] as const;
export type OverlayEventKind = typeof OVERLAY_EVENT_KINDS[number];
type Priorities = Record<OverlayEventKind, number>;
interface OverlayRules { enabled: boolean; priorities: Priorities }

/** So viele Ereignisse warten höchstens auf ihren Platz, und keines länger als `maxAgeMs` (Audit M6). */
export const OVERLAY_QUEUE = { maxJobs: 50, maxAgeMs: 5 * 60_000 } as const;
const DEFAULT_PRIORITIES: Priorities = { raid: 5, ad: 4, hype: 3, alerts: 2, clip: 1 };
const STORAGE_KEY = "cactus.overlays.priorities.v3";
type Job = { kind: OverlayEventKind; run: () => void | Promise<void>; durationMs: number; queuedAtMs: number; reject: (error: unknown) => void };

function readRules(): OverlayRules {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Partial<OverlayRules>;
    const priorities = { ...DEFAULT_PRIORITIES };
    for (const kind of OVERLAY_EVENT_KINDS) {
      const priority = stored.priorities?.[kind];
      if (typeof priority === "number" && Number.isInteger(priority) && priority >= 1 && priority <= 5) priorities[kind] = priority;
    }
    return { enabled: stored.enabled === true, priorities };
  } catch {
    return { enabled: false, priorities: { ...DEFAULT_PRIORITIES } };
  }
}

function persistRules({ enabled, priorities }: OverlayRules): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled, priorities })); }
  catch { /* Continue with session preferences when localStorage is unavailable. */ }
}

export const useOverlayRules = create<OverlayRules & {
  setEnabled(enabled: boolean): void;
  setPriority(kind: OverlayEventKind, priority: number): void;
}>((set, get) => ({
  ...readRules(),
  setEnabled(enabled) {
    set({ enabled });
    persistRules(get());
  },
  setPriority(kind, priority) {
    set((state) => ({ priorities: { ...state.priorities, [kind]: priority } }));
    persistRules(get());
  },
}));

export function createOverlayEventScheduler(rules: () => OverlayRules) {
  const active = new Map<OverlayEventKind, number>();
  const queue: Job[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let scheduled = false;

  function schedule(): void {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(flush);
  }

  function drop(index: number, reason: string): void {
    queue.splice(index, 1)[0]?.reject(new Error(reason));
  }

  /** Volle Schlange: dem neuen Ereignis weicht das älteste der niedrigsten Stufe, sofern sie unter seiner liegt. */
  function makeRoomFor(kind: OverlayEventKind): boolean {
    const { priorities } = rules();
    let victim = -1;
    queue.forEach((job, index) => {
      const current = queue[victim];
      if (current === undefined || priorities[job.kind] < priorities[current.kind]
        || (priorities[job.kind] === priorities[current.kind] && job.queuedAtMs < current.queuedAtMs)) victim = index;
    });
    const lowest = queue[victim];
    if (lowest === undefined || priorities[lowest.kind] >= priorities[kind]) return false;
    drop(victim, "overlay queue is full — event dropped");
    return true;
  }

  function flush(): void {
    scheduled = false;
    clearTimeout(timer);
    const now = Date.now();
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      if (now - queue[index]!.queuedAtMs > OVERLAY_QUEUE.maxAgeMs) drop(index, "overlay event waited too long — dropped");
    }
    for (const [kind, until] of active) if (until <= now) active.delete(kind);
    const { enabled, priorities } = rules();
    if (enabled) queue.sort((a, b) => priorities[b.kind] - priorities[a.kind]);
    while (queue.length > 0) {
      const index = enabled ? queue.findIndex(job => ![...active.keys()].some(kind =>
        kind === job.kind ? kind === "clip" : priorities[kind] > priorities[job.kind])) : 0;
      if (index < 0) break;
      const next = queue.splice(index, 1)[0]!;
      const previous = active.get(next.kind);
      let reservedUntil: number | undefined;
      if (next.durationMs > 0) {
        reservedUntil = Math.max(now, previous ?? now) + next.durationMs;
        active.set(next.kind, reservedUntil);
      }
      Promise.resolve().then(next.run).catch(error => {
        if (reservedUntil !== undefined && active.get(next.kind) === reservedUntil) {
          if (previous !== undefined && previous > Date.now()) active.set(next.kind, previous);
          else active.delete(next.kind);
          schedule();
        }
        next.reject(error);
      });
    }
    if (queue.length > 0) timer = setTimeout(schedule, Math.max(0, Math.min(...active.values()) - now));
  }

  return {
    schedule,
    reserve(kind: OverlayEventKind, until: number | null): void {
      if (until === null) active.delete(kind);
      else active.set(kind, until);
      if (queue.length > 0) schedule();
    },
    submit(kind: OverlayEventKind, run: () => void | Promise<void>, durationMs = 0): Promise<void> {
      if (!rules().enabled) {
        if (durationMs > 0) {
          const now = Date.now();
          active.set(kind, Math.max(now, active.get(kind) ?? now) + durationMs);
        }
        return Promise.resolve(run());
      }
      return new Promise((resolve, reject) => {
        if (queue.length >= OVERLAY_QUEUE.maxJobs && !makeRoomFor(kind)) {
          reject(new Error("overlay queue is full — event dropped"));
          return;
        }
        queue.push({ kind, durationMs, reject, queuedAtMs: Date.now(), run: async () => { await run(); resolve(); } });
        schedule();
      });
    },
  };
}

export const overlayEventScheduler = createOverlayEventScheduler(useOverlayRules.getState);
useOverlayRules.subscribe(overlayEventScheduler.schedule);
