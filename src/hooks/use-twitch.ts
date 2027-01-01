/**
 * Twitch-Laufzeit (§11, Hooks-Schicht): DER Orchestrator — connection.ts
 * reicht Chat-Nachrichten und EventSub-Ereignisse nur weiter, das Routing
 * (Moderation → Befehle → TTS → Community, Alerts, Live-Zustand) lebt hier.
 *
 * Chat-Pipeline (NUR für isCommandEligible: Twitch + nicht System, §11).
 * Moderation liegt davor: connection.ts liefert nur Nachrichten, die die lokalen
 * Regeln freigegeben haben (services/moderation/gate.ts). Gesperrtes zählt nicht
 * für Timer, Befehle, TTS, Punkte.
 * 1. noteChatActivity (timerMinChatMessages) + Watchtime
 * 2. Befehle (Alias → Policy → Template → IRC)
 * 3. TTS (!tts-Befehle)
 * 4. Song Requests (!sr + YouTube-Link)
 * 5. Community (Loyalty + Giveaway-Keyword)
 * YouTube-Nachrichten laufen nur im Chat-Feed mit — keine Twitch-Pfade (§11).
 *
 * Zuschauertext aus Ereignissen (Cheer, Reward-Eingabe, Resub) läuft vor Alert,
 * TTS, Aktionen und Songwunsch durch dieselben Regeln; gesperrter Text wird
 * entfernt, das Ereignis selbst (Bits, Einlösung, Abo) bleibt.
 *
 * Event-Routing: Live-Zustand (stream-state) + Recap/Discord (community)
 * + Alerts (Overlay) + TTS/Sound (Redemptions). stream.online startet
 * zusätzlich den YouTube-Chat-Versuch (Zwei-Plattform-Streams).
 * channel.poll.* und channel.prediction.* haben hier BEWUSST keinen Zweig:
 * Sie alimentieren den Lauf-Spiegel in services/twitch/eventsub.ts, den der
 * poll-prediction-Publisher liest (§15) — Alert/Recap gibt es für sie nicht.
 *
 * Dedupe (§11-Vertrag): EventSub liefert Events bei ausbleibender Antwort
 * ERNEUT — ohne Event-ID-Dedupe würden Alerts/TTS doppelt feuern. FIFO-Set
 * (2000 Einträge, wie chat.ts); Chat-Dedupe liegt bereits in chat.ts.
 *
 * Live-Zustand: EventSub meldet nur ÜBERGÄNGE — nach App-Start mitten im
 * Stream backfillt der gemeinsame Helix-Check des LiveStreamStores (§11:
 * ohne ihn blieben timerOnlyWhenLive-Timer und Uptime falsch).
 */

import * as React from "react";
import type { NormalizedChatMessage, TwitchEvent } from "@cactus/contracts";
import { alertTierLabel, isCommandEligible } from "@cactus/contracts";
import { securityService } from "@/services/security";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { twitchConnection } from "@/services/twitch/connection";
import { recapService } from "@/services/community/recap";
import { useHypeTrainStore } from "@/stores/useHypeTrainStore";
import { useSoundsStore } from "@/stores/useSoundsStore";
import { useTwitchModerationStore } from "@/stores/useTwitchModerationStore";
import { handleTwitchEventForCommunity, runCommunityForChatMessage } from "./use-community";
import { isViewerTextAllowed } from "@/services/moderation/gate";
import { noteChatActivity, noteWatchtimeSeen, runCommandForMessage } from "./use-commands";
import { runSongRequestForChatMessage, runSongRequestForRedemption } from "./use-songrequests";
import { publishAlert } from "./use-overlays";
import { runSoundForRedemption } from "./use-sounds";
import { runTtsForChatMessage, runTtsForCheer, runTtsForRedemption, runTtsForResubscription } from "./use-tts";
import { requestYoutubeChatStart } from "./use-youtube";
import { runtimeStrings } from "./runtime-strings";
import { useLiveStreamStore } from "@/stores/useLiveStreamStore";
import { setStreamLive } from "./stream-state";
import { runActionsForChatMessage, runActionsForTwitchEvent } from "./use-actions";

