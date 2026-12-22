/**
 * Stream-Publisher (§15): stream-info, channel-points.
 *
 * stream-info ist READ-ONLY (Capability nur „read-state") — die App ist die
 * EINZIGE Datenquelle, ein Publisher ist hier Pflicht: echte Helix-Daten
 * (streams-Endpunkt), Polling ≤ 1×/15s und NUR bei verbundener API (sonst
 * würde jeder Tick ehrliche, aber nutzlose „not connected"-Fehler werfen).
 * Live→Offline-Übergang publiziert einen leeren Zustand, damit das Overlay
 * keine abgelaufene Live-Info weitertäuscht (§06).
 *
 * channel-points: echte EventSub-Redemptions (channel.channel_points_custom_
 * reward_redemption.add) als Feed (Cap 50, wie der Renderer).
 *
 * EHRLICHE GRENZEN (bewusst KEINE Publisher — keine App-Datenquelle):
 * - commercial-break: Die App hat KEINE Helix-Werbefunktion (channels/
 *   commercial ist nicht implementiert) und kennt daher keine echte
 *   Restsekundenzahl. Die Route hat aktuell ausschließlich „read-state"-
 *   Capability (kein control über remote.html, routes.rs; der Renderer tickt
 *   bewusst nicht selbst). Offener Punkt: Werbeschaltung in der App bauen,
 *   dann Countdown hier publizieren.
 * - clip-replay: `!clip` erstellt den Clip über Helix (twitchApi.createClip) und ruft
 *   triggerClipReplayOverlay auf. Die Route hat ausschließlich „read-state"-Capability
 *   (kein control über remote.html).
 */

import type { RedemptionEvent } from "@cactus/contracts";
import { isViewerTextAllowed } from "@/services/moderation/gate";
import { twitchEventSub } from "@/services/twitch/eventsub";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useLiveStreamStore } from "@/stores/useLiveStreamStore";

import type { OverlayPublisher, PublisherContext } from "../types";
import { createHypeTrainPublisher } from "./hype-train";
import { overlayEventScheduler } from "../event-scheduler";

const STREAM_INFO_POLL_MS = 15_000;
const FEED_LIMIT = 50;
// Twitch clips can span up to a minute. Without an OBS playback acknowledgment,
// keep a second queued clip from replacing its predecessor in the same source.
const CLIP_PLAYBACK_WINDOW_MS = 61_500;

interface FeedEntry {
  user: string;
  title: string;
  message?: string;
  atMs: number;
}

function createStreamInfoPublisher(): OverlayPublisher {
  let timer: ReturnType<typeof setInterval> | null = null;
  let unsubscribeStore: (() => void) | null = null;
  let ctx: PublisherContext | null = null;
  let lastWasLive = false;
  let lastJson: string | null = null;

  function publishFromStore(): void {
    if (ctx === null || !ctx.isPaired("stream-info")) return;
    // Nur bei echter API-Verbindung publishen — Quelle ist der zentrale
    // useLiveStreamStore (vermeidet doppeltes Helix-Polling, §15/§16).
    const apiState = useConnectionStore.getState().twitch.api.state;
    if (apiState !== "connected") return;

    const info = useLiveStreamStore.getState();
    if (info.live) {
      lastWasLive = true;
      const uptimeMinutes =
        info.startedAtMs !== null
          ? Math.max(0, Math.round((Date.now() - info.startedAtMs) / 60_000))
          : undefined;
      const data = {
        title: info.title,
        game: info.gameName,
        viewers: info.viewerCount ?? 0,
        ...(uptimeMinutes !== undefined ? { uptime: uptimeMinutes } : {}),
      };
      const json = JSON.stringify(data);
      if (json === lastJson) return;
      lastJson = json;
      ctx.publish("stream-info", data);
    } else if (lastWasLive) {
      // Offline-Übergang: Overlay auf Platzhalter zurücksetzen (nichts vortäuschen).
      lastWasLive = false;
      lastJson = null;
      ctx.publish("stream-info", {});
    }
  }

  return {
    id: "pub:stream-info",
    start(c) {
      ctx = c;
      if (unsubscribeStore === null) {
        unsubscribeStore = useLiveStreamStore.subscribe(() => publishFromStore());
      }
      if (timer === null) {
        // Leichtgewichtiger Check für minütliche Uptime-Fortschreibung ohne Helix-Request.
        timer = setInterval(() => publishFromStore(), STREAM_INFO_POLL_MS);
      }
      publishFromStore();
    },
    stop() {
      if (timer !== null) clearInterval(timer);
      if (unsubscribeStore !== null) unsubscribeStore();
      timer = null;
      unsubscribeStore = null;
      ctx = null;
      lastJson = null;
      lastWasLive = false;
    },
    resync(route) {
      if (route !== "stream-info" || ctx === null || !ctx.isPaired("stream-info")) return;
      lastJson = null;
      const live = useConnectionStore.getState().twitch.api.state === "connected" && useLiveStreamStore.getState().live;
      if (live) publishFromStore();
      else {
        // Nicht live oder API getrennt: leerer Zustand statt stehengebliebener Beispieldaten.
        lastWasLive = false;
        ctx.publish("stream-info", {});
      }
    },
  };
}

