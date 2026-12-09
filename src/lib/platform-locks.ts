/**
 * Plattformen, die vorerst gesperrt sind („Kommt später“). Der Fokus liegt zunächst
 * auf Twitch. Zum Freischalten den Eintrag entfernen.
 * - youtube: Ersteinrichtung, Konten, Seitenleiste und Dashboard.
 * - obs: nur Ersteinrichtung; die OBS-Einstellungen bleiben nutzbar.
 */
const LOCKED: readonly string[] = ["obs", "youtube"];

export function isPlatformLocked(platform: string): boolean {
  return LOCKED.includes(platform);
}
