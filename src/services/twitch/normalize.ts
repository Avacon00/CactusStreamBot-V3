/**
 * IRC-Normalisierung (§06 Datenfluss 1, §11): Twitch-IRC-Zeilen mit Tags →
 * NormalizedChatMessage. Rollen stammen AUS BADGES/TAGS (bestätigte Provider-
 * daten), niemals aus dem Nutzertext. Reine Funktionen — ohne Socket, testbar.
 *
 * Abgedeckt: PRIVMSG (Nutzernachricht, inkl. Cheer-Bits und Kanalpunkte-
 * Redemption via `custom-reward-id`-Tag) und USERNOTICE (Systemmeldung, z. B.
 * Sub/Resub — isSystem=true, löst keine Befehlspfade aus).
 */

import type { ChatEmotePosition, ChatGif, ChatRemoval, ChatRole, NormalizedChatMessage } from "@cactus/contracts";

/** Twitch-Tag-Escapes (\s = Leerzeichen, \: = Semikolon, …). */
function unescapeTag(value: string): string {
  const escapes: Record<string, string> = { s: " ", ":": ";", "\\": "\\", r: "\r", n: "\n" };
  return value.replace(/\\([s:\\rn])/g, (_, key: string) => escapes[key]!);
}

/** Zerlegt "@tags :prefix COMMAND params :trailing" in seine Teile. */
export interface IrcLine {
  tags: Map<string, string>;
  /** Nick des Senders (aus dem Prefix, vor "!"), falls vorhanden. */
  nick: string | null;
  command: string;
  /** Mittlere Parameter (ohne trailing). */
  params: string[];
  /** Trailing-Parameter (nach " :"), unescaped für Textfelder. */
  trailing: string | null;
}

export function parseIrcLine(line: string): IrcLine | null {
  let rest = line;
  const tags = new Map<string, string>();
  if (rest.startsWith("@")) {
    const space = rest.indexOf(" ");
    if (space < 0) return null;
    const tagPart = rest.slice(1, space);
    rest = rest.slice(space + 1);
    for (const pair of tagPart.split(";")) {
      if (pair === "") continue;
      const eq = pair.indexOf("=");
      if (eq < 0) {
        tags.set(pair, "");
      } else {
        tags.set(pair.slice(0, eq), unescapeTag(pair.slice(eq + 1)));
      }
    }
  }

  let nick: string | null = null;
  if (rest.startsWith(":")) {
    const space = rest.indexOf(" ");
    if (space < 0) return null;
    const prefix = rest.slice(1, space);
    rest = rest.slice(space + 1);
    const bang = prefix.indexOf("!");
    nick = (bang >= 0 ? prefix.slice(0, bang) : prefix).toLowerCase();
  }

  const trailingIdx = rest.indexOf(" :");
  let trailing: string | null = null;
  if (rest.startsWith(":")) {
    trailing = rest.slice(1);
    rest = "";
  } else if (trailingIdx >= 0) {
    trailing = rest.slice(trailingIdx + 2);
    rest = rest.slice(0, trailingIdx);
  }

  const parts = rest.split(" ").filter((p) => p !== "");
  const command = (parts.shift() ?? "").toUpperCase();
  if (command === "") return null;
  return { tags, nick, command, params: parts, trailing };
}

/**
 * Badge-Liste ("broadcaster/1,subscriber/12") und Tags → Rollen-Hierarchie-Bestandteile. Abo-Rechte gibt nur ein
 * Abo DIESES Kanals (Badge `subscriber`/`founder` oder Tag `subscriber=1`); `premium` ist Twitch Prime, ein
 * globales Badge ohne Bezug zum Kanal (Audit M1).
 */
function rolesFromBadges(badges: readonly string[], userType: string, subscriberTag: string): ChatRole[] {
  const roles: ChatRole[] = ["everyone"];
  for (const badge of badges) {
    const name = badge.split("/")[0] ?? "";
    if (name === "broadcaster" && !roles.includes("broadcaster")) roles.push("broadcaster");
    else if (name === "moderator" && !roles.includes("moderator")) roles.push("moderator");
    else if (name === "vip" && !roles.includes("vip")) roles.push("vip");
    else if ((name === "subscriber" || name === "founder") && !roles.includes("subscriber")) {
      roles.push("subscriber");
    }
  }
  if (subscriberTag === "1" && !roles.includes("subscriber")) roles.push("subscriber");
  // user-type=mod als Sicherheitsnetz, falls Badge fehlt (Provider-Tag, §11).
  if (userType === "mod" && !roles.includes("moderator")) roles.push("moderator");
  return roles;
}

