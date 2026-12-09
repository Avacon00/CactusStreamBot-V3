import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getUserId: vi.fn(),
  clearChat: vi.fn(),
  banUser: vi.fn(),
  timeoutUser: vi.fn(),
  sendAnnouncement: vi.fn(),
  updateChatSettings: vi.fn(),
  updateShieldMode: vi.fn(),
  sendShoutout: vi.fn(),
  startRaid: vi.fn(),
  cancelRaid: vi.fn(),
  createStreamMarker: vi.fn(),
  unbanUser: vi.fn(),
  warnUser: vi.fn(),
  setSuspiciousStatus: vi.fn(),
  setBlocked: vi.fn(),
  startCommercial: vi.fn(),
  sendPinnedMessage: vi.fn(),
  unpinMessage: vi.fn(),
  setModerator: vi.fn(),
  setVip: vi.fn(),
  listRoleMembers: vi.fn(),
  sendWhisper: vi.fn(),
  setChatColor: vi.fn(),
}));
vi.mock("./api", () => ({ twitchApi: api }));

import { parseSlashInput, runSlashAction, slashCommandBeingTyped, suggestSlashCommands, type SlashAction } from "./slash-commands";

function action(input: string): SlashAction {
  const parsed = parseSlashInput(input);
  if (parsed.kind !== "run") throw new Error(`${input} → ${parsed.kind}`);
  return parsed.action;
}
const kind = (input: string): string => parseSlashInput(input).kind;

