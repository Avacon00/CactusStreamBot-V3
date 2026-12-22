/**
 * Chat-Publisher (§15): fusion-chat, raid-outgoing.
 *
 * fusion-chat: gemeinsamer Feed aus useChatStore (Twitch + YouTube, normalisiert;
 * Twitch-Nachrichten nur nach der lokalen Moderationsentscheidung, siehe
 * twitch/connection.ts). Höchstens eine Veröffentlichung je 500ms, spätestens
 * 500ms nach der ersten Änderung; Löschungen sofort — der Renderer cappt bei
 * 50 Nachrichten, wir liefern nie mehr (Payload-Grenze).
 *
 * raid-outgoing: EventSub `channel.raid` — AUSGEHEND, wenn from = eigener
 * Kanal (twitch.channelName) und ein Ziel (toUserName) bekannt ist. Echte
 * Viewer-Zahl aus dem Event, nichts Erfundenes.
 *
 * EHRLICHE GRENZEN (bewusst KEINE Publisher — keine Datenquelle in der App):
 * - shoutout: EventSub-Typ `channel.shoutout.send` ist NICHT abonniert
 *   (SUBSCRIPTIONS in services/twitch/eventsub.ts; fehlt zudem in
 *   FEATURE_SCOPES). Der Renderer zeigt ehrlich „Waiting for a shoutout…".
 *   Offener Punkt: Shoutout-Abo + Scope ergänzen, dann hier publizieren.
 * - emote-gigantify: NormalizedChatMessage trägt KEINE Emote-URLs (IRC-Tags
 *   werden nicht nach Emotes geparsed) — ohne echte Emote-Quelle würde ein
 *   Publisher Werte erfinden (§03/§06). Offener Punkt: Emote-Extraktion im
 *   Twitch-Chat-Service, danach Trigger (z. B. emote-only-Nachricht).
 */

import type { RaidEvent } from "@cactus/contracts";
import { settingsRepo } from "@/services/database/repositories/settings";
import { twitchEventSub } from "@/services/twitch/eventsub";
import { useChatStore } from "@/stores/useChatStore";

import type { OverlayPublisher, PublisherContext } from "../types";

const FUSION_DEBOUNCE_MS = 500;
const FUSION_LIMIT = 50;

function createFusionChatPublisher(): OverlayPublisher {
  let unsubscribe: (() => void) | null = null;
  let debounce: ReturnType<typeof setTimeout> | null = null;
  let ctx: PublisherContext | null = null;

  function publishNow(): void {
    if (ctx === null || !ctx.isPaired("fusion-chat")) return;
    const messages = useChatStore.getState().messages;
    // Nur echte Nutzernachrichten (System-/Automod-Hinweise sind kein Chat).
    const visible = messages.filter((m) => m.isSystem !== true).slice(-FUSION_LIMIT);
    ctx.publish("fusion-chat", {
      messages: visible.map((m) => ({
        platform: m.provider,
        user: m.displayName,
        ...(typeof m.color === "string" && m.color !== "" ? { colorHex: m.color } : {}),
        text: m.text,
      })),
    });
  }

  return {
    id: "pub:fusion-chat",
    start(c) {
      ctx = c;
      if (unsubscribe !== null) return;
      // Zustand-Subscribe: messages-Array-Identität ändert sich nur bei push/clear.
      // Ein laufender Timer wird NICHT neu gestartet (Audit N4): sonst fröre das
      // Overlay bei Dauerverkehr ein. Er liest beim Auslösen den neuesten Stand.
      unsubscribe = useChatStore.subscribe((state, prev) => {
        if (state.messages === prev.messages) return;
        // Gelöschtes darf nicht bis zum nächsten Takt im Stream stehen bleiben.
        if (state.removalCount !== prev.removalCount) {
          if (debounce !== null) clearTimeout(debounce);
          debounce = null;
          publishNow();
          return;
        }
        debounce ??= setTimeout(() => {
          debounce = null;
          publishNow();
        }, FUSION_DEBOUNCE_MS);
      });
    },
    stop() {
      if (unsubscribe !== null) unsubscribe();
      unsubscribe = null;
      if (debounce !== null) clearTimeout(debounce);
      debounce = null;
      ctx = null;
    },
    resync(route) {
      if (route === "fusion-chat") publishNow();
    },
  };
}

