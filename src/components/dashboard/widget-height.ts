/**
 * Gemeinsame Höhen-Skalierung für scrollbare Dashboard-Widgets (§08).
 * Synchronisiert `widget.h` (S / M / L / XL aus Edit-Modus oder Header-Toggle)
 * konsistent auf alle Listen-/Feed-Widgets statt nur auf den Chat.
 */

import type { DashboardWidget, DashboardWidgetKind } from "@cactus/contracts";

export type WidgetHeightTier = "S" | "M" | "L" | "XL";

export const HEIGHT_TIER_TO_H: Record<WidgetHeightTier, number> = {
  S: 4,
  M: 6,
  L: 8,
  XL: 12,
};

export const RESIZABLE_HEIGHT_WIDGETS = new Set<DashboardWidgetKind>([
  "chat",
  "song-queue",
  "activity-feed",
  "soundboard-quick",
  "live-queues",
  "goals",
]);

export function heightTierFromWidgetHeight(h?: number): WidgetHeightTier {
  if (h === undefined) return "M";
  if (h <= 4) return "S";
  if (h <= 6) return "M";
  if (h <= 9) return "L";
  return "XL";
}

export function nextHeightTier(current: WidgetHeightTier): WidgetHeightTier {
  const order: WidgetHeightTier[] = ["S", "M", "L", "XL"];
  return order[(order.indexOf(current) + 1) % order.length] ?? "M";
}

const SCROLL_MAX_HEIGHT_CLASS: Record<WidgetHeightTier, string> = {
  S: "max-h-44",
  M: "max-h-64",
  L: "max-h-96",
  XL: "max-h-[30rem]",
};

export function scrollListHeightClass(h?: number): string {
  return SCROLL_MAX_HEIGHT_CLASS[heightTierFromWidgetHeight(h)];
}

export interface DashboardWidgetComponentProps {
  widget?: DashboardWidget;
}