/** CTCP-ACTION (/me) entpacken; andere CTCP-Wrapper bleiben sichtbar. */
function cleanText(raw: string): string {
  if (raw.startsWith("\x01ACTION ") && raw.endsWith("\x01")) {
    return raw.slice(8, -1);
  }
  return raw;
}

let localSeq = 0;

/**
 * Präfix der lokalen Ersatz-ID für Nachrichten ohne `id`-Tag. Solche IDs sind
 * für Helix wertlos: ein Delete damit scheitert garantiert mit HTTP 400
 * (Befund 11.11.). Aufrufer prüfen das vor Provider-Aktionen.
 */
const SYNTHETIC_MESSAGE_ID_PREFIX = "local-";

/** true, wenn die ID NICHT vom Provider stammt (keine Helix-Aktion möglich). */
export function isSyntheticMessageId(messageId: string): boolean {
  return messageId.startsWith(SYNTHETIC_MESSAGE_ID_PREFIX);
}

function parseEmotePositions(emotesTag: string): ChatEmotePosition[] {
  if (!emotesTag) return [];
  const positions: ChatEmotePosition[] = [];
  for (const part of emotesTag.split("/")) {
    const colon = part.indexOf(":");
    if (colon <= 0) continue;
    const id = part.slice(0, colon).trim();
    const ranges = part.slice(colon + 1);
    if (!id || !ranges) continue;
    for (const range of ranges.split(",")) {
      const dash = range.indexOf("-");
      if (dash <= 0) continue;
      const start = Number.parseInt(range.slice(0, dash), 10);
      const end = Number.parseInt(range.slice(dash + 1), 10);
      if (Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end >= start) {
        positions.push({ id, start, end });
      }
    }
  }
  return positions.sort((a, b) => a.start - b.start);
}

/** Nur HTTPS-Adressen von GIPHY: Die App lädt sonst, was immer in der Zeile steht. */
function isGiphyUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith(".giphy.com");
  } catch {
    return false;
  }
}

/** `gifs`-Tag: `start-ende|id|adresse`, mehrere durch Komma. Die Adresse bleibt unverändert (Vorgabe von Twitch). */
function parseGifPositions(gifsTag: string): ChatGif[] {
  const gifs: ChatGif[] = [];
  // Adressen dürfen selbst Kommas enthalten: getrennt wird nur vor dem nächsten Bereich.
  for (const part of gifsTag.split(/,(?=\d+-\d+\|)/)) {
    const match = /^(\d+)-(\d+)\|([^|]+)\|(.+)$/.exec(part);
    if (!match) continue;
    const [, from, to, id, url] = match as unknown as [string, string, string, string, string];
    const start = Number(from);
    const end = Number(to);
    if (end >= start && isGiphyUrl(url)) gifs.push({ id, start, end, url });
  }
  return gifs.sort((a, b) => a.start - b.start);
}

/**
 * PRIVMSG/USERNOTICE → NormalizedChatMessage; null für alles andere oder
 * unbrauchbare Zeilen (kein id-Tag → lokale Sequenz-ID, Dedupe bleibt sicher,
 * da diese IDs pro Sitzung eindeutig sind).
 */
