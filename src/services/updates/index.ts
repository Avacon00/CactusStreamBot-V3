import { obsClient } from "@/services/obs/client";
import { useLiveStreamStore } from "@/stores/useLiveStreamStore";
import { isAnyUnsavedDirty } from "@/stores/useUnsavedStore";
import { listen } from "@tauri-apps/api/event";
import { ipc } from "@/services/ipc";

export interface UpdateStatus {
  /** false = in diesem Build ist kein Updater-Schlüssel eingetragen. */
  configured: boolean;
  /** false = z. B. ein .deb-Paket: es kann sich nicht selbst ersetzen. */
  canSelfInstall: boolean;
  /** Portabler Ordner ohne Installer. Der Windows-Helfer übernimmt den Neustart. */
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

export type UpdateErrorKind = "not-configured" | "no-release" | "network" | "signature" | "not-installable" | "none-pending" | "busy" | "other";

const KINDS: readonly UpdateErrorKind[] = ["not-configured", "no-release", "network", "signature", "not-installable", "none-pending", "busy"];

/** Die Fehlerart steht in der Meldung als `update-<art>:` (Rust: `updates.rs`). Alles andere ist „other“. */
export function updateErrorKind(error: unknown): UpdateErrorKind {
  const message = error instanceof Error ? error.message : String(error);
  const match = /update-([a-z-]+):/.exec(message);
  const kind = match?.[1];
  return (KINDS as readonly string[]).includes(kind ?? "") ? (kind as UpdateErrorKind) : "other";
}

export const UPDATES_PUBLISHED = true;

export function preference(key: string, fallback = ""): string {
  try { return localStorage.getItem("updates." + key) ?? fallback; } catch { return fallback; }
}
export function remember(key: string, value: string): void {
  localStorage.setItem("updates." + key, value);
}

async function ensureIdle(): Promise<void> {
  if (obsClient.isConnected()) {
    const status = await obsClient.request("GetStreamStatus").catch(() => null);
    if (status?.outputActive !== false) throw new Error("update-busy: OBS");
  }
  if (useLiveStreamStore.getState().live || isAnyUnsavedDirty()) throw new Error("update-busy: live or unsaved");
}

/** Seite mit den Veröffentlichungen, für Installationen, die sich nicht selbst aktualisieren können. */
export const RELEASES_URL = "https://github.com/Avacon00/CactusStreamBot-V3/releases";

export const updatesService = {
  status: () => ipc<UpdateStatus>("update_status"),
  /** null = schon aktuell. */
  check: (alpha: boolean) => ipc<UpdateInfo | null>("update_check", { alpha }),
  install: async (version: string) => {
    await ensureIdle();
    await ipc<void>("update_install", { version, apply: false });
    try { await ensureIdle(); } catch (error) {
      await ipc<void>("update_install", { version, apply: true, discard: true });
      throw error;
    }
    await ipc<void>("update_install", { version, apply: true });
  },
  restart: () => ipc<void>("app_restart"),
  onProgress: (handler: (progress: UpdateProgress) => void): Promise<() => void> =>
    listen<UpdateProgress>("update://progress", ({ payload }) => handler(payload)),
};
