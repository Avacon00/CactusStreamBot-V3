/**
 * Formatierung (§08): DE/EN-Helfer, Intl-basiert, Locale immer als Parameter —
 * reine Funktionen, keine globale Konfiguration.
 */

export type FormatLang = "de" | "en";

/** Kompakte Dauer, z. B. "1h 02m" / "3m 04s" / "45s". */
export function formatDuration(ms: number, lang: FormatLang): string {
  if (!Number.isFinite(ms) || ms < 0) return "–";
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const pad = (n: number): string => String(n).padStart(2, "0");
  if (hours > 0) {
    const hourLabel = lang === "de" ? "h" : "h";
    const minLabel = lang === "de" ? "m" : "m";
    return `${hours}${hourLabel} ${pad(minutes)}${minLabel}`;
  }
  if (minutes > 0) return `${minutes}m ${pad(seconds)}s`;
  return `${seconds}s`;
}

/** Tausender-gruppierte Zahl (de: 1.234 / en: 1,234). */
export function formatNumber(value: number, lang: FormatLang): string {
  return new Intl.NumberFormat(lang === "de" ? "de-DE" : "en-US").format(value);
}

/** Uhrzeit aus Epoch-ms. */
export function formatClockTime(ms: number, lang: FormatLang): string {
  return new Intl.DateTimeFormat(lang === "de" ? "de-DE" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ms));
}

/** Datum + Uhrzeit für Logs/Recap. */
export function formatDateTime(ms: number, lang: FormatLang): string {
  return new Intl.DateTimeFormat(lang === "de" ? "de-DE" : "en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(ms));
}

/**
 * Layout-Schutz (§08): lange IDs/URLs dürfen das Layout nicht sprengen —
 * UI nutzt truncateText für Anzeigewerte (vollständiger Wert bleibt im Tooltip).
 */
export function truncateText(text: string, maxChars: number, suffix = "…"): string {
  if (text.length <= maxChars) return text;
  const keep = Math.max(0, maxChars - suffix.length);
  return text.slice(0, keep) + suffix;
}

/** Prozentdarstellung mit fester Dezimalzahl (de: Komma). */
export function formatPercent(ratio: number, lang: FormatLang, fractionDigits = 0): string {
  return new Intl.NumberFormat(lang === "de" ? "de-DE" : "en-US", {
    style: "percent",
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(ratio);
}
