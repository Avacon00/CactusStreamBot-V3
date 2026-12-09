import { afterEach, describe, expect, it, vi } from "vitest";
import { createBuiltinEmoteMap, loadThirdPartyEmotes, tokenizeChatMessage, twitchEmoteUrl } from "./emotes";

describe("chat emotes tokenizer", () => {
  it("behält normalen Text ohne Emotes als einzelnes Text-Segment", () => {
    const segments = tokenizeChatMessage("Nachricht 1 ohne emotes", undefined, createBuiltinEmoteMap());
    expect(segments).toEqual([{ type: "text", text: "Nachricht 1 ohne emotes" }]);
  });

  it("löst Twitch-Positions-Emotes korrekt auf (inkl. Unicode-Vorlauf)", () => {
    const text = "Hi 😀 Kappa bye";
    const segments = tokenizeChatMessage(text, [{ id: "25", start: 5, end: 9 }], new Map());
    expect(segments).toEqual([
      { type: "text", text: "Hi 😀 " },
      { type: "emote", code: "Kappa", url: twitchEmoteUrl("25"), provider: "twitch" },
      { type: "text", text: " bye" },
    ]);
  });

  it("löst 7TV- und BTTV-Codes wortgenau auf, ohne Teilwörter zu zerreißen", () => {
    const map = createBuiltinEmoteMap();
    const segments = tokenizeChatMessage("Was für ein KEKW Moment GG", undefined, map);
    expect(segments).toEqual([
      { type: "text", text: "Was für ein " },
      { type: "emote", code: "KEKW", url: "https://cdn.betterttv.net/emote/5e9c6c187e090362f8b0b9e8/2x.webp", provider: "bttv" },
      { type: "text", text: " Moment " },
      { type: "emote", code: "GG", url: "https://cdn.7tv.app/emote/60ae958e229664e8667ae667/2x.webp", provider: "7tv" },
    ]);
  });
});

describe("loadThirdPartyEmotes Cache", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("merkt einen Netzfehler nicht dauerhaft, sondern lädt nach einer Minute neu", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => {
      throw new Error("offline");
    });
    vi.stubGlobal("fetch", fetchMock);

    await loadThirdPartyEmotes("retry-channel-1");
    const callsAfterFirst = fetchMock.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    await loadThirdPartyEmotes("retry-channel-1"); // innerhalb der Minute: aus dem Cache
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);

    await vi.advanceTimersByTimeAsync(61_000);
    await loadThirdPartyEmotes("retry-channel-1");
    expect(fetchMock.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });

  it("behält ein 404 (Kanal ohne Emotes) dauerhaft im Cache", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response("{}", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);

    await loadThirdPartyEmotes("retry-channel-2");
    const calls = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    await loadThirdPartyEmotes("retry-channel-2");
    expect(fetchMock.mock.calls.length).toBe(calls);
  });
});

describe("chat tokenizer — Twitch-GIFs", () => {
  const url = "https://media.giphy.com/media/a/giphy.gif";

  it("ersetzt den Platzhalter durch das GIF und nennt den Titel ohne Klammern", () => {
    expect(tokenizeChatMessage("[Heart Love GIF by LINE FRIENDS]", undefined, new Map(), [{ id: "a", start: 0, end: 31, url }])).toEqual([
      { type: "gif", url, title: "Heart Love GIF by LINE FRIENDS" },
    ]);
  });

  it("mischt GIF, Twitch-Emote, 7TV-Wort und Text in der richtigen Reihenfolge", () => {
    const segments = tokenizeChatMessage("😀 Kappa [Hi GIF] GG", [{ id: "25", start: 2, end: 6 }], createBuiltinEmoteMap(), [{ id: "a", start: 8, end: 15, url }]);
    expect(segments.map((segment) => segment.type)).toEqual(["text", "emote", "text", "gif", "text", "emote"]);
    expect(segments[3]).toEqual({ type: "gif", url, title: "Hi GIF" });
  });

  it("lässt Bereiche außerhalb des Textes weg und zeigt den Text", () => {
    expect(tokenizeChatMessage("kurz", undefined, new Map(), [{ id: "a", start: 10, end: 20, url }])).toEqual([{ type: "text", text: "kurz" }]);
  });
});
