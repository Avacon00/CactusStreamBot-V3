/**
 * obsStatsService (§14 / Verbesserungs-BigPrompt §3.8a): OBS-Statistik über den
 * einzigen Request, den obs-websocket 5.x dafür besitzt — `GetStats`.
 *
 * WARUM NICHT `GetStreamStats`: den Request gibt es nicht. Beleg:
 * docs/generated/protocol.md von obs-websocket 5.0.0 UND master — Statistik
 * heißt dort `GetStats` (11 Number-Felder), `GetStreamStats` und
 * `GetRuntimeInfo` kommen in beiden Dokumenten 0-mal vor. Ein erfundener
 * Request-Namen würde von OBS mit code 204 (UnknownRequestType) abgelehnt.
 *
 * WAS DADURCH FEHLT: `GetStats` liefert weder Bitrate noch eine
 * Stream-Verzögerung noch ein Durchschn.-FPS (nur die momentane
 * `activeFps`). Diese Spalten erfindet die UI nicht — sie zeigt, was OBS
 * meldet, und benennt den Rest als nicht geliefert (§07).
 *
 * RÜCKLESE-/ANZEIGE-VERTRAG (wie monitoring.ts §3.8 Akzeptanz 2/3):
 * angezeigt wird ausschließlich, was OBS in der Antwort mitschickt. Fehlende
 * oder nicht-numerische Felder bleiben null („nicht gelesen"), sie werden
 * weder aus anderen Feldern hochgerechnet noch mit 0 gefüllt — eine 0 wäre
 * eine Aussage („kein Bildverlust"), die OBS nie getroffen hat.
 * Verbindung weg oder Request abgelehnt → alte Werte WERDEN VERWORFEN
 * (state "unknown"/"failed", stats null). Ein alter „60 FPS" nach dem
 * Trennen wäre eine Behauptung, kein Faktum (§3.8 Akzeptanz 3).
 *
 * IDEMPOTENZ/LAST: ein Intervall (Modul-Guard), ein Lesevorgang gleichzeitig,
 * Start ist Wiederholen gleichgültig. start()/stop() sind Paar — ohne stop()
 * lief das Intervall beim Re-Start der Runtime doppelt (Muster wie
 * startOverlayPublishers/stopOverlayPublishers, §15).
 */

import { obsClient } from "./client";

/** Poll-Intervall: OBS aktualisiert diese Werte selbst nur sekündlich. */
export const OBS_STATS_POLL_INTERVAL_MS = 2_000;

/**
 * Antwortfelder von `GetStats` (obs-websocket 5.0.0, unverändert in master).
 * null = von OBS in dieser Antwort nicht (als Zahl) geliefert.
 */
export interface ObsStreamStats {
  /** CPU-Nutzung in Prozent. */
  cpuUsagePercent: number | null;
  /** Arbeitsspeicher in MB. */
  memoryUsageMb: number | null;
  /** Freier Speicher auf dem Aufnahmedatenträger in MB. */
  availableDiskSpaceMb: number | null;
  /** Momentan gerenderte FPS — KEIN Durchschnitt. */
  activeFps: number | null;
  /** Mittlere Renderzeit pro Bild in ms. */
  averageFrameRenderTimeMs: number | null;
  renderSkippedFrames: number | null;
  renderTotalFrames: number | null;
  /** Vom OBS-Plugin „skipped" genannte Ausgabebilder (nächste echte Größe zu V2 „Verluste"). */
  outputSkippedFrames: number | null;
  outputTotalFrames: number | null;
  sessionIncomingMessages: number | null;
  sessionOutgoingMessages: number | null;
}

export type ObsStatsState = "unknown" | "reading" | "available" | "failed";

export interface ObsStatsSnapshot {
  state: ObsStatsState;
  /** null, solange nichts gelesen ist bzw. nachdem die Verbindung wegging. */
  stats: ObsStreamStats | null;
  /** Erklärtext für die UI (bei Fehlern inkl. OBS-Meldung mit code/comment). */
  detail: string;
  /** ISO-Zeitpunkt der letzten Zustandsänderung. */
  checkedAt: string;
}

const NOT_CONNECTED_DETAIL =
  "OBS is not connected — the stream statistics have not been read (connect under Settings → OBS)";
const STOPPED_DETAIL = "OBS statistics polling is stopped";

function initialSnapshot(detail: string = NOT_CONNECTED_DETAIL): ObsStatsSnapshot {
  return { state: "unknown", stats: null, detail, checkedAt: new Date().toISOString() };
}

let snapshot: ObsStatsSnapshot = initialSnapshot();
const listeners = new Set<() => void>();

