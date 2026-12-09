import * as React from "react";
import { isPlatformLocked } from "@/lib/platform-locks";
import { settingsRepo } from "@/services/database";
import { securityService } from "@/services/security";
import { youtubeChat } from "@/services/youtube/chat";
import { useConnectionStore } from "@/stores/useConnectionStore";

const RETRY_INTERVAL_MS = 120_000;
let startInFlight: Promise<void> | null = null;

export function requestYoutubeChatStart(afterUnlock = false): Promise<void> {
  // Gesperrt heißt auch: kein Start im Hintergrund für früher eingerichtete Konten.
  if (isPlatformLocked("youtube")) return Promise.resolve();
  if (startInFlight) return startInFlight;
  if (youtubeChat.isRunning() || youtubeChat.wasManuallyStopped()) return Promise.resolve();
  const { state } = useConnectionStore.getState().youtube.chat;
  if (state === "error" && !(afterUnlock && youtubeChat.isWaitingForVault())) return Promise.resolve();
  const start = (async () => {
    try {
      const all = await settingsRepo.getAll();
      if (all["youtube.enabled"] !== true || youtubeChat.isRunning() || youtubeChat.wasManuallyStopped()) return;
      await youtubeChat.start();
    } catch (err) {
      console.debug("[youtube] chat start:", err instanceof Error ? err.message : String(err));
    }
  })();
  startInFlight = start.finally(() => { startInFlight = null; });
  return startInFlight;
}

async function retryTick(): Promise<void> {
  if (youtubeChat.isRunning()) {
    try {
      if ((await settingsRepo.getAll())["youtube.enabled"] !== true) youtubeChat.stop();
    } catch (err) {
      console.debug("[youtube] settings unreadable:", err instanceof Error ? err.message : String(err));
    }
    return;
  }
  if (useConnectionStore.getState().youtube.chat.state === "disconnected") await requestYoutubeChatStart();
}

export function useYoutubeRuntime(dbReady: boolean): void {
  React.useEffect(() => {
    if (!dbReady) return;
    const unsubscribeVault = securityService.onAvailable(() => {
      void (startInFlight ?? Promise.resolve()).then(() => requestYoutubeChatStart(true));
    });
    void requestYoutubeChatStart();
    const retry = setInterval(() => void retryTick(), RETRY_INTERVAL_MS);
    return () => {
      clearInterval(retry);
      unsubscribeVault();
    };
  }, [dbReady]);
}
