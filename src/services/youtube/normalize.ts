/**
 * YouTube-Chat-Normalisierung (§11): liveChat/messages-DTO →
 * NormalizedChatMessage. WICHTIG: YouTube erscheint im gemeinsamen Chat,
 * löst aber KEINE Twitch-Befehls-/Loyalitäts-/Bits-/Kanalpunktepfade aus —
 * isCommandEligible() (contracts/chat.ts) filtert provider !== "twitch".
 *
 * Rollen kommen aus authorDetails (bestätigte Providerdaten):
 * isChatOwner → broadcaster, isChatModerator → moderator, isChatSponsor →
 * subscriber (Mitgliedschaft ≈ Subscriber-Stufe — dokumentierte Äquivalenz,
 * YouTube kennt kein VIP).
 */

import type { ChatRole, NormalizedChatMessage } from "@cactus/contracts";

/** Roh-DTO einer liveChat/messages-Antwort (nur genutzte Felder). */
export interface YoutubeLiveChatMessageDto {
  id?: unknown;
  snippet?: {
    type?: unknown;
    displayMessage?: unknown;
    publishedAt?: unknown;
  };
  authorDetails?: {
    channelId?: unknown;
    displayName?: unknown;
    isChatOwner?: unknown;
    isChatModerator?: unknown;
    isChatSponsor?: unknown;
  };
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

let localSeq = 0;

/**
 * Einzelne Nachricht; null für unbrauchbare/leere Einträge (z. B. reine
 * SuperChat-Systemeinträge ohne displayMessage — nichts erfinden, §07).
 */
export function normalizeYoutubeMessage(
  dto: YoutubeLiveChatMessageDto,
  channelId: string,
  channelName?: string,
): NormalizedChatMessage | null {
  const messageId = str(dto.id);
  if (messageId === "") return null;

  const text = str(dto.snippet?.displayMessage).trim();
  if (text === "") return null;

  const author = dto.authorDetails ?? {};
  const userId = str(author.channelId);
  const displayName = str(author.displayName);

  const roles: ChatRole[] = ["everyone"];
  if (author.isChatOwner === true) roles.push("broadcaster");
  if (author.isChatModerator === true && !roles.includes("broadcaster")) roles.push("moderator");
  if (author.isChatSponsor === true) roles.push("subscriber");

  const publishedRaw = str(dto.snippet?.publishedAt);
  const parsed = Date.parse(publishedRaw);
  const timestampMs = Number.isFinite(parsed) && parsed > 0 ? parsed : Date.now();

  return {
    id: `youtube:${messageId}`,
    provider: "youtube",
    channelId: channelId !== "" ? channelId : "youtube",
    ...(channelName !== undefined && channelName !== "" ? { channelName } : {}),
    messageId,
    userId: userId !== "" ? userId : `youtube-local-${++localSeq}`,
    displayName: displayName !== "" ? displayName : "YouTube-Nutzer",
    roles,
    text,
    timestampMs,
    ...(str(dto.snippet?.type) !== "" && str(dto.snippet?.type) !== "textMessageEvent"
      ? { isSystem: true }
      : {}),
  };
}
