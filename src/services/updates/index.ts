/**
 * Update-Prüfung (App-Seite): dünner Dienst um die Rust-Befehle `update_*`. Es gibt nur zwei Schritte:
 * auf Klick prüfen und nach ausdrücklicher Bestätigung installieren; nie automatisch, nie still.
 */

import { listen } from "@tauri-apps/api/event";
import { ipc } from "@/services/ipc";

export interface UpdateStatus {
  /** false = in diesem Build ist kein Updater-Schlüssel eingetragen. */
  configured: boolean;
  /** false = z. B. ein .deb-Paket: es kann sich nicht selbst ersetzen. */
  canSelfInstall: boolean;
  /** Portabler Ordner ohne Installer: neue Version von Hand darüber entpacken. */
  portable?: boolean;
  currentVersion: string;
}
export interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes: string | null;
  published: string | null;
}
export interface UpdateProgress {
  downloaded: number;
  total: number | null;
}

export type UpdateErrorKind = "not-configured" | "no-release" | "network" | "signature" | "not-installable" | "none-pending" | "other";

const KINDS: readonly UpdateErrorKind[] = ["not-configured", "no-release", "network", "signature", "not-installable", "none-pending"];

/** Die Fehlerart steht in der Meldung als `update-<art>:` (Rust: `updates.rs`). Alles andere ist „other“. */
export function updateErrorKind(error: unknown): UpdateErrorKind {
  const message = error instanceof Error ? error.message : String(error);
  const match = /update-([a-z-]+):/.exec(message);
  const kind = match?.[1];
  return (KINDS as readonly string[]).includes(kind ?? "") ? (kind as UpdateErrorKind) : "other";
}

/**
 * Gibt es veröffentlichte Releases, aus denen der Updater lesen kann? Solange `CactusStreamBot-V3` privat ist
 * und kein Release mit `latest.json` hat, findet die Prüfung nie etwas; die Update-Karte bleibt dann
 * ausgeblendet. Auf `true` setzen, sobald das erste signierte Release öffentlich erreichbar ist.
 */
export const UPDATES_PUBLISHED = false;

/** Seite mit den Veröffentlichungen, für Installationen, die sich nicht selbst aktualisieren können. */
export const RELEASES_URL = "https://github.com/Avacon00/CactusStreamBot-V3/releases";

export const updatesService = {
  status: () => ipc<UpdateStatus>("update_status"),
  /** null = schon aktuell. */
  check: () => ipc<UpdateInfo | null>("update_check"),
  install: () => ipc<void>("update_install"),
  restart: () => ipc<void>("app_restart"),
  onProgress: (handler: (progress: UpdateProgress) => void): Promise<() => void> =>
    listen<UpdateProgress>("update://progress", ({ payload }) => handler(payload)),
};
