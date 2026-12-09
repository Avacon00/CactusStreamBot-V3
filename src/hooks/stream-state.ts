/**
 * Geteilter Live-Zustand des Streams (Hooks-Schicht).
 * Kleines eigenes Modul, damit use-twitch (Setzer) und use-commands (Leser)
 * sich NICHT gegenseitig importieren (kein Zyklus).
 *
 * Quelle der Wahrheit: beobachtete EventSub-Ereignisse (stream.online/offline)
 * PLUS einmaliger Helix-Check (streams?user_id) nach API-Verbindung — sonst
 * bliebe ein mitten im Stream gestartetes App-Fenster fälschlich „offline"
 * (Timer mit timerOnlyWhenLive würden nie feuern). started_at aus Helix setzt
 * den Uptime-Start ehrlich zurückdatiert.
 */

import { useLiveStreamStore } from "@/stores/useLiveStreamStore";

export function setStreamLive(isLive: boolean, startedAtMs?: number): void {
  if (!isLive) {
    useLiveStreamStore.getState().setStreamStatus(false, null);
    return;
  }
  const resolvedStart = startedAtMs !== undefined && Number.isFinite(startedAtMs) ? startedAtMs : Date.now();
  useLiveStreamStore.getState().setStreamStatus(true, resolvedStart);
}

export function isStreamLive(): boolean {
  return useLiveStreamStore.getState().live;
}

/** Laufzeit in ms — null wenn nicht live oder Start unbekannt. */
export function streamUptimeMs(): number | null {
  const { live, startedAtMs } = useLiveStreamStore.getState();
  if (!live || startedAtMs === null) return null;
  return Date.now() - startedAtMs;
}
