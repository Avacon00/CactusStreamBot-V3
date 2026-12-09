/**
 * Schreibt in eine Map und wirft den ältesten Eintrag weg, wenn die Obergrenze erreicht ist.
 * Für Merker, die mit der Zahl der Zuschauer wachsen würden (Cooldowns, Erstsichtung), damit ein
 * Dauerstream oder ein Spam-Angriff mit vielen Namen den Speicher nicht unbegrenzt füllt.
 */
export function setBounded<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  if (map.has(key)) {
    map.delete(key); // neu einsortieren: zuletzt gesehen = jüngster Eintrag
  } else if (map.size >= maxEntries) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
  map.set(key, value);
}
