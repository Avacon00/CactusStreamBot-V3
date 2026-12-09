import { describe, expect, it } from "vitest";
import type { CapsRuleParams, LinksRuleParams, ModerationContext, ModRule, TermListRuleParams } from "@cactus/contracts";
import { evaluateMessage } from "./moderation";

function ctx(text: string, roles: ModerationContext["roles"] = ["everyone"]): ModerationContext {
  return {
    messageId: "m1",
    userId: "u1",
    displayName: "Tester",
    roles,
    channelId: "c1",
    provider: "twitch",
    text,
  };
}

function capsRule(params: Partial<CapsRuleParams> = {}, enabled = true): ModRule {
  return {
    id: "r-caps",
    kind: "caps",
    enabled,
    action: "delete",
    params: { maxCapsPercent: 70, maxConsecutiveCaps: 10, minTextLength: 8, ...params },
  };
}

function linksRule(params: Partial<LinksRuleParams> = {}): ModRule {
  return {
    id: "r-links",
    kind: "links",
    enabled: true,
    action: "timeout",
    timeoutSeconds: 60,
    params: { allowList: [], blockList: [], blockAllLinks: true, ...params },
  };
}

function blacklistRule(terms: string[]): ModRule {
  return { id: "r-bl", kind: "blacklist", enabled: true, action: "delete", params: { terms } satisfies TermListRuleParams };
}

describe("Caps-Regel", () => {
  it("hoher Caps-Anteil → Verstoß mit Begründung", () => {
    const v = evaluateMessage([capsRule()], ctx("MACHT DOCH MAL JEMAND MIT HIER"));
    expect(v).toHaveLength(1);
    expect(v[0]?.kind).toBe("caps");
    expect(v[0]?.reason).toContain("Caps-Anteil");
  });

  it("normaler Text → kein Verstoß", () => {
    expect(evaluateMessage([capsRule()], ctx("alles gut hier"))).toHaveLength(0);
  });

  it("Kurztext unter minTextLength wird nicht geprüft", () => {
    expect(evaluateMessage([capsRule({ minTextLength: 8 })], ctx("HALLO"))).toHaveLength(0);
  });

  it("aufeinanderfolgende Großbuchstaben greifen auch bei niedrigem Gesamtanteil", () => {
    const v = evaluateMessage(
      [capsRule({ maxCapsPercent: 95, maxConsecutiveCaps: 6, minTextLength: 8 })],
      ctx("schau dir das HIERGIBTSLANGEWORTGENAU an"),
    );
    expect(v).toHaveLength(1);
    expect(v[0]?.reason).toContain("aufeinanderfolgende");
  });
});

describe("Link-Regel — Whitelist schlägt Blacklist", () => {
  it("blockAllLinks → jeder Link ist Verstoß", () => {
    const v = evaluateMessage([linksRule()], ctx("schaut mal https://evil.example.com/abc"));
    expect(v).toHaveLength(1);
    expect(v[0]?.action).toBe("timeout");
  });

  it("allowList hebt Blockade für dieselbe Domain auf", () => {
    const v = evaluateMessage([linksRule({ allowList: ["twitch.tv"] })], ctx("https://twitch.tv/cactus ok"));
    expect(v).toHaveLength(0);
  });

  it("Subdomain der allowList zählt (host endet mit .domain)", () => {
    const v = evaluateMessage([linksRule({ allowList: ["twitch.tv"] })], ctx("https://clips.twitch.tv/x"));
    expect(v).toHaveLength(0);
  });

  it("blockList trifft gezielt", () => {
    const v = evaluateMessage([linksRule({ blockAllLinks: false, blockList: ["evil.example"] })], ctx("geh auf https://evil.example/page"));
    expect(v).toHaveLength(1);
  });

  it("Text ohne Links → kein Verstoß", () => {
    expect(evaluateMessage([linksRule()], ctx("einfach nur text"))).toHaveLength(0);
  });
});

describe("Black-/Whitelist-Begriffe", () => {
  it("Blacklist trifft mit Wortgrenzen, case-insensitive", () => {
    expect(evaluateMessage([blacklistRule(["spamwort"])], ctx("Hier kommt SPAMWORT rein"))).toHaveLength(1);
  });

  it("Teilwort trifft NICHT (Wortgrenzen)", () => {
    expect(evaluateMessage([blacklistRule(["spam"])], ctx("spammer ist doof"))).toHaveLength(0);
  });

  it("deaktivierte Regeln werden übersprungen", () => {
    const disabled: ModRule = { ...blacklistRule(["x"]), enabled: false };
    expect(evaluateMessage([disabled], ctx("x"))).toHaveLength(0);
  });

  it("Whitelist-Gate: kein erlaubter Begriff → Verstoß", () => {
    const rule: ModRule = { id: "r-wl", kind: "whitelist", enabled: true, action: "delete", params: { terms: ["erlaubt"] } };
    expect(evaluateMessage([rule], ctx("irgendwas anderes"))).toHaveLength(1);
    expect(evaluateMessage([rule], ctx("das ist erlaubt hier"))).toHaveLength(0);
  });
});

