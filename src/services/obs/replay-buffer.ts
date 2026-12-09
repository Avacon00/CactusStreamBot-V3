/**
 * Lokale Clips über den OBS-Replay-Puffer (Prototyp: OBS-Abschnitt).
 *
 * - `obs.saveReplayOnClip`: bei `!clip` zusätzlich zum Twitch-Clip den Replay-Puffer speichern.
 * - `obs.replayOnClipMinRole`: wer das über `!clip` auslösen darf (Standard: Moderation). Der öffentliche
 *   Twitch-Clip und das Schreiben auf das Aufnahmelaufwerk sind getrennte Rechte (Audit H2).
 * - `obs.autoStartReplayBuffer`: den Puffer beim Verbinden und bei `!clip` starten, falls er nicht läuft.
 *
 * Jeder Save der App läuft durch `withReplaySlot`: höchstens einer gleichzeitig, aus dem Chat höchstens einer je
 * `REPLAY_CHAT_INTERVAL_MS` (über alle Zuschauer und Befehle), und nur mit `REPLAY_MIN_FREE_DISK_MB` Reserve auf
 * dem Aufnahmevolume, das OBS selbst meldet (`GetStats.availableDiskSpace`). Ohne diese Angabe wird nicht gespeichert.
 *
 * Grenzen, ehrlich ausgewiesen: Ein frisch gestarteter Puffer enthält noch nichts, dieser Clip ist dann
 * NICHT gespeichert (Ergebnis "started", nicht "saved"). Den Zielordner bestimmt OBS (Einstellungen →
 * Ausgabe → Aufnahmepfad), obs-websocket bietet dafür keinen Request. Die Tasten von OBS selbst laufen nicht
 * durch die App.
 */

import { meetsUserLevel } from "@cactus/core";
import { isUserLevel, type ChatRole, type UserLevel } from "@cactus/contracts";
import { runtimeStrings } from "@/hooks/runtime-strings";
import { settingsRepo } from "@/services/database/repositories/settings";
import { obsClient } from "./client";

/** Mindestabstand zweier aus dem Chat ausgelöster Saves, gemeinsam für alle Zuschauer und Befehle. */
export const REPLAY_CHAT_INTERVAL_MS = 60_000;
/** So viel muss auf dem Aufnahmevolume mindestens frei sein, damit die App speichert. */
export const REPLAY_MIN_FREE_DISK_MB = 5 * 1024;
export const DEFAULT_REPLAY_ON_CLIP_ROLE: UserLevel = "moderator";

/** "chat" unterliegt dem Zeitfenster, "operator" (Knöpfe der App) nur Einzellauf und Platzreserve. */
export type ReplayTrigger = "chat" | "operator";
export type ReplayBlockReason = "busy" | "cooldown" | "low-disk" | "disk-unknown";

export class ReplaySaveBlocked extends Error {
  constructor(readonly reason: ReplayBlockReason) {
    super(runtimeStrings().replayBlocked(reason));
    this.name = "ReplaySaveBlocked";
  }
}

export class ObsNotConnected extends Error {
  constructor() {
    super(runtimeStrings().obsOffline());
    this.name = "ObsNotConnected";
  }
}

export type LocalClipOutcome =
  /** Schalter aus: nichts getan. */
  | { kind: "off" }
  /** Absender darf keinen lokalen Save auslösen: nichts getan. */
  | { kind: "not-allowed" }
  /** Gerade läuft ein Save oder das Zeitfenster ist belegt: nichts getan. */
  | { kind: "limited" }
  /** Puffer lief, Replay wurde gespeichert. */
  | { kind: "saved" }
  /** Puffer lief nicht und wurde gestartet; dieser Clip ist NICHT gespeichert. */
  | { kind: "started" };

let slotBusy = false;
let lastSlotAtMs = Number.NEGATIVE_INFINITY;

export function resetReplayGuard(): void {
  slotBusy = false;
  lastSlotAtMs = Number.NEGATIVE_INFINITY;
}

