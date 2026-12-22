/**
 * Automatische Wochen-Backups (Prototyp: „Automatische wöchentliche Backups“, „Lokale
 * Wiederherstellungspunkte (n / 5)“).
 *
 * - Einstellung `backup.autoWeekly`, standardmäßig aus.
 * - Läuft beim App-Start: Gibt es keine Sicherung (egal ob automatisch oder manuell) aus den letzten sieben
 *   Tagen, die die Prüfung besteht, wird eine neue angelegt — OHNE Zugangsdaten (kein Passwort nötig, nichts
 *   Geheimes in der Datei). Eine beschädigte Datei zählt nicht und bleibt zur Diagnose liegen.
 * - Rotation: Es bleiben die fünf neuesten geprüften automatischen Sicherungen. Gelöscht werden nur Dateien, die
 *   dieser Dienst selbst angelegt und unter `backup.autoPaths` vermerkt hat; manuelle Sicherungen werden
 *   nie angefasst. Rust prüft beim Löschen zusätzlich Ordner und Dateiname.
 * - Schlägt nur die Rotation fehl, bleibt die frische Sicherung bestehen und der Fehler wird gemeldet.
 */

import { reportStorageFailure } from "@/services/database/storage-health";
import { settingsRepo } from "@/services/database/repositories/settings";
import { backupService } from "./index";

const DAY_MS = 24 * 60 * 60 * 1000;
export const AUTO_BACKUP_INTERVAL_MS = 7 * DAY_MS;
export const AUTO_BACKUP_KEEP = 5;

export type AutoBackupOutcome = "off" | "not-due" | "created";

function storedPaths(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

export async function runAutoBackupIfDue(now: number = Date.now()): Promise<AutoBackupOutcome> {
  const settings = await settingsRepo.getAll();
  if (settings["backup.autoWeekly"] !== true) return "off";

  const existing = await backupService.list();
  for (const info of existing) {
    const at = Date.parse(info.createdAt);
    // Ein Zeitstempel in der Zukunft (Uhr war falsch gestellt) darf die Sicherung nicht für Wochen sperren.
    if (!Number.isFinite(at) || at > now || now - at >= AUTO_BACKUP_INTERVAL_MS) continue;
    if ((await backupService.verify(info.path)).ok) return "not-due";
  }

  const created = await backupService.create({ includeSecrets: false });

  try {
    const known = new Set(existing.map((info) => info.path));
    const createdAtByPath = new Map(existing.map((info) => [info.path, Date.parse(info.createdAt)] as const));
    createdAtByPath.set(created.path, Date.parse(created.createdAt));
    known.add(created.path);
    // Nur Pfade, die es noch gibt; vom Nutzer gelöschte Sicherungen fallen aus der Liste.
    const mine = [...new Set([...storedPaths(settings["backup.autoPaths"]), created.path])].filter((path) => known.has(path));
    // NaN im Sortiervergleich kann sogar die frische Datei ans Ende schieben.
    // Sie kommt immer zuerst, Dateien ohne gültiges Datum bleiben separat erhalten.
    const rank = (path: string) => {
      if (path === created.path) return Number.MAX_SAFE_INTEGER;
      const at = createdAtByPath.get(path);
      return at !== undefined && Number.isFinite(at) ? at : Number.MIN_SAFE_INTEGER;
    };
    mine.sort((a, b) => rank(b) - rank(a));
    // Erst alle Kandidaten prüfen, dann löschen. Eine beschädigte Datei bleibt
    // zur Diagnose erhalten und belegt keinen der fünf Wiederherstellungsplätze.
    const stale = new Set<string>();
    if (mine.length > AUTO_BACKUP_KEEP) {
      if (!Number.isFinite(createdAtByPath.get(created.path))) throw new Error("Invalid automatic backup timestamp");
      let valid = 0;
      for (const path of mine) {
        const timestamp = createdAtByPath.get(path);
        if (timestamp === undefined || !Number.isFinite(timestamp) || (timestamp > now && path !== created.path)) continue;
        const result = await backupService.verify(path);
        if (!result.ok) {
          if (path === created.path) throw new Error("New automatic backup failed verification");
          continue;
        }
        if (++valid > AUTO_BACKUP_KEEP) stale.add(path);
      }
    }
    for (const path of stale) await backupService.delete(path);
    await settingsRepo.set("backup.autoPaths", mine.filter((path) => !stale.has(path)));
  } catch (err) {
    reportStorageFailure("backup.autoRotation", err);
    // Die frische Sicherung darf in der Liste nicht verloren gehen, sonst würde sie nie rotiert.
    try {
      const all = await settingsRepo.getAll();
      const paths = new Set(storedPaths(all["backup.autoPaths"]));
      paths.add(created.path);
      await settingsRepo.set("backup.autoPaths", [...paths]);
    } catch {
      /* Liste bleibt unvollständig; die nächste Rotation fängt nur bekannte Pfade */
    }
  }
  return "created";
}
