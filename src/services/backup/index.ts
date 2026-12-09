/**
 * backupService (§20): erstellen, listen, prüfen, wiederherstellen.
 *
 * - Die ganze Last (SHA-256-Integrität ZUERST, Tabellen-Transaktionen,
 *   Secret-Neuverschlüsselung mit dem AKTUELLEN Vault-Schlüssel,
 *   Pfad-Guard auf das Backup-Verzeichnis) liegt in Rust; der Service
 *   validiert die DTOs und reicht Fehler unverändert durch (§06).
 * - `restore` liefert den ehrlichen RestoreReport (restored/skipped/failed) —
 *   Teilerfolge sind prüfbar, kein Scheinerfolg.
 * - §10-Anzeigemetadaten (backup.dir / backup.lastCreatedAt) werden als
 *   SEKUNDÄREffekt gespiegelt: ihr Scheitern darf ein geschriebenes Backup
 *   nicht nachträglich als Fehler erscheinen lassen (die Datei ist der
 *   eigentliche Erfolg; Toast erst danach, §06).
 * - openDir läuft über appService (plugin-opener, Capability-gescopet).
 */

import type {
  BackupInfo,
  BackupOptions,
  BackupOriginStatus,
  BackupPolicy,
  BackupVerifyResult,
  RestoreReport,
  SettingsValue,
} from "@cactus/contracts";
import { appService } from "@/services/app";
import { settingsRepo } from "@/services/database";
import { reportStorageFailure } from "@/services/database/storage-health";
import { ipc } from "@/services/ipc";

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new Error(`backup DTO: "${field}" is not a string`);
  }
  return value;
}

function toInfo(raw: unknown): BackupInfo {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("backup DTO: info is not an object");
  }
  const v = raw as Record<string, unknown>;
  if (typeof v.sizeBytes !== "number" || !Number.isFinite(v.sizeBytes)) {
    throw new Error('backup DTO: "sizeBytes" is not a number');
  }
  return {
    path: requireString(v.path, "path"),
    createdAt: requireString(v.createdAt, "createdAt"),
    sha256: requireString(v.sha256, "sha256"),
    sizeBytes: v.sizeBytes,
    version: requireString(v.version, "version"),
    ...(typeof v.includeSecrets === "boolean" ? { includeSecrets: v.includeSecrets } : {}),
  };
}

function toStringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`backup DTO: "${field}" is not a list`);
  }
  return value.map((entry) => (typeof entry === "string" ? entry : String(entry)));
}

/**
 * Herkunftsstatus (Befund 13.11.) strikt validieren — ein unbekannter Wert ist
 * ein DTO-Fehler, kein stiller Default. Rust liefert immer einen der vier Werte.
 */
function toOrigin(value: unknown): BackupOriginStatus {
  if (value === "verified" || value === "invalid" || value === "absent" || value === "legacy") {
    return value;
  }
  throw new Error(`backup DTO: "origin" is not a known status (${String(value)})`);
}

function toVerify(raw: unknown): BackupVerifyResult {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("backup DTO: verify result is not an object");
  }
  const v = raw as Record<string, unknown>;
  return {
    ok: v.ok === true,
    sha256: requireString(v.sha256, "sha256"),
    errors: toStringList(v.errors, "errors"),
    origin: toOrigin(v.origin),
  };
}

function toReport(raw: unknown): RestoreReport {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("backup DTO: restore report is not an object");
  }
  const v = raw as Record<string, unknown>;
  return {
    restored: toStringList(v.restored, "restored"),
    skipped: toStringList(v.skipped, "skipped"),
    failed: toStringList(v.failed, "failed"),
    origin: toOrigin(v.origin),
  };
}

/** Verzeichnisanteil eines Dateipfads (Windows + POSIX-Trenner). */
function dirOf(path: string): string | null {
  const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return idx > 0 ? path.slice(0, idx) : null;
}

async function mirrorMeta(info: BackupInfo): Promise<void> {
  try {
    const entries: Array<[string, SettingsValue]> = [["backup.lastCreatedAt", info.createdAt]];
    const dir = dirOf(info.path);
    if (dir) entries.push(["backup.dir", dir]);
    await settingsRepo.setMany(entries);
  } catch (err) {
    reportStorageFailure("settings.backupMeta", err);
  }
}

export const backupService = {
  async create(options: BackupOptions): Promise<BackupInfo> {
    const info = toInfo(
      await ipc<unknown>("backup_create", {
        options: {
          includeSecrets: options.includeSecrets === true,
          // Leeres Passwort weglassen — Rust fordert es für Secrets explizit
          // an (backup-password-required) statt still ohne zu exportieren.
          ...(options.password !== undefined && options.password !== ""
            ? { password: options.password }
            : {}),
        },
      }),
    );
    await mirrorMeta(info);
    return info;
  },

  async list(): Promise<BackupInfo[]> {
    const raw = await ipc<unknown>("backup_list");
    if (!Array.isArray(raw)) {
      throw new Error("backup_list returned no list");
    }
    const list = raw.map(toInfo);
    // backup.dir nachziehen, falls der Key noch leer ist (ehrlicher Pfad aus
    // Rust statt Ratework) — Sekundäreffekt, Fehler nur warnen.
    const first = list[0];
    if (first) {
      try {
        const all = await settingsRepo.getAll();
        if (typeof all["backup.dir"] !== "string") {
          const dir = dirOf(first.path);
          if (dir) await settingsRepo.set("backup.dir", dir);
        }
      } catch (err) {
        reportStorageFailure("settings.backup.dir", err);
      }
    }
    return list;
  },

  verify(path: string): Promise<BackupVerifyResult> {
    return ipc<unknown>("backup_verify", { path }).then(toVerify);
  },

  async restore(
    path: string,
    options: { policy: BackupPolicy; password?: string },
  ): Promise<RestoreReport> {
    if (options.policy !== "preserve" && options.policy !== "replace") {
      throw new Error(
        `unknown backup policy: ${String(options.policy)} (expected preserve|replace)`,
      );
    }
    return toReport(
      await ipc<unknown>("backup_restore", {
        args: {
          path,
          policy: options.policy,
          ...(options.password !== undefined && options.password !== ""
            ? { password: options.password }
            : {}),
        },
      }),
    );
  },

  /** Löscht EINE Sicherung (Rust prüft Ordner und Dateiname). Nur für die Rotation der Wochen-Backups. */
  async delete(path: string): Promise<void> {
    await ipc<unknown>("backup_delete", { path });
  },

  /** Öffnet das Backup-Verzeichnis im Dateimanager des Systems. */
  openDir(): Promise<void> {
    return appService.openPath("backup");
  },
};