export function normalizeIrcMessage(
  line: IrcLine,
  fallbackChannel: string,
): NormalizedChatMessage | null {
  if (line.command !== "PRIVMSG" && line.command !== "USERNOTICE") return null;

  const tags = line.tags;
  const providerMessageId = tags.get("id");
  const messageId =
    providerMessageId !== undefined && providerMessageId !== ""
      ? providerMessageId
      : `${SYNTHETIC_MESSAGE_ID_PREFIX}${++localSeq}`;

  const badgesRaw = tags.get("badges") ?? "";
  const badges = badgesRaw === "" ? [] : badgesRaw.split(",");
  const roles = rolesFromBadges(badges, tags.get("user-type") ?? "", tags.get("subscriber") ?? "");

  const channelRaw = line.params[0] ?? `#${fallbackChannel}`;
  const channelName = channelRaw.startsWith("#") ? channelRaw.slice(1) : channelRaw;

  const userId = tags.get("user-id") ?? line.nick ?? "";
  const displayName = tags.get("display-name") ?? (line.nick ?? userId);

  const sentTs = Number.parseInt(tags.get("tmi-sent-ts") ?? "", 10);
  const timestampMs = Number.isFinite(sentTs) && sentTs > 0 ? sentTs : Date.now();

  const isUserNotice = line.command === "USERNOTICE";
  // USERNOTICE: System-Text hat Vorrang (z. B. Resub-Meldung); trailing ist
  // die optionale Begleitnachricht des Nutzers.
  // Ankündigungen (msg-id=announcement) senden `system-msg=` LEER mit dem Text als trailing: ein
  // `??` ließ sie verschwinden — deshalb zählt „leer“ wie „fehlt“.
  const text = isUserNotice
    ? ((tags.get("system-msg") ?? "").trim() || (line.trailing ?? "").trim())
    : cleanText(line.trailing ?? "");

  if (text === "") return null; // leere Systemmeldungen sind keine Nachrichten

  const bitsRaw = tags.get("bits");
  const bits = bitsRaw !== undefined ? Number.parseInt(bitsRaw, 10) : undefined;
  const emotesTag = tags.get("emotes") ?? "";
  const firstEmotePart = emotesTag.split("/")[0] ?? "";
  const firstEmoteId = firstEmotePart.split(":")[0]?.trim() ?? "";
  const emotes = isUserNotice ? [] : parseEmotePositions(emotesTag);
  const gifs = isUserNotice ? [] : parseGifPositions(tags.get("gifs") ?? "");

  const message: NormalizedChatMessage = {
    id: `twitch:${messageId}`,
    provider: "twitch",
    channelId: tags.get("room-id") ?? channelName,
    channelName,
    messageId,
    userId,
    displayName,
    roles,
    text,
    timestampMs,
    ...(tags.has("color") && tags.get("color") !== "" ? { color: tags.get("color") } : {}),
    ...(badges.length > 0 ? { badges } : {}),
    ...(firstEmoteId !== "" ? { firstEmoteId } : {}),
    ...(emotes.length > 0 ? { emotes } : {}),
    ...(gifs.length > 0 ? { gifs } : {}),
    ...(bits !== undefined && Number.isFinite(bits) && bits > 0 ? { bits } : {}),
    ...(tags.has("custom-reward-id") ? { isRedemption: true } : {}),
    ...(isUserNotice ? { isSystem: true } : {}),
    ...(isUserNotice && (tags.get("msg-id") ?? "") !== "" ? { noticeId: tags.get("msg-id") } : {}),
  };
  return message;
}

/**
 * CLEARMSG (eine Nachricht) und CLEARCHAT (ein Nutzer oder der ganze Chat) → Löschauftrag; null für alles andere
 * oder wenn die nötigen IDs fehlen (nie nach Namen löschen).
 */
export function normalizeIrcRemoval(line: IrcLine, fallbackChannel: string): ChatRemoval | null {
  if (line.command === "CLEARMSG") {
    const messageId = line.tags.get("target-msg-id") ?? "";
    return messageId !== "" ? { kind: "message", messageId } : null;
  }
  if (line.command !== "CLEARCHAT") return null;
  const channelRaw = line.params[0] ?? `#${fallbackChannel}`;
  const channelName = channelRaw.startsWith("#") ? channelRaw.slice(1) : channelRaw;
  const channelId = line.tags.get("room-id") ?? channelName;
  const userId = line.tags.get("target-user-id") ?? "";
  if (userId !== "") return { kind: "user", userId, channelId, channelName };
  // Ein genannter Nutzer ohne ID ist kein "ganzen Chat leeren".
  if ((line.trailing ?? "").trim() !== "") return null;
  return { kind: "all", channelId, channelName };
}