describe("parseSlashInput", () => {
  it("leaves normal messages and /me to the chat", () => {
    expect(kind("hallo zusammen")).toBe("chat");
    expect(kind("nutzt !sr oder a/b")).toBe("chat");
    expect(kind("/me winkt")).toBe("chat");
    expect(kind("/ME winkt")).toBe("chat");
    expect(kind("/me")).toBe("usage");
  });

  it("reads moderation commands with their target", () => {
    expect(action("/clear")).toEqual({ type: "clear" });
    expect(action("/CLEAR")).toEqual({ type: "clear" });
    expect(action("/ban @Boeser_User  wirbt für  Links")).toEqual({ type: "ban", login: "boeser_user", reason: "wirbt für  Links" });
    expect(action("/ban spammer")).toEqual({ type: "ban", login: "spammer", reason: "" });
    expect(action("/timeout spammer")).toEqual({ type: "timeout", login: "spammer", seconds: 600, reason: "" });
    expect(action("/timeout spammer 90")).toEqual({ type: "timeout", login: "spammer", seconds: 90, reason: "" });
    expect(action("/timeout spammer 10m zu viel Caps")).toEqual({ type: "timeout", login: "spammer", seconds: 600, reason: "zu viel Caps" });
    expect(action("/timeout spammer 1d2h")).toEqual({ type: "timeout", login: "spammer", seconds: 93_600, reason: "" });
    expect(action("/timeout spammer 2w")).toEqual({ type: "timeout", login: "spammer", seconds: 1_209_600, reason: "" });
  });

  it("refuses incomplete or impossible arguments instead of guessing", () => {
    for (const input of [
      "/ban", "/ban böse!", "/ban " + "a".repeat(26),
      // „/clear name“ würde den Chat für alle leeren, obwohl eine Person gemeint sein könnte.
      "/clear spammer",
      "/timeout", "/timeout spammer 0", "/timeout spammer 3w", "/timeout spammer morgen",
      "/announce", "/slow 2", "/slow 121", "/slow abc", "/slow 10 20", "/slowoff jetzt",
      "/followers 4mo", "/followers bald", "/subscribers x", "/shield x", "/raid", "/shoutout", "/shoutout a b", "/unraid x",
    ]) {
      expect([input, kind(input)]).toEqual([input, "usage"]);
    }
    // Wie bei Twitch: Eine Zahl ohne Einheit sind Sekunden, der Rest ist der Grund.
    expect(action("/timeout spammer 10 Minuten")).toEqual({ type: "timeout", login: "spammer", seconds: 10, reason: "Minuten" });
  });

  it("reads announcements with their colour", () => {
    expect(action("/announce Gleich geht es weiter")).toEqual({ type: "announce", color: "primary", message: "Gleich geht es weiter" });
    for (const color of ["blue", "green", "orange", "purple"] as const) {
      expect(action(`/announce${color} Hallo`)).toEqual({ type: "announce", color, message: "Hallo" });
    }
  });

  it("reads the chat modes", () => {
    const patch = (input: string) => {
      const result = action(input);
      if (result.type !== "chat-settings") throw new Error(input);
      return result.patch;
    };
    expect(patch("/slow")).toEqual({ slowMode: true, slowModeWaitSec: 30 });
    expect(patch("/slow 5")).toEqual({ slowMode: true, slowModeWaitSec: 5 });
    expect(patch("/slowoff")).toEqual({ slowMode: false });
    expect(patch("/followers")).toEqual({ followerMode: true, followerModeDurationMin: 0 });
    expect(patch("/followers 10")).toEqual({ followerMode: true, followerModeDurationMin: 10 });
    expect(patch("/followers 10m")).toEqual({ followerMode: true, followerModeDurationMin: 10 });
    expect(patch("/followers 1h")).toEqual({ followerMode: true, followerModeDurationMin: 60 });
    expect(patch("/followers 1w")).toEqual({ followerMode: true, followerModeDurationMin: 10_080 });
    expect(patch("/followers 3mo")).toEqual({ followerMode: true, followerModeDurationMin: 129_600 });
    expect(patch("/followersoff")).toEqual({ followerMode: false });
    expect(patch("/subscribers")).toEqual({ subscriberMode: true });
    expect(patch("/subscribersoff")).toEqual({ subscriberMode: false });
    expect(patch("/emoteonly")).toEqual({ emoteMode: true });
    expect(patch("/emoteonlyoff")).toEqual({ emoteMode: false });
  });

  it("reads the channel commands", () => {
    expect(action("/shield")).toEqual({ type: "shield", active: true });
    expect(action("/shieldoff")).toEqual({ type: "shield", active: false });
    expect(action("/shoutout @Freundin")).toEqual({ type: "shoutout", login: "freundin" });
    expect(action("/raid Freundin")).toEqual({ type: "raid", login: "freundin" });
    expect(action("/unraid")).toEqual({ type: "unraid" });
    expect(action("/marker")).toEqual({ type: "marker", description: "" });
    expect(action("/marker Boss besiegt")).toEqual({ type: "marker", description: "Boss besiegt" });
  });

  it("asks for confirmation only where it cannot be taken back or hands out rights", () => {
    const inputs = [
      "/clear", "/ban x", "/raid x", "/mod x", "/commercial", "/timeout x", "/slow", "/unraid", "/shield", "/announce x",
      "/unmod x", "/vip x", "/unban x", "/warn x Spam", "/block x", "/pin hallo", "/w x hallo",
    ];
    const confirmed = inputs.filter((input) => {
      const parsed = parseSlashInput(input);
      return parsed.kind === "run" && parsed.command.confirm === true;
    });
    expect(confirmed).toEqual(["/clear", "/ban x", "/raid x", "/mod x", "/commercial"]);
  });

  it("reads the commands about one person", () => {
    expect(action("/unban @Boeser_User")).toEqual({ type: "unban", login: "boeser_user" });
    expect(action("/untimeout spammer")).toEqual({ type: "unban", login: "spammer" });
    expect(action("/warn spammer Bitte keine Links")).toEqual({ type: "warn", login: "spammer", reason: "Bitte keine Links" });
    expect(action("/monitor x")).toEqual({ type: "suspicious", login: "x", status: "ACTIVE_MONITORING" });
    expect(action("/restrict x")).toEqual({ type: "suspicious", login: "x", status: "RESTRICTED" });
    expect(action("/unmonitor x")).toEqual({ type: "suspicious", login: "x", status: null });
    expect(action("/unrestrict x")).toEqual({ type: "suspicious", login: "x", status: null });
    expect(action("/block x")).toEqual({ type: "block", login: "x", blocked: true });
    expect(action("/unblock x")).toEqual({ type: "block", login: "x", blocked: false });
    expect(action("/mod x")).toEqual({ type: "role", role: "moderator", login: "x", grant: true });
    expect(action("/unmod x")).toEqual({ type: "role", role: "moderator", login: "x", grant: false });
    expect(action("/vip x")).toEqual({ type: "role", role: "vip", login: "x", grant: true });
    expect(action("/unvip x")).toEqual({ type: "role", role: "vip", login: "x", grant: false });
    expect(action("/mods")).toEqual({ type: "list", role: "moderator" });
    expect(action("/vips")).toEqual({ type: "list", role: "vip" });
    expect(action("/w @Freundin Hi, wie  geht's?")).toEqual({ type: "whisper", login: "freundin", message: "Hi, wie  geht's?" });
    expect(action("/whisper freundin Hi")).toEqual({ type: "whisper", login: "freundin", message: "Hi" });
  });

  it("reads commercial, pin, unique chat and colour", () => {
    expect(action("/commercial")).toEqual({ type: "commercial", seconds: 30 });
    expect(action("/commercial 180")).toEqual({ type: "commercial", seconds: 180 });
    expect(action("/pin Heute um 20 Uhr Community-Abend")).toEqual({ type: "pin", message: "Heute um 20 Uhr Community-Abend" });
    expect(action("/unpin")).toEqual({ type: "unpin" });
    expect(action("/uniquechat")).toEqual({ type: "chat-settings", patch: { uniqueMode: true } });
    expect(action("/uniquechatoff")).toEqual({ type: "chat-settings", patch: { uniqueMode: false } });
    expect(action("/color blue")).toEqual({ type: "color", color: "blue" });
    // Schreibweisen, die Menschen tippen, werden zu Twitchs Namen.
    expect(action("/color HotPink")).toEqual({ type: "color", color: "hot_pink" });
    expect(action("/color spring_green")).toEqual({ type: "color", color: "spring_green" });
    expect(action("/color #9146ff")).toEqual({ type: "color", color: "#9146FF" });
  });

  it("refuses incomplete or impossible arguments of the person and channel commands", () => {
    for (const input of [
      "/unban", "/unban a b", "/warn", "/warn spammer", "/monitor", "/restrict a b", "/block", "/mod", "/mod a b", "/unvip",
      "/mods x", "/vips x", "/w", "/w freundin", "/w nicht!gültig hallo", "/commercial 45", "/commercial 210", "/commercial abc",
      "/pin", "/unpin x", "/uniquechat x", "/color", "/color pink", "/color #12", "/color blue red",
    ]) {
      expect([input, kind(input)]).toEqual([input, "usage"]);
    }
  });

  it("tells commands the app cannot run apart from unknown ones, and never treats them as chat", () => {
    for (const input of ["/delete x", "/poll", "/prediction", "/usercard x", "/gift 5", "/disconnect"]) {
      expect([input, kind(input)]).toEqual([input, "unsupported"]);
    }
    for (const input of ["/clea", "/xyz", "/", "/ clear", "//shrug"]) {
      expect([input, kind(input)]).toEqual([input, "unknown"]);
    }
  });
});

