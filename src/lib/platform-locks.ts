/**
 * Plattformen, die vorerst gesperrt sind („Kommt später“). Der Fokus liegt zunächst
 * auf Twitch. Zum Freischalten den Eintrag entfernen.
 * - youtube: Ersteinrichtung, Konten, Seitenleiste und Dashboard.
 * OBS ist seit der Alpha freigeschaltet (Ersteinrichtung, Einstellungen, Dashboard).
 */
const LOCKED: readonly string[] = ["youtube"];

export function isPlatformLocked(platform: string): boolean {
  return LOCKED.includes(platform);
}
