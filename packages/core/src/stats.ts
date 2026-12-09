/**
 * Statistik (rein, ohne Datenbank): Zusammenfassungen je Stream, Zeitraum-Summen, Verdichtung der Zuschauer-Kurve.
 *
 * Es zählt nur, was gespeichert wurde. Fehlen Zuschauer-Stichproben (ältere Streams), ist `viewers` null und nicht 0:
 * „nie gemessen“ ist etwas anderes als „keine Zuschauer“.
 */

import type { SessionRecapEvent } from "@cactus/contracts";

export interface StreamSessionRow {
  sessionId: string;
  startedAtMs: number;
  endedAtMs: number | null;
}

/** Eine Zeile der SQL-Zusammenfassung: Anzahl und Summen je Sitzung und Ereignisart. */
export interface EventAggregateRow {
  sessionId: string;
  kind: string;
  count: number;
  /** Summe von `amount` (Bits). */
  amountSum: number;
  /** Summe von `count` (Geschenk-Abos). */
  countSum: number;
  /** Summe von `viewers` (Raids). */
  viewersSum: number;
}

export interface ViewerAggregateRow {
  sessionId: string;
  peak: number;
  average: number;
  samples: number;
}

export interface ViewerSummary {
  peak: number;
  average: number;
  samples: number;
}

export interface StreamSummary {
  sessionId: string;
  startedAtMs: number;
  /** null = läuft noch. */
  endedAtMs: number | null;
  durationMs: number;
  running: boolean;
  follows: number;
  /** Abos, Erneuerungen und verschenkte Abos zusammen. */
  subs: number;
  bits: number;
  raids: number;
  raidViewers: number;
  commands: number;
  /** null = keine Stichproben gespeichert. */
  viewers: ViewerSummary | null;
}

const num = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);

/** Sitzungen, Ereignis-Zusammenfassungen und Zuschauer-Zusammenfassungen zu Stream-Zeilen verbinden (neueste zuerst). */
export function buildStreamSummaries(
  sessions: readonly StreamSessionRow[],
  events: readonly EventAggregateRow[],
  viewers: readonly ViewerAggregateRow[],
  nowMs: number,
): StreamSummary[] {
  const viewerBySession = new Map(viewers.map((v) => [v.sessionId, v]));
  const eventsBySession = new Map<string, EventAggregateRow[]>();
  for (const row of events) {
    const list = eventsBySession.get(row.sessionId);
    if (list) list.push(row);
    else eventsBySession.set(row.sessionId, [row]);
  }
  return sessions
    .map((session): StreamSummary => {
      const rows = eventsBySession.get(session.sessionId) ?? [];
      const of = (kind: string): EventAggregateRow | undefined => rows.find((r) => r.kind === kind);
      const running = session.endedAtMs === null;
      const end = session.endedAtMs ?? nowMs;
      const sample = viewerBySession.get(session.sessionId);
      return {
        sessionId: session.sessionId,
        startedAtMs: session.startedAtMs,
        endedAtMs: session.endedAtMs,
        durationMs: Math.max(0, end - session.startedAtMs),
        running,
        follows: num(of("follow")?.count ?? 0),
        subs: num(of("sub")?.count ?? 0) + num(of("resub")?.count ?? 0) + num(of("giftsub")?.countSum ?? 0),
        bits: num(of("bits")?.amountSum ?? 0),
        raids: num(of("raid")?.count ?? 0),
        raidViewers: num(of("raid")?.viewersSum ?? 0),
        commands: num(of("command-run")?.count ?? 0),
        viewers: sample && sample.samples > 0 ? { peak: sample.peak, average: sample.average, samples: sample.samples } : null,
      };
    })
    .sort((a, b) => b.startedAtMs - a.startedAtMs);
}

export interface RangeTotals {
  streams: number;
  liveMs: number;
  follows: number;
  subs: number;
  bits: number;
  raids: number;
  /** Höchste gemessene Spitze; null, wenn in keinem Stream gemessen wurde. */
  peakViewers: number | null;
}

/** Summen über alle Streams, die ab `sinceMs` begonnen haben (`null` = alles Gespeicherte). */
export function sumRange(streams: readonly StreamSummary[], sinceMs: number | null): RangeTotals {
  const totals: RangeTotals = { streams: 0, liveMs: 0, follows: 0, subs: 0, bits: 0, raids: 0, peakViewers: null };
  for (const stream of streams) {
    if (sinceMs !== null && stream.startedAtMs < sinceMs) continue;
    totals.streams += 1;
    totals.liveMs += stream.durationMs;
    totals.follows += stream.follows;
    totals.subs += stream.subs;
    totals.bits += stream.bits;
    totals.raids += stream.raids;
    if (stream.viewers) totals.peakViewers = Math.max(totals.peakViewers ?? 0, stream.viewers.peak);
  }
  return totals;
}

export interface ViewerPoint {
  atMs: number;
  viewers: number;
}

/** Spitze und Durchschnitt aus Stichproben; keine Stichproben ⇒ null. */
export function summarizeViewers(points: readonly ViewerPoint[]): ViewerSummary | null {
  if (points.length === 0) return null;
  let peak = 0;
  let sum = 0;
  for (const p of points) {
    peak = Math.max(peak, p.viewers);
    sum += p.viewers;
  }
  return { peak, average: sum / points.length, samples: points.length };
}

/**
 * Kurve auf höchstens `maxPoints` Punkte verdichten: gleich breite Zeitfenster, je Fenster der Höchstwert,
 * damit Spitzen nicht verschwinden. Wenige Punkte bleiben unverändert.
 */
export function downsampleCurve(points: readonly ViewerPoint[], maxPoints = 120): ViewerPoint[] {
  if (points.length <= maxPoints || maxPoints < 2) return [...points];
  const sorted = [...points].sort((a, b) => a.atMs - b.atMs);
  const first = sorted[0]!.atMs;
  const span = Math.max(1, sorted[sorted.length - 1]!.atMs - first);
  const buckets = new Map<number, ViewerPoint>();
  for (const p of sorted) {
    const index = Math.min(maxPoints - 1, Math.floor(((p.atMs - first) / span) * maxPoints));
    const best = buckets.get(index);
    if (!best || p.viewers > best.viewers) buckets.set(index, p);
  }
  return [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([, p]) => p);
}

export interface NamedCount {
  name: string;
  count: number;
}

export interface StreamDetailCounts {
  byKind: Record<string, number>;
  topCommands: NamedCount[];
  topRewards: NamedCount[];
  songs: number;
}

function topOf(map: Map<string, number>, limit: number): NamedCount[] {
  return [...map.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** Zähler je Ereignisart sowie die häufigsten Befehle und Belohnungen eines Streams. */
export function countStreamEvents(events: readonly SessionRecapEvent[], topLimit = 5): StreamDetailCounts {
  const byKind: Record<string, number> = {};
  const commands = new Map<string, number>();
  const rewards = new Map<string, number>();
  for (const event of events) {
    byKind[event.kind] = (byKind[event.kind] ?? 0) + 1;
    if (event.kind === "command-run") commands.set(event.commandName, (commands.get(event.commandName) ?? 0) + 1);
    if (event.kind === "reward-redemption") rewards.set(event.rewardTitle, (rewards.get(event.rewardTitle) ?? 0) + 1);
  }
  return { byKind, topCommands: topOf(commands, topLimit), topRewards: topOf(rewards, topLimit), songs: byKind["song-played"] ?? 0 };
}
