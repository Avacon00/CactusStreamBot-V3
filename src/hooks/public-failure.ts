/**
 * Öffentliche Chat-Antworten auf gescheiterte Befehle (Audit N1). Fehlertexte von Twitch, OBS oder aus der App können
 * Interna enthalten und gehen deshalb nie in den Chat: Er bekommt nur eine Kennung aus dieser Liste, zu der
 * runtime-strings.ts einen eigenen Satz hat. Den genauen Grund sieht die Streamerin als Hinweis.
 */

import { ObsNotConnected, ReplaySaveBlocked } from "@/services/obs/replay-buffer";
import { TwitchApiError } from "@/services/twitch/api-error";

export type PublicFailure =
  | "general"
  | "rate-limit"
  | "offline"
  | "marker-unavailable"
  | "raid-pending"
  | "no-raid"
  | "obs-offline"
  | "replay-busy"
  | "replay-cooldown";

export type ChatActionCommand = "clip" | "marker" | "replay" | "raid" | "unraid";

/** HTTP-Status, deren Bedeutung je Befehl feststeht (Twitch-Referenz). */
const BY_STATUS: Partial<Record<ChatActionCommand, Partial<Record<number, PublicFailure>>>> = {
  clip: { 404: "offline" },
  marker: { 404: "marker-unavailable" },
  raid: { 409: "raid-pending" },
  unraid: { 404: "no-raid" },
};

export function publicFailureOf(command: ChatActionCommand, err: unknown): PublicFailure {
  if (err instanceof ObsNotConnected) return "obs-offline";
  if (err instanceof ReplaySaveBlocked) {
    if (err.reason === "busy") return "replay-busy";
    if (err.reason === "cooldown") return "replay-cooldown";
  }
  if (err instanceof TwitchApiError) {
    if (err.status === 429) return "rate-limit";
    return BY_STATUS[command]?.[err.status] ?? "general";
  }
  return "general";
}
