/**
 * Sichtbarkeit für fehlgeschlagene Sekundär-Schreibvorgänge (§06, Befund 11.11.).
 *
 * Mehrere Pfade behandeln DB-Fehler bewusst als nicht-tödlich (TTS-Historie,
 * Recap-Events, channelId-Nachpersistenz, Backup-Anzeigedaten) und loggen sie
 * per `console.warn`. Für den Nutzer waren sie damit unsichtbar, und
 * wiederholter Datenverlust (volle Platte, gelockte DB, defekte Migration) fiel
 * nie auf. Dieses Modul zählt die Verluste, hält die letzten Einträge vor und
 * macht sie abonnierbar — eine Diagnostics-Anzeige kann sie direkt ausgeben.
 *
 * Bewusst KEIN Wurf: ein Sekundärpfad darf die Primäraktion (Sprache, Alert,
 * Verbindungsaufbau) nie abbrechen.
 */

interface StorageFailure {
  atMs: number;
  /** Wo der Verlust passierte, z. B. "tts_history.insert". */
  scope: string;
  message: string;
}

export interface StorageHealthSnapshot {
  /** Gesamtzahl seit App-Start (nicht nur die vorgehaltenen Einträge). */
  total: number;
  /** Die letzten Einträge, neueste zuletzt. */
  recent: readonly StorageFailure[];
}

/** Obergrenze des Ringpuffers — Diagnostik darf nicht unbegrenzt wachsen. */
const MAX_ENTRIES = 50;

const failures: StorageFailure[] = [];
let total = 0;
const listeners = new Set<(snapshot: StorageHealthSnapshot) => void>();

function snapshot(): StorageHealthSnapshot {
  return { total, recent: [...failures] };
}

function notify(): void {
  const snap = snapshot();
  for (const listener of listeners) {
    try {
      listener(snap);
    } catch (err) {
      console.warn("[storage] health listener failed:", err);
    }
  }
}

/**
 * Einen verlorenen Schreibvorgang melden. `scope` benennt die Stelle
 * (Tabelle.Operation), `err` die Ursache — beides ohne Secret-/Token-Material,
 * die Meldungen können in einer UI angezeigt werden (§10).
 */
export function reportStorageFailure(scope: string, err: unknown): void {
  total += 1;
  failures.push({
    atMs: Date.now(),
    scope,
    message: err instanceof Error ? err.message : String(err),
  });
  while (failures.length > MAX_ENTRIES) failures.shift();
  console.warn("%s", `[storage] ${scope}: write failed —`, err instanceof Error ? err.message : String(err));
  notify();
}

export function getStorageHealth(): StorageHealthSnapshot {
  return snapshot();
}

/** Abo mit SOFORTIGEM Snapshot; Rückgabe = Unsubscribe. */
export function subscribeStorageHealth(
  listener: (snapshot: StorageHealthSnapshot) => void,
): () => void {
  listeners.add(listener);
  try {
    listener(snapshot());
  } catch (err) {
    // Derselbe Schutz wie in notify(): ein werfender Abonnent darf den
    // Aufrufer von subscribe nicht umwerfen (sonst wäre das Abo selbst ein
    // Fehlerpfad in der Komponente, die nur anzeigen will).
    console.warn("[storage] health listener failed:", err);
  }
  return () => {
    listeners.delete(listener);
  };
}
