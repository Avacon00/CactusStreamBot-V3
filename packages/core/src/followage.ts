/**
 * Follow-Dauer als Jahre/Monate/Tage (Kalenderrechnung, UTC) für `{followage}` und `!followage`.
 * Reine Funktion; die Formulierung („2 Jahre, 3 Monate“) gehört zur Sprachschicht.
 */

export interface FollowDuration {
  years: number;
  months: number;
  days: number;
}

export function splitFollowDuration(sinceMs: number, nowMs: number): FollowDuration | null {
  if (!Number.isFinite(sinceMs) || !Number.isFinite(nowMs) || sinceMs > nowMs) return null;
  const since = new Date(sinceMs);
  const now = new Date(nowMs);
  let months =
    (now.getUTCFullYear() - since.getUTCFullYear()) * 12 + (now.getUTCMonth() - since.getUTCMonth());
  const anchor = (offsetMonths: number): number =>
    Date.UTC(
      since.getUTCFullYear(),
      since.getUTCMonth() + offsetMonths,
      since.getUTCDate(),
      since.getUTCHours(),
      since.getUTCMinutes(),
      since.getUTCSeconds(),
    );
  // Der letzte unvollständige Monat zählt nicht mit.
  if (anchor(months) > nowMs) months -= 1;
  const days = Math.floor((nowMs - anchor(Math.max(0, months))) / 86_400_000);
  return { years: Math.floor(months / 12), months: months % 12, days };
}
