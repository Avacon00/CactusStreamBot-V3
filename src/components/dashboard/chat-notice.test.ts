import { describe, expect, it } from "vitest";
import type { NormalizedChatMessage } from "@cactus/contracts";
import de from "@/languages/de.json";
import { germanDuration, isServerNotice, serverNoticeText } from "./chat-notice";

function lookup(key: string, params: Record<string, string | number> = {}): string {
  const value = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], de);
  if (typeof value !== "string") throw new Error(`missing i18n key ${key}`);
  return value.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name] ?? `{${name}}`));
}

function notice(noticeId: string, text: string): NormalizedChatMessage {
  return {
    id: "twitch:1", provider: "twitch", channelId: "9", messageId: "1", userId: "tmi.twitch.tv",
    displayName: "tmi.twitch.tv", roles: [], text, timestampMs: 1, isSystem: true, noticeId,
  };
}

describe("Twitch-Servermeldungen", () => {
  it("erkennt NOTICE vom Server, aber nicht Ankündigungen oder Nutzer", () => {
    expect(isServerNotice(notice("slow_on", "x"))).toBe(true);
    expect(isServerNotice({ ...notice("announcement", "x"), userId: "7" })).toBe(false);
    expect(isServerNotice({ ...notice("slow_on", "x"), isSystem: false })).toBe(false);
  });

  it("übersetzt Slow-Modus mit Sekunden", () => {
    expect(serverNoticeText(notice("slow_on", "This room is now in slow mode. You may send messages every 30 seconds."), lookup)).toBe(
      "Slow-Modus an: eine Nachricht alle 30 Sekunden.",
    );
    expect(serverNoticeText(notice("slow_off", "This room is no longer in slow mode."), lookup)).toBe("Slow-Modus aus.");
  });

  it("übersetzt Follower-, Abonnenten- und Emote-Modus", () => {
    expect(serverNoticeText(notice("followers_on", "This room is now in 10 minutes followers-only mode."), lookup)).toBe(
      "Nur-Follower-Modus an (seit mindestens 10 Minuten).",
    );
    expect(serverNoticeText(notice("followers_on_zero", "This room is now in followers-only mode."), lookup)).toBe("Nur-Follower-Modus an.");
    expect(serverNoticeText(notice("subs_off", "x"), lookup)).toBe("Nur-Abonnenten-Modus aus.");
    expect(serverNoticeText(notice("emote_only_on", "x"), lookup)).toBe("Nur-Emotes-Modus an.");
  });

  it("lässt unbekannte Meldungen im Rohtext (null)", () => {
    expect(serverNoticeText(notice("msg_ratelimit", "Your message was not sent"), lookup)).toBeNull();
  });

  it("wandelt Zeiteinheiten ins Deutsche, Einzahl und Mehrzahl", () => {
    expect(germanDuration("1 hour")).toBe("1 Stunde");
    expect(germanDuration("2 weeks")).toBe("2 Wochen");
    expect(germanDuration("3 months")).toBe("3 Monate");
  });
});
