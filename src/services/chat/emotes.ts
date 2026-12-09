/**
 * Chat-Emote-Auflösung für Twitch (statisch + animiertes GIF), 7TV und BetterTTV (BTTV).
 *
 * - Twitch-native Emotes nutzen die offiziellen `emotes`-Tag-Positionen und laden
 *   über `emoticons/v2/{id}/default/dark/2.0`, sodass animierte Twitch-Emotes automatisch
 *   als GIF ausgeliefert werden.
 * - 7TV v3 und BTTV v3 werden einmalig (global + optional Kanal) im Hintergrund geladen
 *   und gepuffert; Offline- oder Testläufe fallen ohne Fehler auf das Grundset zurück.
 */

import type { ChatEmotePosition, ChatGif } from "@cactus/contracts";

type EmoteProvider = "twitch" | "7tv" | "bttv";

export interface ResolvedEmote {
  code: string;
  url: string;
  provider: EmoteProvider;
}

export type ChatMessageSegment =
  | { type: "text"; text: string }
  | { type: "emote"; code: string; url: string; provider: EmoteProvider }
  | { type: "gif"; url: string; title: string };

export function twitchEmoteUrl(id: string): string {
  return `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(id)}/default/dark/2.0`;
}

const BUILTIN_EMOTES: ReadonlyArray<ResolvedEmote> = [
  { code: "Kappa", url: twitchEmoteUrl("25"), provider: "twitch" },
  { code: "LUL", url: twitchEmoteUrl("425618"), provider: "twitch" },
  { code: "HeyGuys", url: twitchEmoteUrl("30259"), provider: "twitch" },
  { code: "BibleThump", url: twitchEmoteUrl("86"), provider: "twitch" },
  { code: "NotLikeThis", url: twitchEmoteUrl("58765"), provider: "twitch" },
  { code: "VoHiYo", url: twitchEmoteUrl("81274"), provider: "twitch" },
  { code: "PogChamp", url: twitchEmoteUrl("305954156"), provider: "twitch" },
  { code: "KEKW", url: "https://cdn.betterttv.net/emote/5e9c6c187e090362f8b0b9e8/2x.webp", provider: "bttv" },
  { code: "OMEGALUL", url: "https://cdn.betterttv.net/emote/583089f4737a8e61abb0186b/2x.webp", provider: "bttv" },
  { code: "monkaS", url: "https://cdn.betterttv.net/emote/56e9f494fff3cc5c35e5287e/2x.webp", provider: "bttv" },
  { code: "peepoHappy", url: "https://cdn.betterttv.net/emote/5a5e0e8d80f53150a54ff2b8/2x.webp", provider: "bttv" },
  { code: "peepoClap", url: "https://cdn.betterttv.net/emote/5d38eee592fc550c2d5996b8/2x.webp", provider: "bttv" },
  { code: "catJAM", url: "https://cdn.betterttv.net/emote/5f1b0186cf6d2144653d2970/2x.webp", provider: "bttv" },
  { code: "Clap", url: "https://cdn.betterttv.net/emote/55b6f480e66682f576dd94f5/2x.webp", provider: "bttv" },
  { code: "EZ", url: "https://cdn.betterttv.net/emote/5590b223b344e2c42a9e28e3/2x.webp", provider: "bttv" },
  { code: "GG", url: "https://cdn.7tv.app/emote/60ae958e229664e8667ae667/2x.webp", provider: "7tv" },
];

export function createBuiltinEmoteMap(): Map<string, ResolvedEmote> {
  const map = new Map<string, ResolvedEmote>();
  for (const emote of BUILTIN_EMOTES) {
    map.set(emote.code, emote);
  }
  return map;
}

const emoteCache = new Map<string, Promise<Map<string, ResolvedEmote>>>();

function parse7tvList(data: unknown, out: Map<string, ResolvedEmote>): void {
  if (!data || typeof data !== "object") return;
  const record = data as Record<string, unknown>;
  const direct = Array.isArray(record.emotes) ? record.emotes : null;
  const nested = record.emote_set && typeof record.emote_set === "object"
    ? (record.emote_set as Record<string, unknown>).emotes
    : null;
  const list = Array.isArray(direct) ? direct : Array.isArray(nested) ? nested : [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (!id || !name) continue;
    out.set(name, {
      code: name,
      url: `https://cdn.7tv.app/emote/${encodeURIComponent(id)}/2x.webp`,
      provider: "7tv",
    });
  }
}

function parseBttvList(list: unknown, out: Map<string, ResolvedEmote>): void {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    const code = typeof entry.code === "string" ? entry.code.trim() : "";
    if (!id || !code) continue;
    out.set(code, {
      code,
      url: `https://cdn.betterttv.net/emote/${encodeURIComponent(id)}/2x.webp`,
      provider: "bttv",
    });
  }
}

/** Nach einem Netzfehler wird der Cache-Eintrag nach dieser Zeit verworfen, damit Emotes später doch noch laden. */
const EMOTE_RETRY_AFTER_MS = 60_000;

async function fetchJsonSafe(url: string, onTransientFailure?: () => void): Promise<unknown> {
  if (typeof fetch !== "function") return null;
  try {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 3500) : null;
    try {
      const response = await fetch(url, controller ? { signal: controller.signal } : undefined);
      if (!response.ok) {
        // 404 heißt „dieser Kanal hat dort keine Emotes" (endgültig); 5xx/429 sind vorübergehend.
        if (response.status >= 500 || response.status === 429) onTransientFailure?.();
        return null;
      }
      return await response.json();
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  } catch {
    onTransientFailure?.();
    return null;
  }
}