describe("Ausnahmen & Garantiegrenzen (§12)", () => {
  it("Broadcaster und Moderatoren sind ausgenommen", () => {
    expect(evaluateMessage([capsRule()], ctx("ALLES GROSS GESCHRIEBEN HIER", ["moderator"]))).toHaveLength(0);
    expect(evaluateMessage([blacklistRule(["spamwort"])], ctx("spamwort", ["broadcaster"]))).toHaveLength(0);
  });

  it("mehrere Regeln → mehrere Verstöße möglich (Empfehlungsliste)", () => {
    const v = evaluateMessage([capsRule(), linksRule()], ctx("SCHAU HIER https://x.example JETZT SOFORT"));
    expect(v.length).toBeGreaterThanOrEqual(1);
  });
});

describe("Link-Regel erkennt Adressen auch ohne http (Audit M2)", () => {
  const hits = (text: string, params: Partial<LinksRuleParams> = {}) => evaluateMessage([linksRule(params)], ctx(text)).length;

  it.each([
    "www.example.org",
    "schau auf example.com vorbei",
    "Example.COM!",
    "(sub.example.net/pfad)",
    "billig: example.shop jetzt",
    "BILLIG: EXAMPLE.SHOP",
    "example.de, danach",
    "hier example.com.und mehr",
    "kurz.example/abc123",
    "www.example.zz",
    "müller.de ist offen",
    "follower kaufen auf bigfollows.ru",
    "mail@example.com",
    "discord.gg/abc123",
    "gewinn hier: twitch-prize.live",
    "https://example.com.",
    "(http://example.com)",
  ])("sperrt %j", (text) => {
    expect(hits(text)).toBe(1);
  });

  it.each([
    "Hallo.Wie gehts dir?",
    "Das war toll.Es hat Spaß gemacht",
    "nein.so ist es",
    "Danke.Stream war super",
    "z.B. u.a. d.h. e.g. usw.",
    "Version 3.0.1 ist da, 1.5 Stunden später",
    "um 18.30 Uhr, 100.ml reichen",
    "bild.png main.py script.sh index.html",
    "ok...und weiter... ja",
    "ganz normaler Satz. Noch einer.",
    "@Viewer.. danke!",
    "my_file.name",
    // Handy-Tippfehler im Gaming-Chat: Punkt statt Leerzeichen.
    "wp.gg",
    "nice.lol",
    "was.wtf",
    "viel.gl",
    "good.game",
    "nice.stream",
    "autsch.au",
    "dauert.ca 5 minuten",
    "mein.team ist da",
  ])("lässt gewöhnlichen Text %j durch", (text) => {
    expect(hits(text)).toBe(0);
  });

  it("wendet die Freigabeliste auf Adressen mit und ohne Schema an", () => {
    const params = { allowList: ["youtube.com", "youtu.be", "https://www.twitch.tv/"] };
    for (const text of ["youtu.be/dQw4w9WgXcQ", "youtube.com/watch?v=abc", "www.youtube.com", "clips.twitch.tv/xyz", "https://YouTube.com/x"]) {
      expect(hits(text, params), text).toBe(0);
    }
    for (const text of ["youtube.com.example.net", "notyoutube.com", "youtube.com@example.com", "http://youtube.com@example.com/"]) {
      expect(hits(text, params), text).toBe(1);
    }
  });

  it("sperrt gelistete Domains mit und ohne Schema samt Unterdomains, andere nicht", () => {
    const params = { blockAllLinks: false, blockList: ["www.example.com", "müller.de"] };
    for (const text of ["example.com", "www.example.com", "shop.example.com/x", "https://example.com", "EXAMPLE.COM.", "MÜLLER.de", "xn--mller-kva.de"]) {
      expect(hits(text, params), text).toBe(1);
    }
    for (const text of ["example.org", "notexample.com", "ganz normaler Text"]) {
      expect(hits(text, params), text).toBe(0);
    }
  });
});
