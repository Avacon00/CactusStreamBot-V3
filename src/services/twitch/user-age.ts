import { twitchApi } from "./api";

const MAX_BATCH_SIZE = 100;
const MAX_CACHE_ENTRIES = 1024;
const KNOWN_TTL_MS = 24 * 60 * 60 * 1000;
const UNKNOWN_TTL_MS = 30_000;
const MAX_CONCURRENT_BATCHES = 2;
const MAX_BATCHES_PER_SECOND = 4;
const DECISION_WAIT_MS = 2000;
const TWITCH_USER_ID = /^\d{1,32}$/;
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|\+00:00)$/;

const cache = new Map<string, { createdAtMs: number | undefined; expiresAtMs: number }>();
const pending = new Map<string, Promise<void>>();
let activeBatches = 0;
const batchStarts: number[] = [];

function parseCreationTime(value: unknown): number | undefined {
  if (typeof value !== "string" || !UTC_TIMESTAMP.test(value)) return undefined;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  // Date.parse may roll an invalid day into the next month.
  if (new Date(ms).toISOString().slice(0, 19) !== value.slice(0, 19)) return undefined;
  return ms;
}

async function fetchCreationTimes(ids: string[]): Promise<void> {
  const query = new URLSearchParams();
  for (const id of ids) query.append("id", id);
  const times = new Map<string, number>();
  try {
    const result = await twitchApi.helixFetch<{ data?: Array<{ id?: unknown; created_at?: unknown }> }>(
      `users?${query}`,
    );
    for (const user of result.data?.slice(0, MAX_BATCH_SIZE) ?? []) {
      if (typeof user?.id !== "string") continue;
      const createdAtMs = parseCreationTime(user.created_at);
      if (createdAtMs !== undefined) times.set(user.id, createdAtMs);
    }
  } catch {
    // Missing records and lookup failures both leave the account age unknown.
    times.clear();
  }
  const now = Date.now();
  for (const id of ids) {
    const createdAtMs = times.get(id);
    cache.delete(id);
    cache.set(id, { createdAtMs, expiresAtMs: now + (createdAtMs === undefined ? UNKNOWN_TTL_MS : KNOWN_TTL_MS) });
  }
  while (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
}

function startBatch(ids: string[], now: number): void {
  while (batchStarts[0] !== undefined && batchStarts[0] <= now - 1000) batchStarts.shift();
  if (activeBatches >= MAX_CONCURRENT_BATCHES || batchStarts.length >= MAX_BATCHES_PER_SECOND) return;
  activeBatches += 1;
  batchStarts.push(now);

  // A slow Helix response can still populate the cache without holding chat open.
  const ready = new Promise<void>((resolve) => {
    const deadline = setTimeout(resolve, DECISION_WAIT_MS);
    void fetchCreationTimes(ids).finally(() => {
      clearTimeout(deadline);
      for (const id of ids) pending.delete(id);
      activeBatches -= 1;
      resolve();
    });
  });
  for (const id of ids) pending.set(id, ready);
}

/** Looks up immutable creation timestamps by Twitch user ID. Missing IDs have unknown age. */
export async function getTwitchAccountCreationTimes(userIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
  const ids = [...new Set(userIds.slice(0, MAX_BATCH_SIZE).filter((id) => TWITCH_USER_ID.test(id)))];
  const now = Date.now();
  const missing = ids.filter((id) => (cache.get(id)?.expiresAtMs ?? 0) <= now && !pending.has(id));
  if (missing.length > 0) startBatch(missing, now);

  const waits = new Set<Promise<void>>();
  for (const id of ids) {
    const ready = pending.get(id);
    if (ready !== undefined) waits.add(ready);
  }
  if (waits.size > 0) await Promise.all(waits);

  const times = new Map<string, number>();
  const checkedAt = Date.now();
  for (const id of ids) {
    const entry = cache.get(id);
    if (entry && entry.expiresAtMs > checkedAt && entry.createdAtMs !== undefined) times.set(id, entry.createdAtMs);
  }
  return times;
}
