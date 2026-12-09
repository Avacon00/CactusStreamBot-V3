/**
 * Hype-Train-Zustand für das Dashboard-Widget (Redesign v3).
 * Gespeist aus den EventSub-Ereignissen channel.hype_train.begin/progress/end (v2).
 * Twitch liefert Level, Gesamtpunkte, Ziel und die Ablaufzeit (`expires_at`); daraus
 * rechnet das Widget die Restzeit.
 */

import { create } from "zustand";
import type { ChannelHypeTrainEvent, HypeTrainOverlayState } from "@cactus/contracts";

interface HypeTrainState extends HypeTrainOverlayState {
  lastEventAtMs: number;
  onEvent: (event: ChannelHypeTrainEvent) => void;
  reset: () => void;
}

const idle = {
  trainId: null,
  active: false,
  level: 0,
  total: 0,
  progress: 0,
  goal: 0,
  expiresAtMs: null,
  lastEventAtMs: 0,
};

export const useHypeTrainStore = create<HypeTrainState>((set) => ({
  ...idle,
  onEvent: (event) =>
    set((current) => {
      const active = event.subscriptionType !== "channel.hype_train.end";
      const sameTrain = Boolean(event.trainId && event.trainId === current.trainId);
      if (event.atMs < current.lastEventAtMs ||
          (sameTrain && active && (!current.active || event.level < current.level || event.total < current.total))) {
        return current;
      }
      return {
        trainId: event.trainId ?? null,
        active,
        level: event.level,
        total: event.total,
        progress: event.progress ?? event.total,
        goal: event.goal,
        expiresAtMs: active ? (event.expiresAtMs ?? null) : null,
        lastEventAtMs: event.atMs,
      };
    }),
  reset: () => set(idle),
}));
