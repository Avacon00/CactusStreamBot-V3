/**
 * songrequestsService (§4.9/§16): Overlay-Speisung der Route "song-queue".
 *
 * Queue-Mechanik und Persistenz leben im useSongRequestStore
 * (songrequestsRepo, Advance-Persistenz VOR UI-Update, §06) — dieser Service
 * ist ausschließlich der Publish-Pfad zum Overlay-Gateway.
 *
 * Payload-Vertrag (src-tauri/assets/overlays/song-queue.html): das Overlay
 * rendert `data.queue` = [{title, channelTitle?, requestedBy?:{displayName},
 * state?}] mit eigener Kappung auf 50 Einträge (textContent-only). Zusätzliche
 * Felder (videoId) sind harmlos und für künftige Overlay-Ausbaustufen nützlich.
 *
 * openPoint: Die Anbindung — wer publishQueue bei Queue-Änderungen ruft —
 * gehört in die Hooks-Schicht (§4.9: use-songrequests); Store und Service
 * bleiben entkoppelt (kein Service→Store-Import).
 */

import type { SongRequest } from "@cactus/contracts";
import { gatewayService } from "@/services/gateway";

/** Overlay-Eintrag der Route "song-queue" (Felder laut song-queue.html). */
export interface SongQueueOverlayEntry {
  videoId: string;
  title: string;
  channelTitle: string;
  requestedBy: { userId: string; displayName: string };
  state: SongRequest["state"];
  durationSec?: number;
  positionSec?: number;
}

/** Maximale Einträge pro Publish (Overlay kappt ebenfalls bei 50). */
const MAX_PUBLISH_ENTRIES = 50;

function toEntry(sr: SongRequest): SongQueueOverlayEntry {
  return {
    videoId: sr.videoId,
    title: sr.title,
    channelTitle: sr.channelTitle,
    requestedBy: sr.requestedBy,
    state: sr.state,
    ...(sr.durationSec !== undefined ? { durationSec: sr.durationSec } : {}),
  };
}

export const songrequestsService = {
  /**
   * Publiziert den aktuellen Titel (vorne) + Warteschlange.
   * Wirft bei Gateway-Stopp/fehlendem Pairing — kein Scheinerfolg (§06).
   */
  async publishQueue(
    queue: readonly SongRequest[],
    current: SongRequest | null,
    progress?: { requestId: string; positionSec: number } | null,
  ): Promise<void> {
    const entries: SongQueueOverlayEntry[] = [];
    if (current) {
      entries.push({
        ...toEntry(current),
        ...(progress?.requestId === current.id ? { positionSec: progress.positionSec } : {}),
      });
    }
    for (const sr of queue) entries.push(toEntry(sr));
    await gatewayService.publish("song-queue", {
      queue: entries.slice(0, MAX_PUBLISH_ENTRIES),
    });
  },
};
