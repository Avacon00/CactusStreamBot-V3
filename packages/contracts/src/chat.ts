/**
 * Normalisierte Chat-Nachrichten (§06 Datenfluss 1, §11).
 *
 * Rollen, Kanal und Absender stammen aus bestätigten Providerdaten (Badges/Tags),
 * niemals aus frei formulierbaren Chat-Payloads (§11).
 */

export type ChatRole = "everyone" | "subscriber" | "vip" | "moderator" | "broadcaster";

export type ChatProviderId = "twitch" | "youtube";

export const ROLE_HIERARCHY: Record<ChatRole, number> = {
  everyone: 0,
  subscriber: 1,
  vip: 1, // DOKUMENTIERTE EINSCHRÄNKUNG des Originals (§12): VIP und Subscriber gleich gewichtet. Siehe @cactus/core command-policy.
  moderator: 2,
  broadcaster: 3,
};

export interface ChatEmotePosition {
  id: string;
  start: number;
  end: number;
}

/** Bereich eines GIFs in der Nachricht (Codepunkte, Ende einschließlich) und seine Adresse bei GIPHY. */
export interface ChatGif {
  id: string;
  start: number;
  end: number;
  url: string;
}

/** Eine über alle Provider normalisierte Chat-Nachricht. */
export interface NormalizedChatMessage {
  /** Lokale eindeutige ID (provider + messageId abgeleitet); Dedupe-Schlüssel. */
  id: string;
  provider: ChatProviderId;
  channelId: string;
  channelName?: string;
  /** Provider-Message-ID (Twitch IRC "id"-Tag / YouTube liveChatMessage id). */
  messageId: string;
  userId: string;
  displayName: string;
  /** Aus Provider-Badges/-Tags abgeleitet, nie aus Nutzertext. */
  roles: ChatRole[];
  text: string;
  timestampMs: number;
  color?: string;
  badges?: string[];
  /** Erste Twitch-Emote-ID aus dem IRC `emotes`-Tag (für emote-gigantify). */
  firstEmoteId?: string;
  /** Alle Twitch-Emote-Bereiche aus dem IRC `emotes`-Tag. */
  emotes?: ChatEmotePosition[];
  /** Twitch-GIFs aus dem IRC `gifs`-Tag; im Text steht an der Stelle nur „[Titel]“. */
  gifs?: ChatGif[];
  /** Nur Twitch: Cheer-Bits. YouTube löst KEINE Bits-Pfade aus (§11). */
  bits?: number;
  /** Kanalpunkte-Redemption mit Texteingabe (§13). */
  isRedemption?: boolean;
  /** System-/Automod-Hinweis, keine Nutzernachricht. */
  isSystem?: boolean;
  /** Twitch-`msg-id` bei System-Meldungen (z. B. slow_on, followers_off); nur zur Anzeige übersetzt. */
  noticeId?: string;
  /**
   * Lokal eingeblendete EIGENE Nachricht, die diese App gesendet hat (16.11.2026).
   * Twitch schickt dem sendenden Socket kein Echo — ohne Einblendung fehlten
   * eigene Nachrichten und Bot-Antworten im Chat-Feed. Löst nie Befehle,
   * Moderation, Loyalität oder TTS aus (sonst reagierte der Bot auf sich selbst).
   */
  isOwnEcho?: boolean;
  /**
   * Nur bei `isOwnEcho`: Diese Zeile hat die Person am Rechner selbst im Chatfeld der App getippt
   * (keine automatische Bot-Antwort). Solche Zeilen dürfen Chat-Befehle auslösen — wie dieselbe
   * Eingabe im Twitch-Chat. Bot-Antworten beginnen nie mit einem Befehlspräfix (neutralizeCommandPrefix).
   */
  isOwnInput?: boolean;
}

/**
 * YouTube-Nachrichten erscheinen im gemeinsamen Chat, dürfen aber nicht stillschweigend
 * dieselben Twitch-Befehls-/Loyalitäts-/Bits-/Kanalpunktepfade auslösen (§11).
 */
export function isCommandEligible(msg: NormalizedChatMessage): boolean {
  return msg.provider === "twitch" && !msg.isSystem && !msg.isOwnEcho;
}

/** Löschung durch Twitch (IRC CLEARMSG/CLEARCHAT), zugeordnet über Provider-IDs. */
export type ChatRemoval =
  | { kind: "message"; messageId: string }
  | { kind: "user"; userId: string; channelId: string; channelName: string }
  | { kind: "all"; channelId: string; channelName: string };

/** Fällt diese Nachricht unter die Löschung? Nur Twitch; „alle" lässt Systemhinweise stehen. */
export function isRemovedBy(msg: NormalizedChatMessage, removal: ChatRemoval): boolean {
  if (msg.provider !== "twitch") return false;
  if (removal.kind === "message") return msg.messageId === removal.messageId;
  // Lokal eingeblendete eigene Nachrichten tragen statt der Raum-ID den Kanalnamen.
  if (msg.channelId !== removal.channelId && msg.channelName !== removal.channelName) return false;
  return removal.kind === "user" ? msg.userId === removal.userId : msg.isSystem !== true;
}
