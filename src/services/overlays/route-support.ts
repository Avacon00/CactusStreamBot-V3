/**
 * Was ein Overlay tatsächlich kann, damit die Oberfläche nur Einstellungen anbietet, die wirken:
 * - Design-Vorschau: das Overlay kennt Beispieldaten (`designSamples` in cactus-overlay.js) und zeigt sie
 *   bei `#design-preview`, ohne Gateway.
 * - Anzeigedauer (`?duration=`): das Overlay blendet sich nach dieser Zeit aus (Ereignisse) oder markiert
 *   Einträge so lange als neu (Community). Alle anderen Overlays ignorieren den Wert.
 * `route-support.test.ts` prüft beide Listen gegen die ausgelieferten Overlay-Seiten.
 */

import type { OverlayRoute } from "@cactus/contracts";

export const DESIGN_PREVIEW_ROUTES: ReadonlySet<OverlayRoute> = new Set<OverlayRoute>([
  "song-queue",
  "alerts",
  "channel-points",
  "shoutout",
  "stream-info",
  "raid-outgoing",
  "kofi",
  "community",
  "session-recap",
  "commercial-break",
  "hype-train",
  "clip-replay",
  "subathon",
  "goals",
  "poll-prediction",
  "fusion-chat",
  "audio-visualizer",
  "emote-gigantify",
]);

export const DURATION_ROUTES: ReadonlySet<OverlayRoute> = new Set<OverlayRoute>([
  "alerts",
  "shoutout",
  "raid-outgoing",
  "kofi",
  "emote-gigantify",
  "community",
]);
