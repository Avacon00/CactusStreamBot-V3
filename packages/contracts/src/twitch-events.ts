/**
 * Twitch-EventSub-Ereignisse (§11) als discriminated unions.
 *
 * Doppelte Events dürfen Aktionen nicht unbeabsichtigt mehrfach auslösen —
 * Dedupe-Schlüssel ist die Event-ID aus dem Provider.
 */

export interface TwitchEventBase {
  /** EventSub event id — Dedupe-Schlüssel. */
  eventId: string;
  subscriptionType: string;
  atMs: number;
}

export interface StreamOnlineEvent extends TwitchEventBase {
  subscriptionType: "stream.online";
  broadcasterUserId: string;
  type: "live";
  startedAtMs?: number;
}

export interface StreamOfflineEvent extends TwitchEventBase {
  subscriptionType: "stream.offline";
  broadcasterUserId: string;
}

export interface ChannelFollowEvent extends TwitchEventBase {
  subscriptionType: "channel.follow";
  userId: string;
  userName: string;
}

export interface ChannelSubscribeEvent extends TwitchEventBase {
  subscriptionType: "channel.subscribe";
  userId: string;
  userName: string;
  tier: string;
  isGift: boolean;
}

export interface ChannelResubscriptionMessageEvent extends TwitchEventBase {
  subscriptionType: "channel.subscription.message";
  userId: string;
  userName: string;
  message: string;
  /**
   * `event.tier` — "1000" | "2000" | "3000" | "Prime". Fehlt das Feld in der
   * Payload, bleibt es ungesetzt (keine erfundene Stufe).
   */
  tier?: string;
  /** `event.cumulative_months` — Gesamtmonate des Abos in diesem Kanal. */
  cumulativeMonths?: number;
  /** `event.duration_months` — Dauer des gerade laufenden Abos in Monaten. */
  durationMonths?: number;
  /**
   * `event.streak_months` — zusammenhängende Monate. Twitch liefert das Feld
   * null, wenn der Subscriber die Angabe verweigert → Feld bleibt dann weg.
   */
  streakMonths?: number;
}

/**
 * Geschenk-Abo: `event.total` ist die Stückzahl, `event.tier` die geschenkte
 * Stufe. Anonyme Gaben liefern null in user_id/user_login/user_name — dann
 * userId "" und userName "anonymous" (dieselbe Regel wie channel.cheer, kein
 * erfundener Name).
 *
 * Grenze: dieser EventSub-Typ hat weder Monate noch ein plan-Feld. Die
 * Feldliste der Doku ist user_*, broadcaster_*, total, tier, cumulative_total,
 * is_anonymous — wer "Monate bei der Gabe" sieht, erfindet sie.
 */
export interface ChannelSubscriptionGiftEvent extends TwitchEventBase {
  subscriptionType: "channel.subscription.gift";
  userId: string;
  userName: string;
  tier?: string;
  /** `event.total` — Anzahl geschenkter Abos. */
  count: number;
  /**
   * `event.cumulative_total` — Lebenszeit-Gaben desselben Nutzers im Kanal.
   * Fehlt bei anonymen Gaben oder Opt-Out.
   */
  cumulativeTotal?: number;
  isAnonymous: boolean;
}

export interface NativePollChoice {
  id: string;
  title: string;
  /** Summe aller Stimmarten (`votes` aus der Twitch-Payload). */
  votes: number;
}

export interface NativePredictionOutcome {
  id: string;
  title: string;
  /** Teilnehmerzahl (`users`). */
  users: number;
  /** Gesetzte Kanalpunkte (`channel_points`). */
  channelPoints: number;
}

interface ChannelPollEventBase extends TwitchEventBase {
  broadcasterUserId: string;
  pollId: string;
  title: string;
  choices: NativePollChoice[];
  startedAtMs?: number;
  endsAtMs?: number;
  endedAtMs?: number;
}

/** Native Twitch-Umfrage (nicht die lokale SQLite-Umfrage der Community-Seite). */
export interface ChannelPollBeginEvent extends ChannelPollEventBase {
  subscriptionType: "channel.poll.begin";
}

export interface ChannelPollProgressEvent extends ChannelPollEventBase {
  subscriptionType: "channel.poll.progress";
}

