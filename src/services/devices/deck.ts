import { listen } from "@tauri-apps/api/event";
import { ipc } from "@/services/ipc";
import { twitchApi } from "@/services/twitch/api";
import { obsClient } from "@/services/obs/client";
import { actionsRepo } from "@/services/database/repositories/actions";
import { soundsRepo } from "@/services/database/repositories/sounds";
import { runActionFromKey } from "@/hooks/use-actions";
import { settingsRepo } from "@/services/database/repositories/settings";
import { soundboardService } from "@/services/soundboard";

export interface DeckStatus { paired: boolean; connected: boolean; /** Sekunden seit dem letzten Lebenszeichen des Plugins; null = nie / nicht gekoppelt. */ lastSeenSecs?: number | null }
export interface DeckRequest { action: string; target?: string }
export const deckService = {
  status: () => ipc<DeckStatus>("deck_status"),
  pair: () => ipc<{ code: string; expiresAtMs: number }>("deck_pairing_start"),
  unpair: () => ipc<void>("deck_unpair"),
};
export async function executeDeckRequest(request: DeckRequest): Promise<unknown> {
  switch(request.action) {
    case "clip": return twitchApi.createClip();
    case "marker": return twitchApi.createStreamMarker(request.target);
    case "shoutout": return twitchApi.sendShoutout(request.target!);
    case "scene": return obsClient.setCurrentScene(request.target!);
    case "sound": {
      const sound = await soundsRepo.get(request.target!);
      if(!sound?.enabled) throw new Error("Sound is missing or disabled");
      // Acknowledge actual playback start, not the end of a possibly long sound.
      return new Promise<void>((resolve, reject) => { void soundboardService.play(sound, resolve).then(() => reject(new Error("Sound ended without playback confirmation")), reject); });
    }
    case "action": {
      const result = await runActionFromKey(request.target!);
      if (result.status === "failed") throw new Error(result.steps.find((s) => !s.ok)?.detail ?? "Action failed");
      return { status: result.status, steps: result.steps.length };
    }
    case "options": return { actions: (await actionsRepo.list()).map(a => ({ id: a.id, name: a.name })), sounds: (await soundsRepo.list()).filter(s => s.enabled).map(s => ({ id: s.id, name: s.name })), scenes: obsClient.isConnected() ? (await obsClient.listScenes()).scenes : [], obsConnected: obsClient.isConnected() };
    default: throw new Error("Unknown deck action");
  }
}
/** Turns known provider failures into text a key press can show; everything else stays verbatim. */
export function describeDeckError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("BROADCASTER_NOT_LIVE")) return "Twitch: Der Kanal ist offline. Clips und Marker gehen nur während eines Streams.";
  return message;
}
export function startDeckBridge(): Promise<() => void> {
  return listen<{ requestId: string; expiresAtMs: number; request: DeckRequest }>("deck://action", ({ payload }) => {
    void (async () => {
      let result: unknown = null; let error: string | null = null;
      try {
        if(Date.now() >= payload.expiresAtMs) throw new Error("Deck request expired");
        if((await settingsRepo.getAll())["devices.deck.enabled"] !== true) throw new Error("Stream Deck integration is disabled");
        result = await executeDeckRequest(payload.request);
      } catch(e) { error = describeDeckError(e); }
      await ipc("deck_action_result", { requestId: payload.requestId, result: result ?? null, error });
    })().catch(e => console.warn("Stream Deck response could not be delivered", e));
  });
}