describe("suggestions", () => {
  const names = (draft: string) => suggestSlashCommands(draft).map((command) => command.name);

  it("offers every command after a slash and narrows while typing", () => {
    expect(names("/").length).toBeGreaterThan(20);
    expect(names("/").slice(0, 3)).toEqual(["clear", "ban", "timeout"]);
    expect(names("/sl")).toEqual(["slow", "slowoff"]);
    expect(names("/SL")).toEqual(["slow", "slowoff"]);
    expect(names("/announce")).toEqual(["announce", "announceblue", "announcegreen", "announceorange", "announcepurple"]);
  });

  it("stops offering once arguments are typed, and never for normal text", () => {
    expect(names("/slow ")).toEqual([]);
    expect(names("/ban x")).toEqual([]);
    expect(names("hallo /sl")).toEqual([]);
    expect(names(" /sl")).toEqual([]);
    expect(names("/xyz")).toEqual([]);
    expect(names("")).toEqual([]);
  });

  it("names the command whose arguments are being typed", () => {
    expect(slashCommandBeingTyped("/timeout ")?.name).toBe("timeout");
    expect(slashCommandBeingTyped("/Timeout spammer 10m")?.name).toBe("timeout");
    expect(slashCommandBeingTyped("/timeout")).toBeNull();
    expect(slashCommandBeingTyped("/clear ")).toBeNull();
    expect(slashCommandBeingTyped("/xyz ")).toBeNull();
  });
});