export interface ChannelPollEndEvent extends ChannelPollEventBase {
  subscriptionType: "channel.poll.end";
  /**
   * `event.status` unverändert weitergereicht: completed | archived |
   * terminated. Fehlt das Feld in der Payload, ist der String leer.
   */
  status: string;
}

interface ChannelPredictionEventBase extends TwitchEventBase {
  broadcasterUserId: string;
  predictionId: string;
  title: string;
  outcomes: NativePredictionOutcome[];
  startedAtMs?: number;
  locksAtMs?: number;
  lockedAtMs?: number;
  endedAtMs?: number;
}

/** Native Twitch-Prediction (Kanalpunkte) — Gegenstück zur lokalen Prediction. */
export interface ChannelPredictionBeginEvent extends ChannelPredictionEventBase {
  subscriptionType: "channel.prediction.begin";
}

export interface ChannelPredictionProgressEvent extends ChannelPredictionEventBase {
  subscriptionType: "channel.prediction.progress";
}

export interface ChannelPredictionLockEvent extends ChannelPredictionEventBase {
  subscriptionType: "channel.prediction.lock";
}

export interface ChannelPredictionEndEvent extends ChannelPredictionEventBase {
  subscriptionType: "channel.prediction.end";
  /** `event.status` unverändert weitergereicht: resolved | canceled. */
  status: string;
  /** `event.winning_outcome_id` — bei abgebrochener Prediction ungesetzt. */
  winningOutcomeId?: string;
}

export interface ChannelCheerEvent extends TwitchEventBase {
  subscriptionType: "channel.cheer";
  userId: string;
  userName: string;
  bits: number;
  message: string;
}

export interface RedemptionEvent extends TwitchEventBase {
  subscriptionType: "channel.channel_points_custom_reward_redemption.add";
  id: string;
  userId: string;
  userName: string;
  rewardId: string;
  rewardTitle: string;
  /** Zuschauertext bei Belohnungen mit Texteingabe (§13). */
  userInput?: string;
  status: "unfulfilled" | "fulfilled" | "canceled";
}

export interface RaidEvent extends TwitchEventBase {
  subscriptionType: "channel.raid";
  fromUserId: string;
  fromUserName: string;
  viewers: number;
  /**
   * Zielkanal-Login des Raids (Twitch liefert `to_broadcaster_user_login`).
   * Bei AUSGEHENDEN Raids (from = eigener Kanal) identifiziert dieses Feld
   * das Raid-Ziel — Grundlage für das raid-outgoing-Overlay (§15).
   * Optional: ältere Mappings/Ereignisse ohne Zielangabe bleiben gültig.
   */
  toUserName?: string;
  /**
   * true = ausgehender Raid (from = eigener Kanal). Twitch liefert beide
   * Richtungen über zwei getrennte Abos (16.11.2026); eingehende Raids lösen
   * Alert und Recap aus, ausgehende nur das raid-outgoing-Overlay.
   */
  outgoing?: boolean;
}

export interface ChannelAdBreakBeginEvent extends TwitchEventBase {
  subscriptionType: "channel.ad_break.begin";
  durationSeconds: number;
  isAutomatic: boolean;
  startedAtMs?: number;
}

export interface ChannelShoutoutCreateEvent extends TwitchEventBase {
  subscriptionType: "channel.shoutout.create";
  toUserId: string;
  toUserName: string;
  viewerCount: number;
}

export interface ChannelHypeTrainEvent extends TwitchEventBase {
  subscriptionType:
    | "channel.hype_train.begin"
    | "channel.hype_train.progress"
    | "channel.hype_train.end";
  trainId?: string;
  level: number;
  total: number;
  /** Punkte im aktuellen Level; im Ende-Ereignis nicht vorhanden. */
  progress?: number;
  goal: number;
  /** Ablaufzeit des Hype Trains (EventSub v2 `expires_at`); fehlt beim Ende-Ereignis. */
  expiresAtMs?: number;
}

export interface ChannelShieldModeEvent extends TwitchEventBase {
  subscriptionType: "channel.shield_mode.begin" | "channel.shield_mode.end";
  moderatorUserName: string;
}

