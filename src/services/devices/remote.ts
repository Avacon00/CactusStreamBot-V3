/**
 * Handy-Fernsteuerung, App-Seite: Befehle an den Rust-Listener und die Brücke für Anfragen vom Handy.
 *
 * Die Einstellungen (`devices.remote.*`) sind hier die letzte Instanz: auch wenn der Listener eine Anfrage
 * durchlässt, führt die App nur aus, was jetzt freigegeben ist, und nie etwas anderes als Sound, Clip und Marker.
 */

import { listen } from "@tauri-apps/api/event";
import { ipc } from "@/services/ipc";
import { settingsRepo } from "@/services/database/repositories/settings";
import { soundsRepo } from "@/services/database/repositories/sounds";
import { describeDeckError, executeDeckRequest, type DeckRequest } from "./deck";

export interface RemoteStatus {
  running: boolean;
  address: string | null;
  url: string | null;
  sound: boolean;
  clipMarker: boolean;
  sessions: number;
  codeActive: boolean;
}
export interface RemotePairing { code: string; url: string; expiresAtMs: number }
export interface RemoteSession { id: string; ip: string; ageSecs: number; idleSecs: number }
export interface RemoteLogEntry { atMs: number; kind: string; detail: string; ip: string }

export const remoteService = {
  status: () => ipc<RemoteStatus>("remote_status"),
  detectIp: () => ipc<string | null>("remote_detect_ip"),
  start: (bindHost: string, sound: boolean, clipMarker: boolean) => ipc<RemoteStatus>("remote_start", { bindHost, sound, clipMarker }),
  stop: () => ipc<RemoteStatus>("remote_stop"),
  setPermissions: (sound: boolean, clipMarker: boolean) => ipc<RemoteStatus>("remote_set_permissions", { sound, clipMarker }),
  pairing: () => ipc<RemotePairing>("remote_pairing_start"),
  sessions: () => ipc<RemoteSession[]>("remote_sessions"),
  revoke: (id?: string) => ipc<number>("remote_revoke", { id: id ?? null }),
  log: () => ipc<RemoteLogEntry[]>("remote_log"),
};

/** Gleiche Regel wie im Listener: nur private IPv4-Adressen des Heimnetzes (und Tailscale/CGNAT). */
export function isAllowedRemoteHost(value: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value.trim());
  if (!match) return false;
  const o = match.slice(1).map(Number);
  if (o.some((n) => n > 255)) return false;
  const [a, b] = o as [number, number, number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** Was das Handy tun darf, aus den Einstellungen gelesen. */
async function readPermissions(): Promise<{ sound: boolean; clipMarker: boolean }> {
  const all = await settingsRepo.getAll();
  return { sound: all["devices.remote.sound"] === true, clipMarker: all["devices.remote.clipMarker"] === true };
}

/** Eine Anfrage vom Handy ausführen — nur freigegebene Arten, nie Szenen, Aktionen oder Shoutouts. */
export async function handleRemoteRequest(request: DeckRequest): Promise<unknown> {
  const perms = await readPermissions();
  switch (request.action) {
    case "options":
      return {
        sounds: perms.sound ? (await soundsRepo.list()).filter((s) => s.enabled).map((s) => ({ id: s.id, name: s.name })) : [],
        clipMarker: perms.clipMarker,
      };
    case "sound":
      if (!perms.sound) throw new Error("Sounds are not enabled for the phone remote");
      return executeDeckRequest({ action: "sound", target: request.target });
    case "clip":
    case "marker":
      if (!perms.clipMarker) throw new Error("Clips and markers are not enabled for the phone remote");
      return executeDeckRequest({ action: request.action });
    default:
      throw new Error("Not allowed for the phone remote");
  }
}

export function startRemoteBridge(): Promise<() => void> {
  return listen<{ requestId: string; expiresAtMs: number; request: DeckRequest }>("remote://action", ({ payload }) => {
    void (async () => {
      let result: unknown = null;
      let error: string | null = null;
      try {
        if (Date.now() >= payload.expiresAtMs) throw new Error("Request expired");
        result = await handleRemoteRequest(payload.request);
      } catch (e) {
        error = describeDeckError(e);
      }
      await ipc("deck_action_result", { requestId: payload.requestId, result: result ?? null, error });
    })().catch((e) => console.warn("Phone remote response could not be delivered", e));
  });
}
