/**
 * Empfohlene OBS-Browserquellen-Maße je Overlay-Route (16.11.2026 aus
 * OverlaysPage hierher gezogen: der Song-Wünsche-Player braucht sie für die
 * 1-Klick-Einrichtung der Musikquelle, die Overlays-Seite für Karten/Detail).
 */

import type { OverlayRoute } from "@cactus/contracts";

export const OVERLAY_ROUTE_DIMENSIONS: Record<OverlayRoute, string> = {
  "song-queue": "520 × 380 px",
  alerts: "800 × 250 px",
  community: "600 × 280 px",
  "channel-points": "560 × 260 px",
  "session-recap": "700 × 420 px",
  shoutout: "640 × 260 px",
  "raid-outgoing": "640 × 240 px",
  "commercial-break": "600 × 220 px",
  "hype-train": "640 × 240 px",
  "stream-info": "640 × 200 px",
  "clip-replay": "1280 × 720 px",
  subathon: "480 × 240 px",
  goals: "600 × 260 px",
  "poll-prediction": "520 × 360 px",
  "fusion-chat": "420 × 650 px",
  audio: "480 × 160 px",
  "audio-visualizer": "600 × 200 px",
  "emote-gigantify": "600 × 600 px",
  kofi: "600 × 260 px",
  music: "320 × 180 px",
};

/**
 * Pixel-Seitenverhältnis einer Route für die Live-Vorschau
 * (z. B. "800 × 250 px" ⇒ 3.2); unlesbare Angaben ⇒ 16/9.
 */
export function overlayAspectRatio(route: OverlayRoute): number {
  const match = /^(\d+)\s*×\s*(\d+)/.exec(OVERLAY_ROUTE_DIMENSIONS[route]);
  if (!match) return 16 / 9;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return height > 0 ? width / height : 16 / 9;
}