export interface AutomodMessageHoldEvent extends TwitchEventBase {
  subscriptionType: "automod.message.hold";
  messageId: string;
  userId: string;
  userName: string;
  text: string;
  reason: string;
  level?: number;
}

export interface AutomodMessageUpdateEvent extends TwitchEventBase {
  subscriptionType: "automod.message.update";
  messageId: string;
  userId: string;
  userName: string;
  status: string;
  moderatorUserName?: string;
}

export interface ChannelUnbanRequestCreateEvent extends TwitchEventBase {
  subscriptionType: "channel.unban_request.create";
  requestId: string;
  userId: string;
  userName: string;
  text: string;
}

export interface ChannelUnbanRequestResolveEvent extends TwitchEventBase {
  subscriptionType: "channel.unban_request.resolve";
  requestId: string;
  userId: string;
  userName: string;
  status: string;
  resolutionText?: string;
  moderatorUserName?: string;
}

export type TwitchEvent =
  | StreamOnlineEvent
  | StreamOfflineEvent
  | ChannelFollowEvent
  | ChannelSubscribeEvent
  | ChannelResubscriptionMessageEvent
  | ChannelSubscriptionGiftEvent
  | ChannelCheerEvent
  | RedemptionEvent
  | RaidEvent
  | ChannelPollBeginEvent
  | ChannelPollProgressEvent
  | ChannelPollEndEvent
  | ChannelPredictionBeginEvent
  | ChannelPredictionProgressEvent
  | ChannelPredictionLockEvent
  | ChannelPredictionEndEvent
  | ChannelAdBreakBeginEvent
  | ChannelShoutoutCreateEvent
  | ChannelHypeTrainEvent
  | ChannelShieldModeEvent
  | AutomodMessageHoldEvent
  | AutomodMessageUpdateEvent
  | ChannelUnbanRequestCreateEvent
  | ChannelUnbanRequestResolveEvent;

/**
 * Liste der tatsächlich abonnierten Typen — sie muss zu SUBSCRIPTIONS in
 * `src/services/twitch/eventsub.ts` passen (dort wird sie exportiert und im
 * Test gegen die Zahl der Helix-Aufrufe geprüft).
 */
export const TWITCH_SUBSCRIPTION_TYPES = [
  "stream.online",
  "stream.offline",
  "channel.follow",
  "channel.subscribe",
  "channel.subscription.message",
  "channel.subscription.gift",
  "channel.cheer",
  "channel.channel_points_custom_reward_redemption.add",
  "channel.raid",
  "channel.poll.begin",
  "channel.poll.progress",
  "channel.poll.end",
  "channel.prediction.begin",
  "channel.prediction.progress",
  "channel.prediction.lock",
  "channel.prediction.end",
  "channel.ad_break.begin",
  "channel.shoutout.create",
  "channel.hype_train.begin",
  "channel.hype_train.progress",
  "channel.hype_train.end",
  "channel.shield_mode.begin",
  "channel.shield_mode.end",
  "automod.message.hold",
  "automod.message.update",
  "channel.unban_request.create",
  "channel.unban_request.resolve",
] as const;

/** API-Rechte nur für jeweils aktivierte Funktionen anfordern (§11). */
export type TwitchFeature =
  | "chat"
  | "tts-rewards"
  | "moderation"
  | "predictions-polls"
  | "clips"
  | "stream-info"
  | "chat-commands"
  | "raids";

