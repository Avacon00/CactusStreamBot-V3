/**
 * Live-Speicher für Twitch-Moderationsabläufe (§12): AutoMod-Hold-Warteschlange,
 * Entbann-Anfragen und Shield-Mode-Status.
 *
 * Ereignisse aus EventSub aktualisieren diesen Zustand live; interaktive
 * Aktionen rufen immer die echte Twitch-Helix-API auf und reichen Fehler
 * ehrlich durch.
 */

import { create } from "zustand";
import type {
  AutomodMessageHoldEvent,
  AutomodMessageUpdateEvent,
  ChannelShieldModeEvent,
  ChannelUnbanRequestCreateEvent,
  ChannelUnbanRequestResolveEvent,
} from "@cactus/contracts";
import { twitchApi, type TwitchUnbanRequest } from "@/services/twitch/api";

interface AutomodQueueItem {
  messageId: string;
  userId: string;
  userName: string;
  text: string;
  reason: string;
  level?: number;
  atMs: number;
  status: "held" | "approved" | "denied" | "expired";
}

interface TwitchModerationState {
  automodQueue: AutomodQueueItem[];
  unbanRequests: TwitchUnbanRequest[];
  unbanStatus: "unknown" | "available" | "unavailable";
  unbanError: string | null;
  shieldActive: boolean | null;
  shieldModerator: string | null;
  loading: boolean;
  error: string | null;

  onAutomodHold: (event: AutomodMessageHoldEvent) => void;
  onAutomodUpdate: (event: AutomodMessageUpdateEvent) => void;
  onUnbanRequestCreate: (event: ChannelUnbanRequestCreateEvent) => void;
  onUnbanRequestResolve: (event: ChannelUnbanRequestResolveEvent) => void;
  onShieldModeEvent: (event: ChannelShieldModeEvent) => void;

  refreshLiveState: () => Promise<void>;
  decideAutoMod: (messageId: string, action: "ALLOW" | "DENY") => Promise<void>;
  decideUnbanRequest: (
    requestId: string,
    status: "approved" | "denied",
    resolutionText?: string,
  ) => Promise<void>;
  toggleShieldMode: (active: boolean) => Promise<void>;
}

const MAX_AUTOMOD_QUEUE = 50;

export const useTwitchModerationStore = create<TwitchModerationState>((set, get) => ({
  automodQueue: [],
  unbanRequests: [],
  unbanStatus: "unknown",
  unbanError: null,
  shieldActive: null,
  shieldModerator: null,
  loading: false,
  error: null,

  onAutomodHold(event) {
    set((s) => {
      const next: AutomodQueueItem = {
        messageId: event.messageId,
        userId: event.userId,
        userName: event.userName,
        text: event.text,
        reason: event.reason,
        ...(event.level !== undefined ? { level: event.level } : {}),
        atMs: event.atMs,
        status: "held",
      };
      const filtered = s.automodQueue.filter((i) => i.messageId !== event.messageId);
      return { automodQueue: [next, ...filtered].slice(0, MAX_AUTOMOD_QUEUE) };
    });
  },

  onAutomodUpdate(event) {
    set((s) => ({
      automodQueue: s.automodQueue.filter((item) => item.messageId !== event.messageId),
    }));
  },

  onUnbanRequestCreate(event) {
    set((s) => {
      const next: TwitchUnbanRequest = {
        id: event.requestId,
        userId: event.userId,
        userName: event.userName,
        text: event.text,
        status: "pending",
        createdAtMs: event.atMs,
      };
      const filtered = s.unbanRequests.filter((r) => r.id !== event.requestId);
      return { unbanRequests: [next, ...filtered] };
    });
  },

  onUnbanRequestResolve(event) {
    set((s) => ({
      unbanRequests: s.unbanRequests.filter((r) => r.id !== event.requestId),
    }));
  },

  onShieldModeEvent(event) {
    set({
      shieldActive: event.subscriptionType === "channel.shield_mode.begin",
      shieldModerator: event.moderatorUserName || null,
    });
  },

  async refreshLiveState() {
    if (get().loading) return;
    set({ loading: true, error: null, unbanError: null });
    const [shield, unbans] = await Promise.allSettled([
      twitchApi.getShieldModeStatus(),
      twitchApi.listUnbanRequests("pending"),
    ]);
    set({
      loading: false,
      ...(shield.status === "fulfilled"
        ? { shieldActive: shield.value.isActive, shieldModerator: shield.value.moderatorUserName ?? null }
        : { error: shield.reason instanceof Error ? shield.reason.message : String(shield.reason) }),
      ...(unbans.status === "fulfilled"
        ? { unbanRequests: unbans.value, unbanStatus: "available" as const }
        : { unbanStatus: "unavailable" as const, unbanError: unbans.reason instanceof Error ? unbans.reason.message : String(unbans.reason) }),
    });
  },

  async decideAutoMod(messageId, action) {
    await twitchApi.manageAutoModMessage(messageId, action);
    set((s) => ({
      automodQueue: s.automodQueue.filter((item) => item.messageId !== messageId),
    }));
  },

  async decideUnbanRequest(requestId, status, resolutionText) {
    await twitchApi.resolveUnbanRequest(requestId, status, resolutionText);
    set((s) => ({
      unbanRequests: s.unbanRequests.filter((item) => item.id !== requestId),
    }));
  },

  async toggleShieldMode(active) {
    const res = await twitchApi.updateShieldMode(active);
    set({
      shieldActive: res.isActive,
      shieldModerator: res.moderatorUserName ?? null,
    });
  },
}));
