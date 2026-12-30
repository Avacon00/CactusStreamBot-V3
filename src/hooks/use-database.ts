/**
 * useDatabaseBootstrap (§4.9 platform): DB-Warmup EINMAL beim App-Start.
 * - Erfolg → ready=true; alle anderen Runtime-Hooks sind dahinter gegattert
 *   (keine Repos/Settings-Lesen vor existierender Verbindung).
 * - Fehler → sichtbar (error-String; AppRuntime zeigt Alert) — kein stilles
 *   Weiterlaufen mit toter DB (§06/§08).
 * - StrictMode-Doppelmount: Boot-Promise ist Modul-Singleton; bei Fehlschlag
 *   wird er verworfen, ein Remount darf erneut versuchen.
 */

import * as React from "react";
import { securityService } from "@/services/security";
import { runAutoBackupIfDue } from "@/services/backup/auto-backup";
import { getDb, pruneExpiredDatabaseRows, readHistoryRetentionDays } from "@/services/database";
import { reportStorageFailure } from "@/services/database/storage-health";

let bootPromise: Promise<boolean> | null = null;
let bootError: string | null = null;

/**
 * Schema-Ping (Befund 11.11.): Ein erfolgreicher `Database.load()` beweist
 * NICHT, dass die Migration lief. tauri-plugin-sql nimmt die registrierten
 * Migrationen beim ersten Load aus seiner Map (`migrations.remove(&db)`) —
 * schlägt der erste Load fehl (z. B. DB gelockt) und dieser Bootstrap wiederholt
 * ihn, verbindet der Retry OHNE Migration. Die App meldete dann ready=true,
 * während jedes Repo mit „no such table" scheiterte. Lieber ein erklärbarer
 * Startfehler als eine schema-freie DB, die bereit wirkt (§06).
 */
const SCHEMA_PROBE =
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'settings' LIMIT 1";

const RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000;
let retentionTimer: ReturnType<typeof setInterval> | null = null;

async function runRetention(): Promise<void> {
  try {
    await pruneExpiredDatabaseRows(Date.now(), await readHistoryRetentionDays());
  } catch (err) {
    reportStorageFailure("maintenance.retention", err);
  }
}

// Vor der Statusabfrage abonnieren, damit ein gleichzeitiges Entsperren nicht verloren geht.
// Das Boot-Promise darf nicht auf den Dialog warten, der selbst eine bereite DB braucht.
async function scheduleStartupBackup(): Promise<void> {
  let started = false;
  const start = (): void => {
    if (started) return;
    started = true;
    unsubscribe();
    void runAutoBackupIfDue().catch((err) => reportStorageFailure("backup.auto", err));
  };
  const unsubscribe = securityService.onAvailable(start);
  try {
    const status = await securityService.status();
    if (!status.enabled || !status.locked) start();
  } catch (err) {
    if (!started) reportStorageFailure("backup.auto", err);
  }
}

function boot(): Promise<boolean> {
  if (bootPromise === null) {
    bootPromise = getDb()
      .then(async (db) => {
        const rows = await db.select<unknown[]>(SCHEMA_PROBE);
        if (!Array.isArray(rows) || rows.length === 0) {
          throw new Error(
            "database schema is missing (migration did not run) — restart the app",
          );
        }
        await runRetention();
        // Lange Streams und Dauerbetrieb: nicht nur beim Start aufräumen, sondern täglich.
        retentionTimer ??= setInterval(() => void runRetention(), RETENTION_INTERVAL_MS);
        void scheduleStartupBackup().catch((err) => reportStorageFailure("backup.auto", err));
        return true;
      })
      .catch((err: unknown) => {
        bootError = err instanceof Error ? err.message : String(err);
        bootPromise = null; // Retry nach Fehlschlag erlauben
        return false;
      });
  }
  return bootPromise;
}

export interface DatabaseBootstrap {
  ready: boolean;
  error: string | null;
}

export function useDatabaseBootstrap(): DatabaseBootstrap {
  const [ready, setReady] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    void boot().then((ok) => {
      if (cancelled) return;
      if (ok) setReady(true);
      else setError(bootError);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return { ready, error };
}