/**
 * Scope-Begründung je Eintrag (jeder Scope gehört zu einem realen Aufruf oder
 * EventSub-Abo in src/services/twitch/{api,chat,eventsub}.ts):
 * - chat:read / chat:edit — IRC-Chat lesen & senden.
 * - channel:read:redemptions — Redemptions & GET channel_points/custom_rewards.
 * - moderation: Chat-Nachrichten löschen (`moderator:manage:chat_messages`),
 *   Bans/Timeouts (`moderator:manage:banned_users`), AutoMod Queue
 *   (`moderator:manage:automod`), AutoMod-Einstellungen (`moderator:manage:automod_settings`), Entbann-Anfragen
 *   (`moderator:manage:unban_requests`), Shield-Mode (`moderator:manage:shield_mode`)
 *   und Shoutouts (`moderator:manage:shoutouts`).
 * - predictions-polls: read-Scopes für die Poll-/Prediction-Abos, manage-Scopes für
 *   `POST/PATCH polls` und `POST/PATCH predictions` (offizielle Umfragen/Vorhersagen).
 * - clips: `clips:edit` für `twitchApi.createClip()` (!clip).
 * - stream-info: `channel:manage:broadcast` für `PATCH channels` (Titel/Kategorie).
 * - chat-commands: nur für Slash-Befehle im App-Chat — Rollen (`channel:manage:moderators`, `channel:manage:vips`),
 *   Werbung (`channel:edit:commercial`), Verwarnen und Überwachen (`moderator:manage:warnings`,
 *   `moderator:manage:suspicious_users`), das eigene Konto (`user:manage:chat_color`, `user:manage:whispers`,
 *   `user:manage:blocked_users`) und `user:write:chat` für `/pin`. Eigene Gruppe, damit Token ohne diese Rechte die
 *   übrigen Funktionen unverändert nutzen.
 * - raids: `channel:manage:raids` für `POST/DELETE raids` (`!raid`, Raid starten/abbrechen).
 */
export const FEATURE_SCOPES: Record<TwitchFeature, string[]> = {
  chat: ["chat:read", "chat:edit"],
  "tts-rewards": ["channel:read:redemptions"],
  moderation: [
    "moderator:manage:chat_messages",
    "moderator:manage:banned_users",
    "moderator:manage:automod",
    "moderator:manage:automod_settings",
    "moderator:manage:unban_requests",
    "moderator:manage:shield_mode",
    "moderator:manage:shoutouts",
    "moderator:manage:chat_settings",
    "moderator:manage:announcements",
    "moderator:read:automod_settings",
  ],
  "predictions-polls": [
    "channel:read:polls",
    "channel:read:predictions",
    "channel:manage:polls",
    "channel:manage:predictions",
  ],
  clips: ["clips:edit"],
  "stream-info": ["channel:manage:broadcast"],
  "chat-commands": [
    "channel:manage:moderators",
    "channel:manage:vips",
    "channel:edit:commercial",
    "moderator:manage:warnings",
    "moderator:manage:suspicious_users",
    "user:manage:chat_color",
    "user:manage:whispers",
    "user:manage:blocked_users",
    "user:write:chat",
  ],
  raids: ["channel:manage:raids"],
};

/**
 * Funktionen, die schon die Erstanmeldung bekommt: Chat und die Kanalpunkte-Ereignisse. Beides sind Lese- bzw.
 * Chat-Rechte ohne Verwaltungsmacht über den Kanal.
 */
export const BASE_TWITCH_FEATURES: readonly TwitchFeature[] = ["chat", "tts-rewards"];

/**
 * Funktionen mit Verwaltungsrechten (moderieren, Titel ändern, Raid starten …). Sie werden erst beim Freischalten
 * angefordert (Audit 07, §11): ein verlorenes Token kann dann nur, was die Streamerin ausdrücklich erlaubt hat.
 */
export const OPTIONAL_TWITCH_FEATURES: readonly TwitchFeature[] = [
  "moderation",
  "predictions-polls",
  "clips",
  "stream-info",
  "chat-commands",
  "raids",
];

/**
 * Lese-Rechte für die Basis-Ereignisse (nur zuschauen, nichts verwalten):
 * - channel:read:subscriptions → channel.subscribe / message / gift
 * - bits:read → channel.cheer
 * - moderator:read:followers → channel.follow v2
 * - channel:read:hype_train → channel.hype_train.*
 * - channel:read:ads → channel.ad_break.begin
 */
const BASE_EVENT_SCOPES: readonly string[] = [
  "channel:read:subscriptions",
  "bits:read",
  "moderator:read:followers",
  "channel:read:hype_train",
  "channel:read:ads",
];

/** Alles, was die Erstanmeldung anfordert: Chat, Kanalpunkte und die Lese-Rechte der Basis-Ereignisse. */
export const BASE_TWITCH_SCOPES: readonly string[] = [
  ...new Set([...BASE_TWITCH_FEATURES.flatMap((feature) => FEATURE_SCOPES[feature]), ...BASE_EVENT_SCOPES]),
];
