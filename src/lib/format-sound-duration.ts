/** Dauer für Soundboard-Pads: unter einer Minute „4 Sek.“, danach „1:12 Min.“; unter einer Sekunde „< 1 Sek.“. */

type Translate = (key: string, params?: Record<string, string | number>) => string;

export function formatSoundDuration(durationMs: number, t: Translate): string {
  const totalSeconds = Math.round(durationMs / 1000);
  if (totalSeconds < 1) return t("dashboard.soundboard.durationLessThanSecond");
  if (totalSeconds < 60) return t("dashboard.soundboard.durationSeconds", { n: totalSeconds });
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return t("dashboard.soundboard.durationMinutes", { time: `${minutes}:${seconds}` });
}
