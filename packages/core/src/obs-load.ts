/**
 * Überlastungs-Ampel der OBS-Stream-Statistik (Redesign v3, Etappe 2).
 *
 * Maßstab sind die ECHT gelesenen übersprungenen Bilder (Render- und
 * Ausgabefaden) als Anteil an den Gesamtbildern — OBS liefert über `GetStats`
 * keine Gesamt-Systemlast. Schwellen mit dem Nutzer abgestimmt (16./17.11.2026):
 * grün unter 1 %, gelb „Hoch" ab 1 %, rot ab 5 % übersprungener Bilder. Die 20/50 %
 * des Prototyps waren eine Annahme und würden Bildverluste nie anzeigen.
 */

export const OBS_LOAD_HIGH_RATIO = 0.01;
export const OBS_LOAD_CRITICAL_RATIO = 0.05;

export type ObsLoadLevel = "ok" | "high" | "critical";

/**
 * Schlechtester der gelieferten Anteile (0..1). `null`, wenn OBS keinen einzigen
 * Anteil geliefert hat — dann gibt es keine Ampel, nicht „grün".
 */
export function obsLoadLevel(ratios: ReadonlyArray<number | null>): ObsLoadLevel | null {
  const known = ratios.filter((r): r is number => r !== null && Number.isFinite(r) && r >= 0);
  if (known.length === 0) return null;
  const worst = Math.max(...known);
  if (worst >= OBS_LOAD_CRITICAL_RATIO) return "critical";
  if (worst >= OBS_LOAD_HIGH_RATIO) return "high";
  return "ok";
}
