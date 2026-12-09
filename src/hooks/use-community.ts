/**
 * Community-Laufzeit (§16, Hooks-Schicht): zwei Pfade —
 * 1. Chat: Loyalitätspunkte (NUR Twitch-Chat, §11), Giveaway-Teilnahme und Gewinnerantworten.
 * 2. EventSub: Recap-Ereignisse, Sitzungsstart/-ende, Discord-Webhooks.
 *
 * Ehrlichkeit:
 * - grantChatPoints liefert null bei deaktivierter Loyalität (ehrlich „aus",
 *   kein Fehler) — Würfe (DB) werden zur Warnung.
 * - Giveaway-Matching und Antworten verwenden den SQLite-Bestand und
 *   funktionieren auch bei geschlossener Community-Seite.
 * - Recap-Schreiben laufen über recordRecapEventSafely (wirft NIE, §16);
 *   ein fehlender Recap macht ein Follow-Event nicht ungeschehen.
 * - Geschenk-Abos: Twitch sendet pro Transaktion EIN `channel.subscription.gift`
 *   (mit Stückzahl `total`) und pro beschenktem Abo EIN `channel.subscribe` mit
 *   `is_gift=true`. `use-twitch.ts` verwirft die `subscribe`-Zweige bei
 *   `isGift`, sonst erscheint jede Gabe doppelt — als Alert und als Recap.
 *   Die Stückzahl kommt aus dem Geschenk-Event, erfunden wird nichts (§07).
 * - Discord-notify wirft nie und respektiert discord.webhookEnabled +
 *   discord.events (discordService) — kein Webhook-Konfigurations-Raten hier.
 */

import { isCommandEligible, type NormalizedChatMessage, type TwitchEvent } from "@cactus/contracts";
import { giveawaysService } from "@/services/community/giveaways";
import { goalsService } from "@/services/community/goals";
import { loyaltyService } from "@/services/community/loyalty";
import { recordRecapEventSafely, recapService } from "@/services/community/recap";
import { discordService } from "@/services/discord";
import { twitchAuth } from "@/services/twitch/auth";
import { runtimeStrings } from "./runtime-strings";

function warn(scope: string, err: unknown): void {
  console.warn(scope, err instanceof Error ? err.message : String(err));
}

/* ── 1) Chat-Pfad ───────────────────────────────────────────────────── */

export async function runCommunityForChatMessage(msg: NormalizedChatMessage): Promise<void> {
  if (!isCommandEligible(msg)) return;
  try {
    await loyaltyService.grantChatPoints(msg.userId, msg.displayName);
  } catch (err) {
    warn("[community] loyalty grant failed:", err);
  }
  if (msg.isRedemption) return;
  if (msg.text.trim()) {
    try {
      await giveawaysService.recordResponse(msg.userId, msg.timestampMs);
    } catch (err) {
      warn("[community] giveaway response failed:", err);
    }
  }
  await checkGiveawayKeyword(msg);
}

async function checkGiveawayKeyword(msg: NormalizedChatMessage): Promise<void> {
  const trimmed = msg.text.trim();
  if (!trimmed.startsWith("!")) return;
  const token = trimmed.split(/\s+/)[0];
  if (token === undefined) return;
  // Keyword-Vergleich ohne führendes "!" — Verträge/Store können beide Formen tragen.
  const normalizedToken = token.replace(/^!+/, "").toLowerCase();
  if (normalizedToken === "") return;

  try {
    // The generic command hierarchy counts Prime badges as subscribers.
    // Giveaways check the channel-specific subscriber/founder badge instead.
    const isSubscriber = msg.badges?.some((badge) => /^(subscriber|founder)\//.test(badge)) ??
      msg.roles.includes("subscriber");
    await giveawaysService.enterByKeyword(normalizedToken, msg.userId, msg.displayName, isSubscriber);
  } catch (err) {
    warn("[community] giveaway entry failed:", err);
  }
}

/* ── 2) Event-Pfad ──────────────────────────────────────────────────── */

export async function handleTwitchEventForCommunity(event: TwitchEvent): Promise<void> {
  switch (event.subscriptionType) {
    case "stream.online": {
      await recapService.reconcileStream(true, event.startedAtMs, event.atMs)
        .catch((error: unknown) => warn("[community] recap start:", error));
      const channel = await twitchAuth.loadConfig().then((config) => config.channelName).catch(() => "");
      await discordService.notify("stream-live", runtimeStrings().discordStreamLive(channel));
      return;
    }
    case "stream.offline": {
      try {
        await recapService.reconcileStream(false, undefined, event.atMs);
      } catch (err) {
        warn("[community] recap finalize:", err);
      }
      await discordService.notify("stream-offline", runtimeStrings().discordStreamOffline());
      return;
    }
    case "channel.follow":
      await recordRecapEventSafely({
        kind: "follow",
        userId: event.userId,
        displayName: event.userName,
        atMs: event.atMs,
      });
      await goalsService.applyTwitchEvent(event);
      return;
    case "channel.subscribe":
      await recordRecapEventSafely({
        kind: "sub",
        userId: event.userId,
        displayName: event.userName,
        tier: event.tier,
        atMs: event.atMs,
      });
      await goalsService.applyTwitchEvent(event);
      return;
    case "channel.subscription.gift":
      // giftsub hatte bisher KEINEN Schreiber, obwohl alle Konsumenten (Recap-
      // Overlay, Cockpit-Widget, Community-Seite, session-recap-Zähler) seit
      // der Erstaufnahme existierten. Die Stückzahl kommt aus event.total.
      await recordRecapEventSafely({
        kind: "giftsub",
        userId: event.userId,
        displayName: event.userName,
        count: event.count,
        atMs: event.atMs,
      });
      await goalsService.applyTwitchEvent(event);
      return;
    case "channel.cheer":
      await recordRecapEventSafely({
        kind: "bits",
        userId: event.userId,
        displayName: event.userName,
        amount: event.bits,
        atMs: event.atMs,
      });
      await goalsService.applyTwitchEvent(event);
      return;
    case "channel.subscription.message":
      await recordRecapEventSafely({
        kind: "resub",
        userId: event.userId,
        displayName: event.userName,
        // Gesamtmonate, sonst die Dauer des laufenden Abos. Fehlt beides
        // (Payload ohne Feld), bleibt das Feld ungesetzt statt 0 zu schreiben.
        months: event.cumulativeMonths ?? event.durationMonths,
        atMs: event.atMs,
      });
      await goalsService.applyTwitchEvent(event);
      return;
    case "channel.raid":
      if (event.outgoing === true) return; // Recap zählt eingehende Raids
      await recordRecapEventSafely({
        kind: "raid",
        userId: event.fromUserId,
        displayName: event.fromUserName,
        viewers: event.viewers,
        atMs: event.atMs,
      });
      return;
    case "channel.channel_points_custom_reward_redemption.add":
      await recordRecapEventSafely({
        kind: "reward-redemption",
        rewardId: event.rewardId,
        rewardTitle: event.rewardTitle,
        userId: event.userId,
        atMs: event.atMs,
      });
      return;
  }
}