function createChannelPointsPublisher(): OverlayPublisher {
  let unsubscribe: (() => void) | null = null;
  let publishCtx: PublisherContext | null = null;
  const feed: FeedEntry[] = [];
  /** Einlösungen erscheinen in Eingangsreihenfolge, auch wenn eine Textprüfung wartet. */
  let queue: Promise<void> = Promise.resolve();
  let session = 0;

  return {
    id: "pub:channel-points",
    resync(route) {
      if (route !== "channel-points" || publishCtx === null || !publishCtx.isPaired("channel-points")) return;
      publishCtx.publish("channel-points", { feed: [...feed] });
    },
    start(ctx) {
      publishCtx = ctx;
      if (unsubscribe !== null) return;
      unsubscribe = twitchEventSub.onEvent((event) => {
        if (event.subscriptionType !== "channel.channel_points_custom_reward_redemption.add") return;
        if (!ctx.isPaired("channel-points")) return;
        // RedemptionEvent-Felder sind gemappt garantiert vorhanden (eventsub.ts).
        const redemption = event as RedemptionEvent;
        const input = redemption.userInput?.trim() ?? "";
        // Zuschauertext geht nur nach der lokalen Moderationsentscheidung nach OBS (Audit H1).
        const verdict = isViewerTextAllowed({ userId: redemption.userId, displayName: redemption.userName }, input);
        const startedIn = session;
        queue = queue
          .then(async () => {
            const allowed = await verdict;
            if (startedIn !== session) return;
            feed.push({
              user: redemption.userName !== "" ? redemption.userName : "Someone",
              title: redemption.rewardTitle,
              ...(input !== "" && allowed ? { message: input } : {}),
              atMs: redemption.atMs,
            });
            while (feed.length > FEED_LIMIT) feed.shift();
            ctx.publish("channel-points", { feed: [...feed] });
          })
          .catch((err: unknown) => console.warn("[overlays] channel points could not publish", err));
      });
    },
    stop() {
      if (unsubscribe !== null) unsubscribe();
      unsubscribe = null;
      publishCtx = null;
      session += 1;
      feed.length = 0;
    },
  };
}

let commercialCtx: PublisherContext | null = null;
let commercialTimer: ReturnType<typeof setInterval> | null = null;
let commercialRemainingSec = 0;
let commercialMessage: string | undefined;
let clipReplayCtx: PublisherContext | null = null;

function clearCommercialTimer(): void {
  if (commercialTimer !== null) {
    clearInterval(commercialTimer);
    commercialTimer = null;
  }
}

function publishCommercialTick(): void {
  if (commercialCtx === null || !commercialCtx.isPaired("commercial-break")) return;
  commercialCtx.publish("commercial-break", {
    secondsLeft: commercialRemainingSec,
    ...(commercialMessage && commercialRemainingSec > 0 ? { message: commercialMessage } : {}),
  });
}

function startCommercialCountdown(secondsLeft: number, message?: string): void {
  clearCommercialTimer();
  commercialRemainingSec = Math.max(0, Math.round(secondsLeft));
  overlayEventScheduler.reserve("ad", commercialRemainingSec > 0 ? Date.now() + commercialRemainingSec * 1000 + 1500 : null);
  commercialMessage = message?.trim() || undefined;
  publishCommercialTick();
  if (commercialRemainingSec <= 0) return;

  commercialTimer = setInterval(() => {
    commercialRemainingSec = Math.max(0, commercialRemainingSec - 1);
    publishCommercialTick();
    if (commercialRemainingSec <= 0) {
      clearCommercialTimer();
    }
  }, 1000);
}

/** Triggert das Commercial-Break-Overlay inkl. sekündlichem Auto-Countdown bis 0s (Best-Effort). */
export function triggerCommercialBreakOverlay(secondsLeft: number, message?: string): void {
  if (commercialCtx === null || !commercialCtx.isPaired("commercial-break")) return;
  startCommercialCountdown(secondsLeft, message);
}

/** Triggert das Clip-Replay-Overlay (Best-Effort). */
export function triggerClipReplayOverlay(clipUrl: string, message?: string): void {
  const cleanUrl = clipUrl.trim();
  if (!cleanUrl || clipReplayCtx === null || !clipReplayCtx.isPaired("clip-replay")) return;
  const ctx = clipReplayCtx;
  void overlayEventScheduler.submit("clip", () => {
    if (clipReplayCtx !== ctx || !ctx.isPaired("clip-replay")) return;
    return ctx.publish("clip-replay", {
      clipUrl: cleanUrl,
      ...(message?.trim() ? { message: message.trim() } : {}),
    });
  }, CLIP_PLAYBACK_WINDOW_MS).catch(error => console.warn("[overlays] clip replay could not publish", error));
}

function createCommercialBreakPublisher(): OverlayPublisher {
  let unsubscribe: (() => void) | null = null;
  return {
    id: "pub:commercial-break",
    start(ctx: PublisherContext) {
      if (unsubscribe !== null) unsubscribe();
      commercialCtx = ctx;
      unsubscribe = twitchEventSub.onEvent((event) => {
        if (event.subscriptionType === "channel.ad_break.begin" && ctx.isPaired("commercial-break")) {
          startCommercialCountdown(event.durationSeconds);
        }
      });
    },
    stop() {
      clearCommercialTimer();
      overlayEventScheduler.reserve("ad", null);
      commercialRemainingSec = 0;
      commercialMessage = undefined;
      if (unsubscribe !== null) unsubscribe();
      unsubscribe = null;
      commercialCtx = null;
    },
  };
}

function createClipReplayPublisher(): OverlayPublisher {
  return {
    id: "pub:clip-replay",
    start(ctx: PublisherContext) {
      clipReplayCtx = ctx;
    },
    stop() {
      clipReplayCtx = null;
    },
  };
}

export const publishers: OverlayPublisher[] = [
  createStreamInfoPublisher(),
  createChannelPointsPublisher(),
  createCommercialBreakPublisher(),
  createHypeTrainPublisher(),
  createClipReplayPublisher(),
];