/**
 * Belegt den einen Save-Platz. Prüfung und Belegung geschehen ohne `await` dazwischen, sonst kämen zwei
 * gleichzeitige Aufrufe beide durch.
 */
async function withReplaySlot<T>(trigger: ReplayTrigger, task: () => Promise<T>): Promise<T> {
  if (slotBusy) throw new ReplaySaveBlocked("busy");
  const now = Date.now();
  if (trigger === "chat" && now - lastSlotAtMs < REPLAY_CHAT_INTERVAL_MS) throw new ReplaySaveBlocked("cooldown");
  slotBusy = true;
  lastSlotAtMs = now;
  try {
    return await task();
  } finally {
    slotBusy = false;
  }
}

function requireConnection(): void {
  if (!obsClient.isConnected()) throw new ObsNotConnected();
}

async function saveWithDiskReserve(): Promise<void> {
  let free: unknown;
  try {
    free = (await obsClient.request("GetStats")).availableDiskSpace;
  } catch {
    free = undefined;
  }
  if (typeof free !== "number" || !Number.isFinite(free)) throw new ReplaySaveBlocked("disk-unknown");
  if (free < REPLAY_MIN_FREE_DISK_MB) throw new ReplaySaveBlocked("low-disk");
  await obsClient.saveReplayBuffer();
}

/** Der Weg für `!replay` und die Knöpfe der App. Wirft `ReplaySaveBlocked` oder den OBS-Fehler. */
export function saveReplayGuarded(trigger: ReplayTrigger): Promise<void> {
  return withReplaySlot(trigger, async () => {
    requireConnection();
    await saveWithDiskReserve();
  });
}

async function isReplayBufferActive(): Promise<boolean> {
  const status = await obsClient.request("GetReplayBufferStatus");
  return status.outputActive === true;
}

async function startReplayBuffer(): Promise<void> {
  await obsClient.request("StartReplayBuffer");
}

/**
 * Lokaler Clip zu `!clip`. Wirft bei jedem Fehler (OBS nicht verbunden, Puffer läuft nicht und Auto-Start aus,
 * Puffer in OBS nicht aktiviert, zu wenig Platz ...) — der Aufrufer zeigt die Meldung. Nur fehlendes Recht und
 * belegtes Zeitfenster sind stille Ergebnisse: sonst würde jeder Zuschaueraufruf eine Meldung erzeugen.
 */
export async function saveLocalClipIfEnabled(senderRoles: ChatRole[]): Promise<LocalClipOutcome> {
  const settings = await settingsRepo.getAll();
  if (settings["obs.saveReplayOnClip"] !== true) return { kind: "off" };
  const configured = settings["obs.replayOnClipMinRole"];
  const required = isUserLevel(configured) ? configured : DEFAULT_REPLAY_ON_CLIP_ROLE;
  if (!meetsUserLevel(senderRoles, required)) return { kind: "not-allowed" };
  try {
    return await withReplaySlot<LocalClipOutcome>("chat", async () => {
      requireConnection();
      if (!(await isReplayBufferActive())) {
        if (settings["obs.autoStartReplayBuffer"] === true) {
          await startReplayBuffer();
          return { kind: "started" };
        }
        throw new Error("the OBS replay buffer is not running");
      }
      await saveWithDiskReserve();
      return { kind: "saved" };
    });
  } catch (err) {
    if (err instanceof ReplaySaveBlocked && (err.reason === "busy" || err.reason === "cooldown")) {
      return { kind: "limited" };
    }
    throw err;
  }
}

/**
 * Nach dem Verbinden: Puffer starten, falls gewünscht und noch nicht aktiv. Gibt true zurück, wenn
 * gestartet wurde. Wirft bei Fehlern (z. B. Puffer in OBS nicht aktiviert).
 */
export async function autoStartReplayBufferIfEnabled(): Promise<boolean> {
  const settings = await settingsRepo.getAll();
  if (settings["obs.autoStartReplayBuffer"] !== true || !obsClient.isConnected()) return false;
  if (await isReplayBufferActive()) return false;
  await startReplayBuffer();
  return true;
}
