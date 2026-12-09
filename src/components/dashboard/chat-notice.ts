/**
 * Twitch-Servermeldungen (NOTICE von tmi.twitch.tv) im Chat: bekannte Raum-Modus-Meldungen
 * werden auf deutsche Systemzeilen abgebildet, alles andere bleibt im Rohtext.
 */

import type { NormalizedChatMessage } from "@cactus/contracts";

/** NOTICE vom Twitch-Server: kein Nutzer, `user-id` fehlt, der Nick ist der Server. */
export function isServerNotice(message: NormalizedChatMessage): boolean {
  return message.provider === "twitch" && message.isSystem === true && message.userId === "tmi.twitch.tv";
}

const UNITS: Record<string, [string, string]> = {
  second: ["Sekunde", "Sekunden"],
  minute: ["Minute", "Minuten"],
  hour: ["Stunde", "Stunden"],
  day: ["Tag", "Tage"],
  week: ["Woche", "Wochen"],
  month: ["Monat", "Monate"],
};

/** „10 minutes“ → „10 Minuten“ (nur bekannte Einheiten, sonst Originaltext). */
export function germanDuration(text: string): string {
  return text.replace(/(\d+)\s+(second|minute|hour|day|week|month)s?\b/gi, (_match, n: string, unit: string) => {
    const [one, many] = UNITS[unit.toLowerCase()] ?? [unit, unit];
    return `${n} ${Number(n) === 1 ? one : many}`;
  });
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Übersetzte Meldung oder null, wenn die `msg-id` nicht bekannt ist. */
export function serverNoticeText(message: NormalizedChatMessage, t: Translate): string | null {
  switch (message.noticeId) {
    case "slow_on": {
      const seconds = /every (\d+) seconds?/i.exec(message.text)?.[1];
      return seconds ? t("dashboard.chat.notice.slowOn", { seconds }) : t("dashboard.chat.notice.slowOnPlain");
    }
    case "slow_off":
      return t("dashboard.chat.notice.slowOff");
    case "followers_on": {
      const duration = /in (.+?) followers-only/i.exec(message.text)?.[1];
      return duration
        ? t("dashboard.chat.notice.followersOn", { duration: germanDuration(duration) })
        : t("dashboard.chat.notice.followersOnZero");
    }
    case "followers_on_zero":
      return t("dashboard.chat.notice.followersOnZero");
    case "followers_off":
      return t("dashboard.chat.notice.followersOff");
    case "subs_on":
      return t("dashboard.chat.notice.subsOn");
    case "subs_off":
      return t("dashboard.chat.notice.subsOff");
    case "emote_only_on":
      return t("dashboard.chat.notice.emoteOnlyOn");
    case "emote_only_off":
      return t("dashboard.chat.notice.emoteOnlyOff");
    default:
      return null;
  }
}
