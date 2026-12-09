/**
 * Lädt die Seiten-Chunks im Leerlauf nach dem Start vor.
 *
 * Jede Seite ist `React.lazy`: ihr Code wird erst beim ersten Klick geladen. Im Entwicklungsmodus
 * muss der Dev-Server dafür die Seite samt Abhängigkeiten erst übersetzen (~1 s), und auch im
 * gebauten Programm kostet der erste Besuch einen Ladeschritt. Der zweite Besuch ist sofort da,
 * weil das Modul dann im Speicher liegt. Vorladen verschiebt diese Wartezeit hinter den Start,
 * wo sie niemand bemerkt. Es lädt nur Code, es führt keine Seite aus und fragt keine Daten ab.
 */

type Loader = () => Promise<unknown>;

const idle = (run: () => void): void => {
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  if (ric) ric(run, { timeout: 2000 });
  else setTimeout(run, 50);
};

/**
 * Lädt die Loader nacheinander, jeweils erst wenn der Browser Leerlauf hat, damit das Vorladen
 * nie mit dem Rendern der aktuellen Seite konkurriert. Fehler beim Vorladen sind harmlos: der
 * echte Klick lädt die Seite dann ganz normal und zeigt dort einen etwaigen Fehler.
 * Rückgabe: Funktion zum Abbrechen.
 */
export function preloadPages(loaders: readonly Loader[], startDelayMs = 1500): () => void {
  let cancelled = false;
  let index = 0;
  const next = (): void => {
    if (cancelled || index >= loaders.length) return;
    const load = loaders[index++]!;
    void Promise.resolve()
      .then(load)
      .catch(() => undefined)
      .then(() => idle(next));
  };
  const timer = setTimeout(() => idle(next), startDelayMs);
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}