/**
 * Lädt 7TV- und BTTV-Emotes (global + optional Twitch-Kanal-Set) mit In-Memory-Cache.
 */
export function loadThirdPartyEmotes(twitchChannelId?: string): Promise<Map<string, ResolvedEmote>> {
  const key = twitchChannelId?.trim() || "__global__";
  const cached = emoteCache.get(key);
  if (cached) return cached;

  let transientFailure = false;
  const markFailure = (): void => {
    transientFailure = true;
  };
  const task = (async () => {
    const map = createBuiltinEmoteMap();
    const numericChannel = twitchChannelId && /^\d+$/.test(twitchChannelId.trim())
      ? twitchChannelId.trim()
      : null;

    const [bttvGlobal, sevenTvGlobal, bttvChannel, sevenTvChannel] = await Promise.all([
      fetchJsonSafe("https://api.betterttv.net/3/cached/emotes/global", markFailure),
      fetchJsonSafe("https://7tv.io/v3/emote-sets/global", markFailure),
      numericChannel
        ? fetchJsonSafe(`https://api.betterttv.net/3/cached/users/twitch/${numericChannel}`, markFailure)
        : Promise.resolve(null),
      numericChannel
        ? fetchJsonSafe(`https://7tv.io/v3/users/twitch/${numericChannel}`, markFailure)
        : Promise.resolve(null),
    ]);

    parseBttvList(bttvGlobal, map);
    parse7tvList(sevenTvGlobal, map);
    if (bttvChannel && typeof bttvChannel === "object") {
      const ch = bttvChannel as Record<string, unknown>;
      parseBttvList(ch.channelEmotes, map);
      parseBttvList(ch.sharedEmotes, map);
    }
    parse7tvList(sevenTvChannel, map);
    if (transientFailure) {
      // Nur die eingebauten Emotes geladen: später erneut versuchen, statt den Mangel für die ganze Sitzung zu merken.
      setTimeout(() => {
        if (emoteCache.get(key) === task) emoteCache.delete(key);
      }, EMOTE_RETRY_AFTER_MS);
    }
    return map;
  })();

  emoteCache.set(key, task);
  return task;
}

function appendTextSegment(segments: ChatMessageSegment[], text: string): void {
  if (text === "") return;
  const last = segments.at(-1);
  if (last && last.type === "text") {
    last.text += text;
  } else {
    segments.push({ type: "text", text });
  }
}

function tokenizePlainChunk(
  chunk: string,
  thirdParty: ReadonlyMap<string, ResolvedEmote> | undefined,
  out: ChatMessageSegment[],
): void {
  if (chunk === "") return;
  if (!thirdParty || thirdParty.size === 0) {
    appendTextSegment(out, chunk);
    return;
  }
  const parts = chunk.split(/(\s+)/);
  for (const part of parts) {
    if (part === "") continue;
    const match = !/^\s+$/.test(part) ? thirdParty.get(part) : undefined;
    if (match) {
      out.push({
        type: "emote",
        code: match.code,
        url: match.url,
        provider: match.provider,
      });
    } else {
      appendTextSegment(out, part);
    }
  }
}

/** Ein Bereich der Nachricht, den Twitch durch ein Bild ersetzt haben will. */
interface ImageRange {
  start: number;
  end: number;
  segment(covered: string): ChatMessageSegment;
}

/**
 * Zerlegt eine Chat-Nachricht in Text-, Emote- und GIF-Segmente.
 * Zusammenhängende Klartextwörter ohne Emotes bleiben ein einzelnes Text-Segment,
 * damit Screenreader- und DOM-Textabfragen unverändert arbeiten.
 */
export function tokenizeChatMessage(
  text: string,
  twitchEmotes?: readonly ChatEmotePosition[],
  thirdParty?: ReadonlyMap<string, ResolvedEmote>,
  gifs?: readonly ChatGif[],
): ChatMessageSegment[] {
  if (text === "") return [];
  const out: ChatMessageSegment[] = [];
  const ranges: ImageRange[] = [
    ...(twitchEmotes ?? []).map((emote) => ({
      start: emote.start,
      end: emote.end,
      segment: (code: string): ChatMessageSegment => ({ type: "emote", code: code || emote.id, url: twitchEmoteUrl(emote.id), provider: "twitch" }),
    })),
    ...(gifs ?? []).map((gif) => ({
      start: gif.start,
      end: gif.end,
      segment: (covered: string): ChatMessageSegment => ({ type: "gif", url: gif.url, title: covered.replace(/^\[|\]$/g, "") }),
    })),
  ].sort((a, b) => a.start - b.start);

  if (ranges.length === 0) {
    tokenizePlainChunk(text, thirdParty, out);
    return out;
  }

  const chars = Array.from(text);
  let cursor = 0;

  for (const range of ranges) {
    if (range.start < cursor || range.start >= chars.length || range.end < range.start) continue;
    if (range.start > cursor) {
      tokenizePlainChunk(chars.slice(cursor, range.start).join(""), thirdParty, out);
    }
    const end = Math.min(range.end + 1, chars.length);
    out.push(range.segment(chars.slice(range.start, end).join("")));
    cursor = end;
  }

  if (cursor < chars.length) {
    tokenizePlainChunk(chars.slice(cursor).join(""), thirdParty, out);
  }

  return out;
}
