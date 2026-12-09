/**
 * Slash-Befehle des App-Chats (`/clear`, `/timeout` …). Twitch führt solche Befehle seit Februar 2023 nicht mehr aus,
 * wenn sie über IRC kommen; nur `/me` gilt dort weiter. Jeder andere Befehl braucht deshalb seinen Helix-Aufruf.
 *
 * Ausgelöst wird ausschließlich durch das Eingabefeld der App, nie durch Nachrichten aus dem Chat. Was mit `/` beginnt
 * und nicht sicher verstanden wird, geht weder an den Chat noch an Twitch.
 */

import {
  twitchApi,
  type TwitchAnnouncementColor,
  type TwitchChatPatch,
  type TwitchChatSettings,
  type TwitchCommercial,
  type TwitchMembers,
  type TwitchRole,
  type TwitchSuspiciousStatus,
} from "./api";

export type SlashAction =
  | { type: "clear" }
  | { type: "ban"; login: string; reason: string }
  | { type: "timeout"; login: string; seconds: number; reason: string }
  | { type: "unban"; login: string }
  | { type: "warn"; login: string; reason: string }
  | { type: "suspicious"; login: string; status: TwitchSuspiciousStatus | null }
  | { type: "block"; login: string; blocked: boolean }
  | { type: "announce"; color: TwitchAnnouncementColor; message: string }
  | { type: "chat-settings"; patch: TwitchChatPatch }
  | { type: "shield"; active: boolean }
  | { type: "shoutout"; login: string }
  | { type: "raid"; login: string }
  | { type: "unraid" }
  | { type: "commercial"; seconds: number }
  | { type: "marker"; description: string }
  | { type: "pin"; message: string }
  | { type: "unpin" }
  | { type: "role"; role: TwitchRole; login: string; grant: boolean }
  | { type: "list"; role: TwitchRole }
  | { type: "whisper"; login: string; message: string }
  | { type: "color"; color: string };

export interface SlashCommand {
  name: string;
  /** Nimmt der Befehl Angaben entgegen? Dann hängt die Vorschlagsliste ein Leerzeichen an. */
  hasArgs: boolean;
  /** Nötige Rechte des Tokens; leer bei `/me`, das Twitch selbst ausführt. */
  scopes: readonly string[];
  /** Vor dem Ausführen nachfragen: nicht rückgängig zu machen oder gibt jemandem Rechte. */
  confirm?: boolean;
  /** Angaben lesen; `null` = unvollständig oder unzulässig. */
  parse(args: string): SlashAction | null;
}

export type SlashInput =
  | { kind: "chat" }
  | { kind: "run"; command: SlashCommand; action: SlashAction }
  | { kind: "usage"; name: string }
  | { kind: "unsupported"; name: string }
  | { kind: "unknown"; name: string };

const LOGIN = /^[a-z0-9_]{1,25}$/;
const DEFAULT_TIMEOUT_SEC = 600;
const MAX_TIMEOUT_SEC = 14 * 86_400;
const SLOW_SEC = { default: 30, min: 3, max: 120 } as const;
const MAX_FOLLOW_MIN = 90 * 1440;
const TIMEOUT_UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400, w: 604_800 };
const FOLLOW_UNITS: Record<string, number> = { m: 1, h: 60, d: 1440, w: 10_080, mo: 43_200 };
const COMMERCIAL_SECONDS = [30, 60, 90, 120, 150, 180];
const CHAT_COLORS = [
  "blue", "blue_violet", "cadet_blue", "chocolate", "coral", "dodger_blue", "firebrick", "golden_rod", "green",
  "hot_pink", "orange_red", "red", "sea_green", "spring_green", "yellow_green",
];

/** Weitere Schreibweisen, die Twitch auch annimmt. */
const ALIASES: Record<string, string> = { whisper: "w" };

/** Befehle, die Twitch kennt, die App aber nicht ausführen kann. */
const UNSUPPORTED = new Set("delete user usercard gift poll endpoll deletepoll prediction goal requests help disconnect".split(" "));

/** Erstes Wort und der Rest; im Rest bleiben Leerzeichen erhalten. */
function splitWord(text: string): [string, string] {
  const match = /^(\S*)\s*([\s\S]*)$/.exec(text.trim());
  return [match?.[1] ?? "", match?.[2] ?? ""];
}