const EVENT_DEDUPE_LIMIT = 2000;
const seenEventIds = new Set<string>();
const seenEventOrder: string[] = [];

function rememberEvent(id: string): boolean {
  if (seenEventIds.has(id)) return false;
  seenEventIds.add(id);
  seenEventOrder.push(id);
  while (seenEventOrder.length > EVENT_DEDUPE_LIMIT) {
    const oldest = seenEventOrder.shift();
    if (oldest !== undefined) seenEventIds.delete(oldest);
  }
  return true;
}

let liveRevision = 0;

async function handleChatMessage(msg: NormalizedChatMessage): Promise<void> {
  try {
    noteWatchtimeSeen(msg.userId);
    noteChatActivity();
    await runCommandForMessage(msg);
    runActionsForChatMessage(msg); // Befehls-Aktionen: läuft im Hintergrund, hält den Chat nicht auf
    runTtsForChatMessage(msg);
    await runSongRequestForChatMessage(msg);
    await runCommunityForChatMessage(msg);
  } catch (err) {
    // Sicherheitsnetz: die Einzelschritte fangen intern; ein Wurf hier
    // beendet nur DIESE Nachricht, nie den Transport (connection.ts).
    console.warn("[twitch] chat pipeline failed:", err instanceof Error ? err.message : String(err));
  }
}

async function runOwnCommand(msg: NormalizedChatMessage): Promise<void> {
  try {
    await runCommandForMessage(msg);
  } catch (err) {
    console.warn("[twitch] own command failed:", err instanceof Error ? err.message : String(err));
  }
}

/** Der Zuschauertext eines Ereignisses, falls es einen trägt. */
function viewerTextOf(event: TwitchEvent): string {
  switch (event.subscriptionType) {
    case "channel.cheer":
    case "channel.subscription.message":
      return event.message;
    case "channel.channel_points_custom_reward_redemption.add":
      return event.userInput ?? "";
    default:
      return "";
  }
}

/** Dasselbe Ereignis ohne Zuschauertext. */
function withoutViewerText(event: TwitchEvent): TwitchEvent {
  switch (event.subscriptionType) {
    case "channel.cheer":
    case "channel.subscription.message":
      return { ...event, message: "" };
    case "channel.channel_points_custom_reward_redemption.add":
      return { ...event, userInput: undefined };
    default:
      return event;
  }
}

