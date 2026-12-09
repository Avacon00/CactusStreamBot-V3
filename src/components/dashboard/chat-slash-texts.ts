/** Texte rund um die Slash-Befehle: Hilfezeile, Rückfrage, Erfolg und Misserfolg. */

import {
  TwitchBroadcasterOnlyError,
  TwitchMessageDroppedError,
  TwitchNothingPinnedError,
  TwitchUserNotFoundError,
} from "@/services/twitch/api";
import { TwitchApiError } from "@/services/twitch/api-error";
import { findSlashCommand, type SlashAction, type SlashResult } from "@/services/twitch/slash-commands";

type Translate = (key: string, params?: Record<string, string | number>) => string;

export function usageLine(name: string, t: Translate): string {
  return findSlashCommand(name)?.hasArgs ? `/${name} ${t(`dashboard.chat.slash.commands.${name}.args`)}` : `/${name}`;
}

/** Rückfrage vor Befehlen mit `confirm`. */
export function confirmationText(action: SlashAction | undefined, t: Translate): { title: string; description: string; label: string } {
  const own = (key: string, params: Record<string, string | number> = {}) => ({
    title: t(`dashboard.chat.slash.confirm.${key}Title`, params),
    description: t(`dashboard.chat.slash.confirm.${key}Desc`),
    label: t(`dashboard.chat.slash.confirm.${key}Label`),
  });
  switch (action?.type) {
    case "ban":
      return {
        title: t("dashboard.chat.banConfirmTitle", { name: action.login }),
        description: t("dashboard.chat.banConfirmDesc"),
        label: t("dashboard.chat.modBanLabel"),
      };
    case "raid":
      return own("raid", { name: action.login });
    case "role":
      return own("mod", { name: action.login });
    case "commercial":
      return own("commercial", { seconds: action.seconds });
    default:
      return own("clear");
  }
}

/** Was der Befehl bewirkt hat. `keep`: Die Meldung ist eine Auskunft und bleibt stehen. */
export function successText(name: string, action: SlashAction, result: SlashResult, t: Translate): { text: string; keep: boolean } {
  const say = (key: string, params: Record<string, string | number> = {}) => ({ text: t(`dashboard.chat.slash.success.${key}`, params), keep: false });
  switch (action.type) {
    case "timeout":
      return { text: t("dashboard.chat.modTimedOutToast", { name: action.login, seconds: action.seconds }), keep: false };
    case "ban":
      return { text: t("dashboard.chat.modBannedToast", { name: action.login }), keep: false };
    case "unban":
      return say("unbanned", { name: action.login });
    case "warn":
      return say("warned", { name: action.login });
    case "suspicious": {
      const key = action.status === "RESTRICTED" ? "restricted" : action.status === null ? "unmonitored" : "monitored";
      return say(key, { name: action.login });
    }
    case "block":
      return say(action.blocked ? "blocked" : "unblocked", { name: action.login });
    case "role": {
      if (action.role === "moderator") return say(action.grant ? "modded" : "unmodded", { name: action.login });
      return say(action.grant ? "vipped" : "unvipped", { name: action.login });
    }
    case "list": {
      const { names = [], more = false } = result.members ?? {};
      const kind = action.role === "moderator" ? "moderators" : "vips";
      if (names.length === 0) return { ...say(`${kind}None`), keep: true };
      return { ...say(more ? `${kind}More` : kind, { count: names.length, names: names.join(", ") }), keep: true };
    }
    case "commercial": {
      const started = say("commercial", { seconds: result.commercial?.seconds ?? action.seconds });
      const note = result.commercial?.message;
      return note ? { text: `${started.text} ${note}`, keep: true } : started;
    }
    case "whisper":
      return say("whispered", { name: action.login });
    case "pin":
      return say("pinned");
    case "unpin":
      return say("unpinned");
    case "color":
      return say("colored");
    default:
      return { text: t("dashboard.chat.slash.done", { name }), keep: false };
  }
}

export function failureText(name: string, err: unknown, t: Translate): string {
  if (err instanceof TwitchUserNotFoundError) return t("dashboard.chat.slash.userNotFound", { name: err.login });
  if (err instanceof TwitchBroadcasterOnlyError) return t("dashboard.chat.slash.broadcasterOnly", { name });
  if (err instanceof TwitchNothingPinnedError) return t("dashboard.chat.slash.nothingPinned");
  if (err instanceof TwitchMessageDroppedError) return t("dashboard.chat.slash.dropped", { reason: err.reason });
  if (err instanceof TwitchApiError) {
    return t("dashboard.chat.slash.rejected", { name, reason: err.helixMessage || `HTTP ${err.status}` });
  }
  return t("dashboard.chat.slash.failed", { name, reason: err instanceof Error ? err.message : String(err) });
}