function emit(next: ObsStatsSnapshot): ObsStatsSnapshot {
  snapshot = next;
  for (const listener of listeners) {
    try {
      listener();
    } catch (err) {
      console.warn("[obs-stats] listener failed", err);
    }
  }
  return snapshot;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Nur endliche Zahlen gelten als geliefert — sonst null, nie eine 0-Rate. */
function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * GetStats-Antwort → Anzeige-Modell. Rein, ohne OBS-Zugriff (testbar).
 * unbekannte Schlüssel werden ignoriert, fehlende bleiben null (§07).
 */
export function parseObsStats(response: Record<string, unknown>): ObsStreamStats {
  return {
    cpuUsagePercent: finiteOrNull(response["cpuUsage"]),
    memoryUsageMb: finiteOrNull(response["memoryUsage"]),
    availableDiskSpaceMb: finiteOrNull(response["availableDiskSpace"]),
    activeFps: finiteOrNull(response["activeFps"]),
    averageFrameRenderTimeMs: finiteOrNull(response["averageFrameRenderTime"]),
    renderSkippedFrames: finiteOrNull(response["renderSkippedFrames"]),
    renderTotalFrames: finiteOrNull(response["renderTotalFrames"]),
    outputSkippedFrames: finiteOrNull(response["outputSkippedFrames"]),
    outputTotalFrames: finiteOrNull(response["outputTotalFrames"]),
    sessionIncomingMessages: finiteOrNull(response["webSocketSessionIncomingMessages"]),
    sessionOutgoingMessages: finiteOrNull(response["webSocketSessionOutgoingMessages"]),
  };
}

export interface ObsSkippedRatio {
  /** Anteil übersprungener Bilder (0..1); nur definiert, wenn OBS beide Zahlen liefert. */
  ratio: number;
  skipped: number;
  total: number;
}

/**
 * Übersprungene/gerenderte Bilder als Anteil — reine Division der gelieferten
 * Zähler. Ohne total > 0 gibt es keinen Anteil (eine Quote aus 0/0 wäre eine
 * erfundene Aussage).
 */
export function skippedRatio(
  skipped: number | null,
  total: number | null,
): ObsSkippedRatio | null {
  if (skipped === null || total === null || total <= 0 || skipped < 0) return null;
  return { ratio: Math.min(1, skipped / total), skipped, total };
}

let timer: ReturnType<typeof setInterval> | null = null;
let reading = false;

/**
 * Eine Leserin — auch wenn Intervall und UI gleichzeitig klopfen. Ein zweiter
 * paralleler GetStats-Request wäre nur Last, weil das Ergebnis ohnehin
 * derselbe Snapshot ist.
 */
async function readOnce(): Promise<ObsStatsSnapshot> {
  if (!obsClient.isConnected()) {
    // Verbindung weg → alte Werte verwerfen (§3.8 Akzeptanz 3).
    if (snapshot.state !== "unknown" || snapshot.stats !== null) {
      return emit(initialSnapshot());
    }
    return snapshot;
  }
  if (reading) return snapshot;
  reading = true;
  // "reading" NUR, wenn noch nichts Sichtbares da ist — sonst würde ein
  // Intervall die letzte gelesene Tabelle im Sekundentakt ausblenden.
  if (snapshot.state === "unknown" || snapshot.state === "failed") {
    emit({
      state: "reading",
      stats: null,
      detail: "reading GetStats",
      checkedAt: new Date().toISOString(),
    });
  }
  try {
    const response = await obsClient.request("GetStats");
    const stats = parseObsStats(response);
    return emit({
      state: "available",
      stats,
      detail: "OBS reports GetStats",
      checkedAt: new Date().toISOString(),
    });
  } catch (err) {
    // Kein alter Wert im Fehlerfall: die letzte erfolgreiche Antwort gehört
    // einem anderen Moment, und eine Vermischung wäre nicht belegbar.
    return emit({
      state: "failed",
      stats: null,
      detail: `OBS statistics could not be read — ${messageOf(err)}`,
      checkedAt: new Date().toISOString(),
    });
  } finally {
    reading = false;
  }
}

export const obsStatsService = {
  /**
   * Liest EINMAL — vom Intervall UND vom Widget bei seinem ersten Sichtbarsein
   * (sonst vergingen bis zu OBS_STATS_POLL_INTERVAL_MS, bevor der Streamer zum
   * ersten Mal Werte sähe). Bei getrenntem OBS: Zustand zurück auf "unknown".
   * Wirft nie — der Fehlerpfad steht im Snapshot, damit die UI ihn zeigen
   * kann, statt ihn zu erfinden (Muster: obsMonitoringService.ensure).
   */
  readOnce(): Promise<ObsStatsSnapshot> {
    return readOnce();
  },

  /**
   * Startet das Polling (idempotent). Das Intervall läuft nur, solange die
   * Runtime steht; stop() gehört zwingend zum Teardown, sonst sammelt jeder
   * Re-Start ein weiteres Intervall (Befund-Pattern §15 Publisher).
   */
  start(): void {
    if (timer !== null) return;
    timer = setInterval(() => {
      void readOnce();
    }, OBS_STATS_POLL_INTERVAL_MS);
    void readOnce();
  },

  /**
   * Stoppt das Polling und verwirft die Lesewerte — dieselbe Regel wie beim
   * Verbindungstod: ohne frischen Lesewert zeigt die UI nichts Behauptendes.
   * Ob ein Intervall läuft, ist ausschließlich über sein Verhalten prüfbar
   * (kein Request nach stop()), nicht über eine Diagnostik-Funktion.
   */
  stop(): void {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    emit(initialSnapshot(STOPPED_DETAIL));
  },
};

/** Snapshot für useSyncExternalStore — Referenz bleibt stabil bis zur nächsten Änderung. */
export function getObsStatsSnapshot(): ObsStatsSnapshot {
  return snapshot;
}

export function subscribeObsStats(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