function toLogin(word: string): string | null {
  const login = word.replace(/^@/, "").toLowerCase();
  return LOGIN.test(login) ? login : null;
}

/** „90“, „10m“, „1d2h“ → Summe in der Zieleinheit; eine Zahl ohne Einheit gilt als `bare`. */
function parseDuration(word: string, units: Record<string, number>, bare: number): number | null {
  if (/^\d+$/.test(word)) return Number(word) * bare;
  if (!/^(\d+(mo|[smhdw]))+$/i.test(word)) return null;
  let total = 0;
  for (const [, amount, unit] of word.toLowerCase().matchAll(/(\d+)(mo|[smhdw])/g)) {
    const factor = units[unit!];
    if (factor === undefined) return null;
    total += Number(amount) * factor;
  }
  return total;
}

/** Farbname in Twitchs Schreibweise („HotPink“ → `hot_pink`) oder `#RRGGBB`. */
function toColor(word: string): string | null {
  if (/^#[0-9a-f]{6}$/i.test(word)) return word.toUpperCase();
  const plain = (name: string) => name.toLowerCase().replaceAll("_", "");
  return CHAT_COLORS.find((color) => plain(color) === plain(word)) ?? null;
}

type Options = { confirm?: boolean };

const command = (name: string, scopes: string | string[], hasArgs: boolean, parse: SlashCommand["parse"], options: Options = {}): SlashCommand => ({
  name,
  scopes: typeof scopes === "string" ? [scopes] : scopes,
  hasArgs,
  parse,
  ...(options.confirm ? { confirm: true } : {}),
});

/** „/clear name“ darf nicht den Chat für alle leeren: Überzählige Angaben sind ein Fehler. */
const noArgs = (name: string, scope: string, action: SlashAction, options?: Options): SlashCommand =>
  command(name, scope, false, (args) => (args === "" ? action : null), options);

/** Genau ein Twitch-Name. */
const forTarget = (name: string, scope: string, build: (login: string) => SlashAction, options?: Options): SlashCommand =>
  command(name, scope, true, (args) => {
    const [word, rest] = splitWord(args);
    const login = toLogin(word);
    return login !== null && rest === "" ? build(login) : null;
  }, options);

/** Ein Twitch-Name und der Rest als Text. */
const targetAndText = (name: string, scope: string, build: (login: string, text: string) => SlashAction | null, options?: Options): SlashCommand =>
  command(name, scope, true, (args) => {
    const [word, text] = splitWord(args);
    const login = toLogin(word);
    return login === null ? null : build(login, text);
  }, options);

const announce = (name: string, color: TwitchAnnouncementColor): SlashCommand =>
  command(name, "moderator:manage:announcements", true, (message) => (message === "" ? null : { type: "announce", color, message }));

const chatMode = (name: string, patch: TwitchChatPatch): SlashCommand => noArgs(name, "moderator:manage:chat_settings", { type: "chat-settings", patch });

const BANS = "moderator:manage:banned_users";
const SUSPICIOUS = "moderator:manage:suspicious_users";
const BLOCKS = "user:manage:blocked_users";
const RAIDS = "channel:manage:raids";
const MODERATORS = "channel:manage:moderators";
const VIPS = "channel:manage:vips";

/** In der Reihenfolge, in der die Vorschlagsliste sie zeigt. */
const SLASH_COMMANDS: readonly SlashCommand[] = [
  noArgs("clear", "moderator:manage:chat_messages", { type: "clear" }, { confirm: true }),
  targetAndText("ban", BANS, (login, reason) => ({ type: "ban", login, reason }), { confirm: true }),
  targetAndText("timeout", BANS, (login, rest) => {
    const [duration, reason] = splitWord(rest);
    const seconds = duration === "" ? DEFAULT_TIMEOUT_SEC : parseDuration(duration, TIMEOUT_UNITS, 1);
    if (seconds === null || seconds < 1 || seconds > MAX_TIMEOUT_SEC) return null;
    return { type: "timeout", login, seconds, reason };
  }),
  forTarget("unban", BANS, (login) => ({ type: "unban", login })),
  forTarget("untimeout", BANS, (login) => ({ type: "unban", login })),
  targetAndText("warn", "moderator:manage:warnings", (login, reason) => (reason === "" ? null : { type: "warn", login, reason })),
  forTarget("monitor", SUSPICIOUS, (login) => ({ type: "suspicious", login, status: "ACTIVE_MONITORING" })),
  forTarget("unmonitor", SUSPICIOUS, (login) => ({ type: "suspicious", login, status: null })),
  forTarget("restrict", SUSPICIOUS, (login) => ({ type: "suspicious", login, status: "RESTRICTED" })),
  forTarget("unrestrict", SUSPICIOUS, (login) => ({ type: "suspicious", login, status: null })),
  forTarget("block", BLOCKS, (login) => ({ type: "block", login, blocked: true })),
  forTarget("unblock", BLOCKS, (login) => ({ type: "block", login, blocked: false })),
  announce("announce", "primary"),
  announce("announceblue", "blue"),
  announce("announcegreen", "green"),
  announce("announceorange", "orange"),
  announce("announcepurple", "purple"),
  command("pin", ["user:write:chat", "moderator:manage:chat_messages"], true, (message) => (message === "" ? null : { type: "pin", message })),
  noArgs("unpin", "moderator:manage:chat_messages", { type: "unpin" }),
  command("slow", "moderator:manage:chat_settings", true, (args) => {
    const seconds = args === "" ? SLOW_SEC.default : /^\d+$/.test(args) ? Number(args) : Number.NaN;
    if (!(seconds >= SLOW_SEC.min && seconds <= SLOW_SEC.max)) return null;
    return { type: "chat-settings", patch: { slowMode: true, slowModeWaitSec: seconds } };
  }),
  chatMode("slowoff", { slowMode: false }),
  command("followers", "moderator:manage:chat_settings", true, (args) => {
    const minutes = args === "" ? 0 : parseDuration(args, FOLLOW_UNITS, 1);
    if (minutes === null || minutes > MAX_FOLLOW_MIN) return null;
    return { type: "chat-settings", patch: { followerMode: true, followerModeDurationMin: minutes } };
  }),
  chatMode("followersoff", { followerMode: false }),
  chatMode("subscribers", { subscriberMode: true }),
  chatMode("subscribersoff", { subscriberMode: false }),
  chatMode("emoteonly", { emoteMode: true }),
  chatMode("emoteonlyoff", { emoteMode: false }),
  chatMode("uniquechat", { uniqueMode: true }),
  chatMode("uniquechatoff", { uniqueMode: false }),
  noArgs("shield", "moderator:manage:shield_mode", { type: "shield", active: true }),
  noArgs("shieldoff", "moderator:manage:shield_mode", { type: "shield", active: false }),
  forTarget("shoutout", "moderator:manage:shoutouts", (login) => ({ type: "shoutout", login })),
  forTarget("raid", RAIDS, (login) => ({ type: "raid", login }), { confirm: true }),
  noArgs("unraid", RAIDS, { type: "unraid" }),
  command("commercial", "channel:edit:commercial", true, (args) => {
    const seconds = args === "" ? COMMERCIAL_SECONDS[0]! : Number(args);
    return COMMERCIAL_SECONDS.includes(seconds) ? { type: "commercial", seconds } : null;
  }, { confirm: true }),
  command("marker", "channel:manage:broadcast", true, (description) => ({ type: "marker", description })),
  forTarget("mod", MODERATORS, (login) => ({ type: "role", role: "moderator", login, grant: true }), { confirm: true }),
  forTarget("unmod", MODERATORS, (login) => ({ type: "role", role: "moderator", login, grant: false })),
  noArgs("mods", MODERATORS, { type: "list", role: "moderator" }),
  forTarget("vip", VIPS, (login) => ({ type: "role", role: "vip", login, grant: true })),
  forTarget("unvip", VIPS, (login) => ({ type: "role", role: "vip", login, grant: false })),
  noArgs("vips", VIPS, { type: "list", role: "vip" }),
  targetAndText("w", "user:manage:whispers", (login, message) => (message === "" ? null : { type: "whisper", login, message })),
  command("color", "user:manage:chat_color", true, (args) => {
    const color = toColor(args);
    return color === null ? null : { type: "color", color };
  }),
  // Steht nur für die Vorschlagsliste hier: `/me` geht unverändert über den Chat.
  command("me", [], true, () => null),
];

export const findSlashCommand = (name: string): SlashCommand | undefined => SLASH_COMMANDS.find((entry) => entry.name === name);

/** Eingabe (bereits ohne Leerzeichen am Rand) einordnen. */
export function parseSlashInput(input: string): SlashInput {
  if (!input.startsWith("/")) return { kind: "chat" };
  const match = /^\/(\S*)\s*([\s\S]*)$/.exec(input.trim());
  const typed = (match?.[1] ?? "").toLowerCase();
  const name = ALIASES[typed] ?? typed;
  const args = match?.[2] ?? "";
  if (name === "me") return args === "" ? { kind: "usage", name } : { kind: "chat" };
  const found = findSlashCommand(name);
  if (found === undefined) return { kind: UNSUPPORTED.has(name) ? "unsupported" : "unknown", name };
  const action = found.parse(args);
  return action === null ? { kind: "usage", name } : { kind: "run", command: found, action };
}

/** Vorschläge, solange nur der Befehlsname getippt wird. */
export function suggestSlashCommands(draft: string): SlashCommand[] {
  const typed = /^\/(\S*)$/.exec(draft)?.[1]?.toLowerCase();
  return typed === undefined ? [] : SLASH_COMMANDS.filter((entry) => entry.name.startsWith(typed));
}

/** Der Befehl, dessen Angaben gerade getippt werden (für die Hilfezeile). */
export function slashCommandBeingTyped(draft: string): SlashCommand | null {
  const typed = /^\/(\S+)\s/.exec(draft)?.[1]?.toLowerCase();
  const found = typed === undefined ? undefined : findSlashCommand(ALIASES[typed] ?? typed);
  return found?.hasArgs === true ? found : null;
}

/** Was Twitch zurückmeldet und die Oberfläche braucht. */
export interface SlashResult {
  chatSettings?: TwitchChatSettings;
  commercial?: TwitchCommercial;
  members?: TwitchMembers;
}

/** Befehl bei Twitch ausführen; Fehler werden geworfen. */
export async function runSlashAction(action: SlashAction): Promise<SlashResult> {
  const target = (login: string) => twitchApi.getUserId(login);
  switch (action.type) {
    case "clear":
      await twitchApi.clearChat();
      break;
    case "ban":
      await twitchApi.banUser(await target(action.login), action.reason);
      break;
    case "timeout":
      await twitchApi.timeoutUser(await target(action.login), action.seconds, action.reason);
      break;
    case "unban":
      await twitchApi.unbanUser(await target(action.login));
      break;
    case "warn":
      await twitchApi.warnUser(await target(action.login), action.reason);
      break;
    case "suspicious":
      await twitchApi.setSuspiciousStatus(await target(action.login), action.status);
      break;
    case "block":
      await twitchApi.setBlocked(await target(action.login), action.blocked);
      break;
    case "announce":
      await twitchApi.sendAnnouncement(action.message, action.color);
      break;
    case "chat-settings":
      return { chatSettings: await twitchApi.updateChatSettings(action.patch) };
    case "shield":
      await twitchApi.updateShieldMode(action.active);
      break;
    case "shoutout":
      await twitchApi.sendShoutout(action.login);
      break;
    case "raid":
      await twitchApi.startRaid(action.login);
      break;
    case "unraid":
      await twitchApi.cancelRaid();
      break;
    case "commercial":
      return { commercial: await twitchApi.startCommercial(action.seconds) };
    case "marker":
      await twitchApi.createStreamMarker(action.description);
      break;
    case "pin":
      await twitchApi.sendPinnedMessage(action.message);
      break;
    case "unpin":
      await twitchApi.unpinMessage();
      break;
    case "role": {
      const userId = await target(action.login);
      if (action.role === "moderator") await twitchApi.setModerator(userId, action.grant);
      else await twitchApi.setVip(userId, action.grant);
      break;
    }
    case "list":
      return { members: await twitchApi.listRoleMembers(action.role) };
    case "whisper":
      await twitchApi.sendWhisper(await target(action.login), action.message);
      break;
    case "color":
      await twitchApi.setChatColor(action.color);
      break;
  }
  return {};
}