function createRaidOutgoingPublisher(): OverlayPublisher {
  let unsubscribe: (() => void) | null = null;

  return {
    id: "pub:raid-outgoing",
    start(ctx) {
      if (unsubscribe !== null) return;
      unsubscribe = twitchEventSub.onEvent((event) => {
        if (event.subscriptionType !== "channel.raid") return;
        const raid = event as RaidEvent;
        // Ziel unbekannt → nichts erfinden (§06); Renderer behält letzten Stand.
        if (raid.toUserName === undefined || raid.toUserName === "") return;
        void (async () => {
          try {
            if (!ctx.isPaired("raid-outgoing")) return;
            const all = await settingsRepo.getAll();
            const ownChannel =
              typeof all["twitch.channelName"] === "string"
                ? (all["twitch.channelName"] as string).toLowerCase()
                : "";
            // AUSGEHEND = wir sind der Absender (Login-Vergleich, case-insensitive).
            // `outgoing` kommt aus der Kanal-ID; der Namensvergleich hilft nur, wenn die fehlt.
            if (raid.outgoing !== true && (ownChannel === "" || raid.fromUserName.toLowerCase() !== ownChannel)) return;
            ctx.publish("raid-outgoing", { target: raid.toUserName, viewers: raid.viewers });
          } catch (err) {
            console.warn(
              "[overlays] pub:raid-outgoing: settings read failed:",
              err instanceof Error ? err.message : String(err),
            );
          }
        })();
      });
    },
    stop() {
      if (unsubscribe !== null) unsubscribe();
      unsubscribe = null;
    },
  };
}

let shoutoutCtx: PublisherContext | null = null;
let emoteCtx: PublisherContext | null = null;

/** Triggert das Shoutout-Overlay manuell oder aus !so heraus (Best-Effort). */
export function triggerShoutoutOverlay(displayName: string, message?: string): void {
  const cleanName = displayName.trim();
  if (!cleanName || shoutoutCtx === null || !shoutoutCtx.isPaired("shoutout")) return;
  shoutoutCtx.publish("shoutout", {
    displayName: cleanName,
    ...(message?.trim() ? { message: message.trim() } : {}),
  });
}

/** Triggert das Emote-Gigantify-Overlay manuell oder aus Chat-Emotes (Best-Effort). */
export function triggerEmoteGigantifyOverlay(
  emoteUrl?: string,
  text?: string,
  durationMs = 6000,
): void {
  if (emoteCtx === null || !emoteCtx.isPaired("emote-gigantify")) return;
  emoteCtx.publish("emote-gigantify", {
    ...(emoteUrl?.trim() ? { emoteUrl: emoteUrl.trim() } : {}),
    ...(text?.trim() ? { text: text.trim() } : {}),
    durationMs,
  });
}

function createShoutoutPublisher(): OverlayPublisher {
  let unsubscribe: (() => void) | null = null;
  return {
    id: "pub:shoutout",
    start(ctx: PublisherContext) {
      if (unsubscribe !== null) unsubscribe();
      shoutoutCtx = ctx;
      unsubscribe = twitchEventSub.onEvent((event) => {
        if (event.subscriptionType === "channel.shoutout.create" && ctx.isPaired("shoutout")) {
          ctx.publish("shoutout", { displayName: event.toUserName });
        }
      });
    },
    stop() {
      if (unsubscribe !== null) unsubscribe();
      unsubscribe = null;
      shoutoutCtx = null;
    },
  };
}

function createEmoteGigantifyPublisher(): OverlayPublisher {
  let unsubscribe: (() => void) | null = null;
  let lastSeenId: string | null = null;
  return {
    id: "pub:emote-gigantify",
    start(ctx: PublisherContext) {
      if (unsubscribe !== null) unsubscribe();
      emoteCtx = ctx;
      const initial = useChatStore.getState().messages;
      lastSeenId = initial.length > 0 ? initial[initial.length - 1]!.id : null;
      unsubscribe = useChatStore.subscribe((state, prev) => {
        const msg = state.messages.length > 0 ? state.messages[state.messages.length - 1] : undefined;
        if (!msg || msg.id === lastSeenId) return;
        lastSeenId = msg.id;
        // Nach einer Löschung rückt eine ältere Nachricht ans Ende: kein neuer Auslöser.
        if (state.removalCount !== prev.removalCount) return;
        if (msg.firstEmoteId && ctx.isPaired("emote-gigantify")) {
          ctx.publish("emote-gigantify", {
            emoteUrl: `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(msg.firstEmoteId)}/default/dark/3.0`,
            text: msg.displayName,
            durationMs: 6000,
          });
        }
      });
    },
    stop() {
      if (unsubscribe !== null) unsubscribe();
      unsubscribe = null;
      emoteCtx = null;
      lastSeenId = null;
    },
  };
}

export const publishers: OverlayPublisher[] = [
  createFusionChatPublisher(),
  createRaidOutgoingPublisher(),
  createShoutoutPublisher(),
  createEmoteGigantifyPublisher(),
];
