/**
 * Async-Action-Helfer (§06):
 * - In-flight-Ergebnisse dürfen neue Verbindungen oder neue Entwürfe nicht überschreiben
 *   → Generation-Guard je Aktionsfamilie.
 * - Lesefehler dürfen nicht als leere Datenbestände gespeichert werden.
 * - Save-Fehler behalten den Draft; Erfolg erst nach Persistenzbestätigung.
 */

interface AsyncState<T> {
  data: T | null;
  loading: boolean;
  /** Letzter Fehler — bei Lesefehlern bleiben alte Daten erhalten (§06). */
  error: string | null;
}

/**
 * Generation-Guard: Jeder Aufruf von next() erhöht die Generation; Ergebnisse
 * veralteter Generationen werden verworfen (Schutz gegen verspätete Ergebnisse
 * einer alten Sitzung, §11).
 */
export function createGenerationGuard(): {
  next: () => number;
  isCurrent: (generation: number) => boolean;
} {
  let generation = 0;
  return {
    next: () => ++generation,
    isCurrent: (g) => g === generation,
  };
}

export interface RunAsyncOptions<T> {
  /** Setzt Teilzustand (loading/error/data) — typischerweise ein zustand set(). */
  set: (partial: Partial<AsyncState<T>>) => void;
  guard?: ReturnType<typeof createGenerationGuard>;
  /** Wenn true, werden bestehende Daten bei Fehler behalten (Default: true, §06). */
  keepDataOnError?: boolean;
  signal?: AbortSignal;
}

/**
 * Führt fn aus und verwaltet loading/error/data ehrlich:
 * - data wird NUR bei Erfolg gesetzt,
 * - bei Fehler bleibt data unverändert (kein "leer gespeichert"),
 * - stale Generations werden verworfen.
 */
export async function runAsync<T>(fn: () => Promise<T>, options: RunAsyncOptions<T>): Promise<T | undefined> {
  const { set, guard, keepDataOnError = true } = options;
  const generation = guard?.next();

  set({ loading: true, error: null });
  try {
    const data = await fn();
    if (guard && generation !== undefined && !guard.isCurrent(generation)) return undefined; // stale
    set({ loading: false, data, error: null });
    return data;
  } catch (err) {
    if (guard && generation !== undefined && !guard.isCurrent(generation)) return undefined; // stale
    const message = err instanceof Error ? err.message : String(err);
    set({ loading: false, error: message, ...(keepDataOnError ? {} : { data: null }) });
    return undefined;
  }
}

/**
 * Draft-Save-Muster (§06/§07): Save-Fehler behalten den Draft; Erfolgsmeldung
 * (Toast) erst nach bestätigter Persistenz — Aufrufer toastet anhand des Rückgabewerts.
 */
export async function saveDraft<T>(commit: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  try {
    const value = await commit();
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
