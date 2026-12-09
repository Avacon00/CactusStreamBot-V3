import { describe, expect, it } from "vitest";
import type { ModerationContext, ModRule } from "@cactus/contracts";
import { evaluateMessage } from "./moderation";

const NOW = 1_000_000;

function ctx(text: string, patch: Partial<ModerationContext> = {}): ModerationContext {
  return {
    messageId: "m1",
    userId: "u1",
    displayName: "Tester",
    roles: ["everyone"],
    channelId: "c1",
    provider: "twitch",
    text,
    nowMs: NOW,
    ...patch,
  };
}

const rule = (kind: ModRule["kind"], params: ModRule["params"]): ModRule => ({
  id: `r-${kind}`,
  kind,
  enabled: true,
  action: "delete",
  params,
});

describe("Wiederholungs-Filter", () => {
  const repeat = rule("repeat", { maxRepeats: 3, windowSeconds: 30 });

  it("greift bei der dritten gleichen Nachricht im Zeitfenster", () => {
    const recent = [
      { text: "Kauft   mein Zeug", atMs: NOW - 10_000 },
      { text: "kauft mein zeug", atMs: NOW - 5_000 },
    ];
    expect(evaluateMessage([repeat], ctx("KAUFT mein Zeug", { recentOwnMessages: recent }))).toHaveLength(1);
  });

  it("ignoriert zu alte, abweichende und sehr kurze Nachrichten", () => {
    const old = [
      { text: "hallo zusammen", atMs: NOW - 120_000 },
      { text: "hallo zusammen", atMs: NOW - 100_000 },
    ];
    expect(evaluateMessage([repeat], ctx("hallo zusammen", { recentOwnMessages: old }))).toHaveLength(0);

    const different = [
      { text: "etwas anderes", atMs: NOW - 5_000 },
      { text: "noch etwas", atMs: NOW - 4_000 },
    ];
    expect(evaluateMessage([repeat], ctx("hallo zusammen", { recentOwnMessages: different }))).toHaveLength(0);

    const short = [
      { text: "gg", atMs: NOW - 5_000 },
      { text: "gg", atMs: NOW - 4_000 },
    ];
    expect(evaluateMessage([repeat], ctx("gg", { recentOwnMessages: short }))).toHaveLength(0);
  });
});

describe("Emote-Filter", () => {
  const emotes = rule("emotes", { maxEmotes: 5 });
  it("greift erst über dem Limit", () => {
    expect(evaluateMessage([emotes], ctx("x", { emoteCount: 5 }))).toHaveLength(0);
    expect(evaluateMessage([emotes], ctx("x", { emoteCount: 6 }))).toHaveLength(1);
    expect(evaluateMessage([emotes], ctx("x"))).toHaveLength(0);
  });
});

describe("Sonderzeichen-Filter", () => {
  const symbols = rule("symbols", { maxSymbolPercent: 50, minTextLength: 10 });
  it("trifft Symbolreihen, nicht normalen Text oder Emoji", () => {
    expect(evaluateMessage([symbols], ctx("▄▄▄▀▀▀███▓▓▓░░░ ###"))).toHaveLength(1);
    expect(evaluateMessage([symbols], ctx("Das ist ein ganz normaler Satz, oder?"))).toHaveLength(0);
    expect(evaluateMessage([symbols], ctx("🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉🎉"))).toHaveLength(0);
  });

  it("lässt kurze Nachrichten in Ruhe", () => {
    expect(evaluateMessage([symbols], ctx("?!?!"))).toHaveLength(0);
  });
});

describe("Längen-Filter", () => {
  const length = rule("length", { maxLength: 20 });
  it("greift ab der ersten überlangen Nachricht", () => {
    expect(evaluateMessage([length], ctx("a".repeat(20)))).toHaveLength(0);
    expect(evaluateMessage([length], ctx("a".repeat(21)))).toHaveLength(1);
  });
});

describe("Link-Freigabe (!permit)", () => {
  const links = rule("links", { allowList: [], blockList: [], blockAllLinks: true });
  it("erlaubt Links nur für den freigegebenen Zuschauer", () => {
    expect(evaluateMessage([links], ctx("schau https://example.com"))).toHaveLength(1);
    expect(evaluateMessage([links], ctx("schau https://example.com", { linkPermitted: true }))).toHaveLength(0);
  });
});

describe("Ausnahmen", () => {
  it("nimmt Moderatoren und Streamer von den neuen Filtern aus", () => {
    const length = rule("length", { maxLength: 5 });
    expect(evaluateMessage([length], ctx("viel zu lang", { roles: ["moderator"] }))).toHaveLength(0);
  });
});

describe("Platzhaltertext von GIFs", () => {
  // Twitch schickt für ein GIF „[Titel]“ als Text. Den hat niemand getippt.
  const gif = ctx("[OMG WOW YES GIF BY ABC.COM NETWORK TELEVISION]", { typedText: "" });
  const caps = rule("caps", { maxCapsPercent: 70, maxConsecutiveCaps: 5, minTextLength: 5 });
  const symbols = rule("symbols", { maxSymbolPercent: 1, minTextLength: 5 });
  const length = rule("length", { maxLength: 10 });
  const links = rule("links", { blockAllLinks: true, allowList: [], blockList: [] });

  it("zählt nicht für Großbuchstaben, Sonderzeichen, Länge und Links", () => {
    expect(evaluateMessage([caps, symbols, length, links], gif)).toEqual([]);
    expect(evaluateMessage([caps, symbols, length, links], { ...gif, typedText: undefined }).map((v) => v.kind).sort()).toEqual(["caps", "length", "links", "symbols"]);
  });

  it("prüft daneben Getipptes weiter", () => {
    const mixed = ctx("SCHAUT HIER www.beispiel.de [Hi GIF]", { typedText: "SCHAUT HIER www.beispiel.de " });
    expect(evaluateMessage([caps, links], mixed).map((v) => v.kind).sort()).toEqual(["caps", "links"]);
  });

  it("bleibt für die Wortliste sichtbar", () => {
    expect(evaluateMessage([rule("blacklist", { terms: ["omg"] })], gif)).toHaveLength(1);
  });
});
