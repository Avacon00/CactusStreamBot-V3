import { describe, expect, it } from "vitest";
import type { ChatRole, CommandWithTimer, TtsSettings } from "@cactus/contracts";
import { canRunAction, canRunCommand, shouldSpeakTts } from "@cactus/core";
import { normalizeIrcMessage, parseIrcLine } from "./normalize";

function normalize(raw: string) {
  const line = parseIrcLine(raw);
  if (line === null) throw new Error("unparseable");
  return normalizeIrcMessage(line, "kanal");
}

describe("normalizeIrcMessage — USERNOTICE", () => {
  it("zeigt Ankündigungen mit leerem system-msg-Tag mit dem Text der Nachricht", () => {
    const msg = normalize(
      "@id=a1;msg-id=announcement;msg-param-color=PRIMARY;system-msg=;display-name=SirNugg3tron;user-id=7;room-id=9;tmi-sent-ts=1 :tmi.twitch.tv USERNOTICE #kanal :test 123",
    );
    expect(msg?.text).toBe("test 123");
    expect(msg?.displayName).toBe("SirNugg3tron");
    expect(msg?.isSystem).toBe(true);
  });

  it("bevorzugt system-msg, wenn es gefüllt ist (z. B. Resub)", () => {
    const msg = normalize(
      "@id=r1;msg-id=resub;system-msg=pixelfuchs\\ssubscribed\\sfor\\s3\\smonths;display-name=pixelfuchs;user-id=1 :tmi.twitch.tv USERNOTICE #kanal :tolles Overlay",
    );
    expect(msg?.text).toContain("pixelfuchs");
    expect(msg?.text).toContain("subscribed");
  });

  it("verwirft komplett leere Systemmeldungen weiterhin", () => {
    expect(normalize("@id=x;msg-id=raid;system-msg= :tmi.twitch.tv USERNOTICE #kanal")).toBeNull();
  });
});

describe("normalizeIrcMessage — NOTICE-Kennung", () => {
  it("übernimmt msg-id als noticeId für Systemmeldungen", () => {
    const line = parseIrcLine("@msg-id=slow_on :tmi.twitch.tv NOTICE #kanal :This room is now in slow mode. You may send messages every 30 seconds.");
    if (line === null) throw new Error("unparseable");
    const msg = normalizeIrcMessage({ ...line, command: "USERNOTICE" }, "kanal");
    expect(msg?.noticeId).toBe("slow_on");
    expect(msg?.userId).toBe("tmi.twitch.tv");
  });
});

describe("Rollen aus Badges und Tags (Audit M1)", () => {
  const roles = (tags: string) =>
    normalize(`@${tags};id=x;user-id=1;room-id=9;display-name=V :v!v@v.tmi.twitch.tv PRIVMSG #kanal :hallo`)!.roles;

  /** Darf der Absender, was ab „Subscriber" erlaubt ist? Befehle, Sprachausgabe und Aktionen. */
  function subscriberRights(senderRoles: ChatRole[]): boolean[] {
    const command = canRunCommand({
      command: { enabled: true, userLevel: "subscriber", timerEnabled: false } as CommandWithTimer,
      senderRoles, senderUserId: "1", nowMs: 0, cooldownSeconds: 0, isLive: true,
    });
    const tts = shouldSpeakTts({
      source: "command", senderRoles, nowMs: 0,
      settings: { enabled: true, minRole: "subscriber", cooldownSeconds: 0 } as TtsSettings,
    });
    const action = canRunAction({
      conditions: { onlyWhenLive: false, userLevel: "subscriber", chancePercent: 100, cooldownGlobalSeconds: 0, cooldownUserSeconds: 0 },
      senderRoles, triggerKind: "command", userId: "1", isLive: true, nowMs: 0, rng: () => 0,
    });
    return [command.allowed, tts.allowed, action.allowed];
  }

  it.each([
    ["Prime ohne Abo", "badges=premium/1;subscriber=0", false],
    ["Kanalabo", "badges=subscriber/12;subscriber=1", true],
    ["Kanalabo mit Prime-Badge", "badges=subscriber/0,premium/1;subscriber=1", true],
    ["Abo nur im Tag genannt", "badges=premium/1;subscriber=1", true],
    ["Gründer-Badge", "badges=founder/0;subscriber=0", true],
    ["VIP", "badges=vip/1,premium/1;subscriber=0", true],
    ["Moderation", "badges=moderator/1,premium/1;subscriber=0", true],
    ["ohne Badges", "badges=;subscriber=0", false],
  ])("%s", (_name, tags, allowed) => {
    expect(subscriberRights(roles(tags))).toEqual([allowed, allowed, allowed]);
  });

  it("gibt Prime allein keine Abo-Rolle", () => {
    expect(roles("badges=premium/1;subscriber=0")).toEqual(["everyone"]);
  });
});

describe("normalizeIrcMessage — Twitch-GIFs (gifs-Tag)", () => {
  const URL = "https://media4.giphy.com/media/joSNxeswxuc74Juo8X/giphy.gif?cid=095d7a5d&ep=v1_gifs_trending&rid=giphy.gif&ct=g";
  const TEXT = "[Y A Y Yes GIF by Djemilah Birnie]";
  const line = (gifs: string, text = TEXT, command = "PRIVMSG") =>
    normalize(`@id=g1;display-name=TwitchDev;user-id=1;gifs=${gifs} :twitchdev!twitchdev@twitchdev.tmi.twitch.tv ${command} #kanal :${text}`);

  it("übernimmt Position, Kennung und die unveränderte Adresse aus dem Beispiel von Twitch", () => {
    expect(line(`0-33|joSNxeswxuc74Juo8X|${URL}`)?.gifs).toEqual([{ id: "joSNxeswxuc74Juo8X", start: 0, end: 33, url: URL }]);
  });

  it("liest mehrere GIFs, auch wenn eine Adresse ein Komma enthält", () => {
    const withComma = "https://media.giphy.com/media/b/giphy.gif?tags=a,b";
    expect(line(`6-9|b|${withComma},0-4|a|https://i.giphy.com/a.gif`, "[AAA] [BB]")?.gifs).toEqual([
      { id: "a", start: 0, end: 4, url: "https://i.giphy.com/a.gif" },
      { id: "b", start: 6, end: 9, url: withComma },
    ]);
  });

  it("nimmt nur HTTPS-Adressen von GIPHY und verwirft Unlesbares", () => {
    for (const gifs of [
      "", "0-33|x", "x-y|x|https://media.giphy.com/a.gif", "5-1|x|https://media.giphy.com/a.gif",
      "0-33|x|http://media.giphy.com/a.gif", "0-33|x|https://giphy.com.example.org/a.gif", "0-33|x|https://example.org/media.giphy.com/a.gif",
      "0-33|x|javascript:alert(1)", "0-33|x|https://evil-giphy.com/a.gif",
    ]) {
      expect([gifs, line(gifs)?.gifs]).toEqual([gifs, undefined]);
    }
  });

  it("ignoriert das Tag bei Systemmeldungen, deren Text ein anderer ist", () => {
    expect(line(`0-33|a|${URL}`, TEXT, "USERNOTICE")?.gifs).toBeUndefined();
  });
});

it("decodes IRC escapes once, preserving escaped backslashes", () => {
  const line = parseIrcLine(String.raw`@name=a\sb\\n\\s :nick PRIVMSG #test :hi`);
  expect(line?.tags.get("name")).toBe("a b\\n\\s");
});
