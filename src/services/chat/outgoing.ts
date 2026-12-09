/**
 * Schutz für ausgehende Bot-Nachrichten.
 *
 * Der Bot schreibt mit dem Konto der Streamerin. Beginnt eine Zeile mit „/“ oder „.“, führt Twitch sie
 * als Chat-Befehl aus (/ban, /timeout, /raid, /clear …). Wenn Text von Zuschauern (Befehlsargumente,
 * Songtitel, Marker-Beschreibung) am Zeilenanfang landet, könnte ein Zuschauer so Befehle auslösen.
 * Wir entfernen deshalb führende Befehlszeichen. Einzige Ausnahme: „/me “ (Aktionstext) bleibt.
 */
const ME_PREFIX = /^\/me(\s|$)/i;

export function neutralizeCommandPrefix(text: string): string {
  const trimmed = text.replace(/^\s+/, "");
  if (ME_PREFIX.test(trimmed)) return trimmed;
  return trimmed.replace(/^[/.\\]+\s*/, "");
}

/** Gültiger Twitch-Anmeldename (4–25 Zeichen sind üblich, kürzere Altkonten existieren). */
const TWITCH_LOGIN = /^[A-Za-z0-9_]{1,25}$/;

export function isTwitchLogin(value: string): boolean {
  return TWITCH_LOGIN.test(value);
}

/** Serialisiert asynchrone Abläufe je Schlüssel (z. B. je Zuschauer), ohne Schlüssel-Leck. */
export function createKeyedLock(): <T>(key: string, task: () => Promise<T>) => Promise<T> {
  const tails = new Map<string, Promise<unknown>>();
  return async function run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = tails.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(task);
    const tail = current.catch(() => undefined);
    tails.set(key, tail);
    try {
      return await current;
    } finally {
      if (tails.get(key) === tail) tails.delete(key);
    }
  };
}
