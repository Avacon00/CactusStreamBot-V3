/**
 * Twitch-Chat-Einstellungen (Slow-Modus, Nur Follower, Nur Abonnenten, Nur Emotes)
 * für die Chat-Chips und das Chat-Moderation-Widget (Redesign v3, Ansicht Moderation).
 *
 * Werte kommen ausschließlich von Twitch (`GET/PATCH chat/settings`); ohne Verbindung
 * bleibt `settings` null und die Oberfläche zeigt nichts Erfundenes an.
 */

import { create } from "zustand";
import { twitchApi, type TwitchChatSettings } from "@/services/twitch/api";

/** Slow-Modus-Wartezeit, wenn der Schalter ihn einschaltet (wie im Prototyp: 30 s). */
const DEFAULT_SLOW_MODE_SEC = 30;

type ChatSettingsState = {
  settings: TwitchChatSettings | null;
  loading: boolean;
  busyKey: keyof TwitchChatSettings | null;
  error: string | null;
  load: () => Promise<void>;
  toggle: (key: "slowMode" | "followerMode" | "subscriberMode" | "emoteMode") => Promise<void>;
};

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export const useChatSettingsStore = create<ChatSettingsState>((set, get) => ({
  settings: null,
  loading: false,
  busyKey: null,
  error: null,

  async load() {
    if (get().loading) return;
    set({ loading: true, error: null });
    try {
      set({ settings: await twitchApi.getChatSettings() });
    } catch (err) {
      set({ error: message(err) });
    } finally {
      set({ loading: false });
    }
  },

  async toggle(key) {
    const current = get().settings;
    if (!current || get().busyKey) return;
    const next = !current[key];
    set({ busyKey: key, error: null });
    try {
      const updated = await twitchApi.updateChatSettings(
        key === "slowMode"
          ? { slowMode: next, slowModeWaitSec: current.slowModeWaitSec ?? DEFAULT_SLOW_MODE_SEC }
          : { [key]: next },
      );
      set({ settings: updated });
    } catch (err) {
      set({ error: message(err) });
    } finally {
      set({ busyKey: null });
    }
  },
}));