describe("runSlashAction", () => {
  beforeEach(() => {
    for (const mock of Object.values(api)) mock.mockReset().mockResolvedValue(undefined);
    api.getUserId.mockResolvedValue("4711");
  });

  it("looks up the target before banning or timing out", async () => {
    await runSlashAction({ type: "ban", login: "spammer", reason: "Links" });
    expect(api.getUserId).toHaveBeenCalledWith("spammer");
    expect(api.banUser).toHaveBeenCalledExactlyOnceWith("4711", "Links");
    await runSlashAction({ type: "timeout", login: "spammer", seconds: 90, reason: "" });
    expect(api.timeoutUser).toHaveBeenCalledExactlyOnceWith("4711", 90, "");
  });

  it("does nothing to anybody when the name does not exist", async () => {
    api.getUserId.mockRejectedValue(new Error("not found"));
    await expect(runSlashAction({ type: "ban", login: "niemand", reason: "" })).rejects.toThrow("not found");
    expect(api.banUser).not.toHaveBeenCalled();
  });

  it("calls the matching Twitch function for every other command", async () => {
    await runSlashAction({ type: "clear" });
    await runSlashAction({ type: "announce", color: "blue", message: "Hallo" });
    await runSlashAction({ type: "shield", active: true });
    await runSlashAction({ type: "shoutout", login: "freundin" });
    await runSlashAction({ type: "raid", login: "freundin" });
    await runSlashAction({ type: "unraid" });
    await runSlashAction({ type: "marker", description: "Boss" });
    expect(api.clearChat).toHaveBeenCalledOnce();
    expect(api.sendAnnouncement).toHaveBeenCalledExactlyOnceWith("Hallo", "blue");
    expect(api.updateShieldMode).toHaveBeenCalledExactlyOnceWith(true);
    expect(api.sendShoutout).toHaveBeenCalledExactlyOnceWith("freundin");
    expect(api.startRaid).toHaveBeenCalledExactlyOnceWith("freundin");
    expect(api.cancelRaid).toHaveBeenCalledOnce();
    expect(api.createStreamMarker).toHaveBeenCalledExactlyOnceWith("Boss");
  });

  it("looks up the person for every command about one", async () => {
    const cases: Array<[SlashAction, ReturnType<typeof vi.fn>, unknown[]]> = [
      [{ type: "unban", login: "x" }, api.unbanUser, ["4711"]],
      [{ type: "warn", login: "x", reason: "Spam" }, api.warnUser, ["4711", "Spam"]],
      [{ type: "suspicious", login: "x", status: "RESTRICTED" }, api.setSuspiciousStatus, ["4711", "RESTRICTED"]],
      [{ type: "block", login: "x", blocked: false }, api.setBlocked, ["4711", false]],
      [{ type: "role", role: "moderator", login: "x", grant: true }, api.setModerator, ["4711", true]],
      [{ type: "role", role: "vip", login: "x", grant: false }, api.setVip, ["4711", false]],
      [{ type: "whisper", login: "x", message: "Hi" }, api.sendWhisper, ["4711", "Hi"]],
    ];
    for (const [input, mock, args] of cases) {
      api.getUserId.mockClear();
      await runSlashAction(input);
      expect(api.getUserId).toHaveBeenCalledExactlyOnceWith("x");
      expect(mock).toHaveBeenLastCalledWith(...args);
    }
  });

  it("runs the channel commands and hands back what Twitch reports", async () => {
    api.startCommercial.mockResolvedValue({ seconds: 60, message: "", retryAfterSec: 480 });
    api.listRoleMembers.mockResolvedValue({ names: ["Anna"], more: false });
    await expect(runSlashAction({ type: "commercial", seconds: 60 })).resolves.toEqual({ commercial: { seconds: 60, message: "", retryAfterSec: 480 } });
    await expect(runSlashAction({ type: "list", role: "vip" })).resolves.toEqual({ members: { names: ["Anna"], more: false } });
    await runSlashAction({ type: "pin", message: "Hallo" });
    await runSlashAction({ type: "unpin" });
    await runSlashAction({ type: "color", color: "blue" });
    expect(api.startCommercial).toHaveBeenCalledExactlyOnceWith(60);
    expect(api.listRoleMembers).toHaveBeenCalledExactlyOnceWith("vip");
    expect(api.sendPinnedMessage).toHaveBeenCalledExactlyOnceWith("Hallo");
    expect(api.unpinMessage).toHaveBeenCalledOnce();
    expect(api.setChatColor).toHaveBeenCalledExactlyOnceWith("blue");
    expect(api.getUserId).not.toHaveBeenCalled();
  });

  it("hands back the chat settings Twitch reports", async () => {
    const settings = { slowMode: true, slowModeWaitSec: 5, followerMode: false, subscriberMode: false, emoteMode: false };
    api.updateChatSettings.mockResolvedValue(settings);
    await expect(runSlashAction({ type: "chat-settings", patch: { slowMode: true, slowModeWaitSec: 5 } })).resolves.toEqual({ chatSettings: settings });
    expect(api.updateChatSettings).toHaveBeenCalledExactlyOnceWith({ slowMode: true, slowModeWaitSec: 5 });
  });
});