async function handleTwitchEvent(incoming: TwitchEvent): Promise<void> {
  if (!rememberEvent(incoming.eventId)) return; // EventSub-Redelivery
  let event = incoming;
  let textBlocked = false;
  const viewerText = viewerTextOf(incoming);
  if (viewerText.trim() !== "" && "userId" in incoming) {
    textBlocked = !(await isViewerTextAllowed(
      { userId: incoming.userId, displayName: incoming.userName },
      viewerText,
    ));
    if (textBlocked) event = withoutViewerText(incoming);
  }
  runActionsForTwitchEvent(event); // Ereignis-Aktionen: nach dem Dedupe, im Hintergrund
  try {
    switch (event.subscriptionType) {
      case "stream.online": {
        liveRevision += 1;
        setStreamLive(true, event.startedAtMs);
        void useLiveStreamStore.getState().refresh();
        await handleTwitchEventForCommunity(event);
        void requestYoutubeChatStart();
        return;
      }
      case "stream.offline": {
        liveRevision += 1;
        setStreamLive(false);
        useHypeTrainStore.getState().reset();
        await handleTwitchEventForCommunity(event);
        return;
      }
      case "channel.follow": {
        const alert = runtimeStrings().alertFollow(event.userName);
        publishAlert("follow", alert.title, alert.message, { user: event.userName });
        await handleTwitchEventForCommunity(event);
        return;
      }
      case "channel.subscribe": {
        // Twitch sendet pro Geschenktransaktion EIN channel.subscription.gift
        // und pro beschenktem Abo EIN channel.subscribe mit is_gift=true. Das
        // Geschenk-Event ist autoritativ (Stückzahl, Stufe, Gaben-Kontext);
        // der is_gift-Zweig würde jede Gabe ein zweites Mal als Alert und als
        // Recap erscheinen lassen, deshalb hier nur das Einzelabo.
        if (event.isGift) return;
        const alert = runtimeStrings().alertSub(
          event.userName,
          event.tier !== "" ? alertTierLabel(event.tier) : null,
          false,
        );
        publishAlert("sub", alert.title, alert.message, { user: event.userName, tier: event.tier || undefined });
        await handleTwitchEventForCommunity(event);
        return;
      }
      case "channel.subscription.gift": {
        // Alert: dieselbe Textquelle wie channel.subscribe — isGift=true ergibt
        // Titel "Geschenk-Abo". Die Stückzahl steckt im Recap (die
        // Runtime-Texte kennen keinen Geschenk-Zahl-Text; keiner wird erfunden).
        const tier = event.tier ? alertTierLabel(event.tier) : null;
        const alert = runtimeStrings().alertGift(event.userName, event.count, tier);
        publishAlert("gift", alert.title, alert.message, { user: event.userName, tier: event.tier, count: event.count });
        await handleTwitchEventForCommunity(event);
        return;
      }
      case "channel.subscription.message": {
        // Monate/Tier/streak sitzen am Event (eventsub.ts) und laufen hier
        // durch alle Verbraucher: Alert (seit 16.11.2026, V2 hatte ihn),
        // Recap-Schreiber (use-community.ts) und Resub-TTS-Policy (use-tts.ts).
        const months = event.cumulativeMonths ?? null;
        const alert = runtimeStrings().alertResub(event.userName, months);
        publishAlert("resub", alert.title, alert.message, {
          user: event.userName,
          tier: event.tier,
          months: event.cumulativeMonths,
          streak: event.streakMonths,
          message: event.message,
        });
        await handleTwitchEventForCommunity(event);
        if (!textBlocked) runTtsForResubscription(event);
        return;
      }
      case "channel.cheer": {
        const alert = runtimeStrings().alertBits(event.userName, event.bits);
        publishAlert("bits", alert.title, alert.message, { user: event.userName, amount: event.bits, message: event.message });
        await handleTwitchEventForCommunity(event);
        runTtsForCheer(event);
        return;
      }
      case "channel.raid": {
        // Ausgehender Raid (wir raiden): kein Alert, kein Recap — das
        // raid-outgoing-Overlay hört selbst auf das Event (16.11.2026).
        if (event.outgoing === true) return;
        const alert = runtimeStrings().alertRaid(event.fromUserName, event.viewers);
        publishAlert("raid", alert.title, alert.message, { user: event.fromUserName, viewers: event.viewers });
        await handleTwitchEventForCommunity(event);
        return;
      }
      case "channel.channel_points_custom_reward_redemption.add": {
        const mappings = useSoundsStore.getState().rewardMappings;
        const mapping = mappings.find((item) => item.enabled && item.rewardId === event.rewardId);
        const userInput = event.userInput?.trim() ?? "";
        const values = {
          user: event.userName,
          reward: event.rewardTitle,
          message: userInput,
        };
        const presentation = mapping && {
          showAlert: mapping.showAlert,
          alertText: mapping.alertText,
          videoPath: mapping.kind === "webm" ? mapping.videoPath : undefined,
        };
        publishAlert("redemption", event.rewardTitle, userInput || event.userName, values, presentation);
        await handleTwitchEventForCommunity(event);
        runTtsForRedemption(event, mappings);
        runSoundForRedemption(event, mappings);
        // Ohne den gesperrten Text gäbe der Songwunsch nur eine irreführende „kein Link"-Antwort.
        if (mapping?.kind === "song-request" && !textBlocked) await runSongRequestForRedemption(event);
        return;
      }
      case "channel.hype_train.progress":
        useHypeTrainStore.getState().onEvent(event);
        return;
      case "channel.hype_train.begin":
      case "channel.hype_train.end": {
        useHypeTrainStore.getState().onEvent(event);
        const alert = runtimeStrings().alertHypeTrain(event.level, event.total, event.goal);
        publishAlert("hype_train", alert.title, alert.message, { level: event.level, total: event.total, goal: event.goal });
        return;
      }
      case "channel.ad_break.begin": {
        const alert = runtimeStrings().alertAdBreak(event.durationSeconds);
        publishAlert("ad_break", alert.title, alert.message, { seconds: event.durationSeconds });
        return;
      }
      case "channel.shield_mode.begin":
      case "channel.shield_mode.end": {
        useTwitchModerationStore.getState().onShieldModeEvent(event);
        const alert = runtimeStrings().alertShieldMode(
          event.subscriptionType === "channel.shield_mode.begin",
          event.moderatorUserName,
        );
        publishAlert("shield_mode", alert.title, alert.message, { user: event.moderatorUserName });
        return;
      }
      case "automod.message.hold": {
        useTwitchModerationStore.getState().onAutomodHold(event);
        return;
      }
      case "automod.message.update": {
        useTwitchModerationStore.getState().onAutomodUpdate(event);
        return;
      }
      case "channel.unban_request.create": {
        useTwitchModerationStore.getState().onUnbanRequestCreate(event);
        return;
      }
      case "channel.unban_request.resolve": {
        useTwitchModerationStore.getState().onUnbanRequestResolve(event);
        return;
      }
    }
  } catch (err) {
    console.warn(
      "%s", `[twitch] event routing failed (${event.subscriptionType}):`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

async function backfillStreamState(): Promise<void> {
  const revision = liveRevision;
  try {
    const info = await useLiveStreamStore.getState().refresh();
    if (info === null || revision !== liveRevision || !twitchConnection.isRunning()) return;
    await recapService.reconcileStream(info.live, info.startedAtMs ?? undefined);
  } catch (err) {
    console.debug("[twitch] stream recap backfill:", err instanceof Error ? err.message : String(err));
  }
}

export function useTwitchRuntime(dbReady: boolean): void {
  React.useEffect(() => {
    if (!dbReady) return;

    // Subscriptions pro Mount (StrictMode-Cleanup meldet sauber ab);
    // handleChatMessage filtert selbst (isCommandEligible).
    const unsubChat = twitchConnection.subscribeChat((msg) => {
      if (!isCommandEligible(msg)) {
        // Selbst im App-Chatfeld getippte Befehle wirken wie im Twitch-Chat; sonst nichts (keine Loyalität/TTS).
        if (msg.isOwnEcho && msg.isOwnInput) void runOwnCommand(msg);
        return; // YouTube/System/Bot-Antworten → nur Feed (§11)
      }
      void handleChatMessage(msg);
    });
    const unsubEvents = twitchConnection.subscribeEvents((event) => {
      void handleTwitchEvent(event);
    });
    const unsubConnection = useConnectionStore.subscribe((state, previous) => {
      if (state.twitch.api.state === previous.twitch.api.state) return;
      ++liveRevision;
      if (state.twitch.api.state === "connected") void backfillStreamState();
    });
    const unsubVault = securityService.onAvailable(() => {
      void twitchConnection.retryAfterUnlock();
    });
    void twitchConnection.startIfIdle();
    return () => {
      unsubChat();
      unsubEvents();
      unsubConnection();
      unsubVault();
    };
  }, [dbReady]);
}
