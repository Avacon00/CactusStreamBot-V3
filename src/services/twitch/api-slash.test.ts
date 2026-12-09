import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settingsRepo } from "@/services/database";
import { TwitchBroadcasterOnlyError, TwitchMessageDroppedError, TwitchNothingPinnedError, TwitchUserNotFoundError, twitchApi } from "./api";
import { twitchAuth } from "./auth";

beforeEach(() => {
  vi.spyOn(twitchApi, "resolveBroadcasterId").mockResolvedValue("123");
  vi.spyOn(twitchApi, "validateConnection").mockResolvedValue({ login: "streamerin", userId: "123" });
  vi.spyOn(twitchApi, "helixFetch").mockResolvedValue({ data: [] });
});
afterEach(() => vi.restoreAllMocks());

describe("targets of slash commands", () => {
  it("reads the user id for a login", async () => {
    vi.mocked(twitchApi.helixFetch).mockResolvedValue({ data: [{ id: "4711", login: "spammer" }] });
    await expect(twitchApi.getUserId("spammer")).resolves.toBe("4711");
    expect(twitchApi.helixFetch).toHaveBeenCalledExactlyOnceWith("users?login=spammer");
  });

  it("names the login that does not exist", async () => {
    for (const call of [() => twitchApi.getUserId("niemand"), () => twitchApi.startRaid("niemand"), () => twitchApi.sendShoutout("niemand")]) {
      const error = await call().then(() => null, (err: unknown) => err);
      expect(error).toBeInstanceOf(TwitchUserNotFoundError);
      expect(error).toMatchObject({ login: "niemand", message: 'Twitch channel "niemand" was not found' });
    }
    // Nach der erfolglosen Suche geht nichts Weiteres an Twitch.
    expect(vi.mocked(twitchApi.helixFetch).mock.calls.map(([path]) => path)).toEqual(Array(3).fill("users?login=niemand"));
  });
});

describe("follower mode", () => {
  it("sends the minimum follow time with the switch, also zero", async () => {
    await twitchApi.updateChatSettings({ followerMode: true, followerModeDurationMin: 0 });
    expect(twitchApi.helixFetch).toHaveBeenLastCalledWith("chat/settings?broadcaster_id=123&moderator_id=123", {
      method: "PATCH", body: { follower_mode: true, follower_mode_duration: 0 },
    });
    await twitchApi.updateChatSettings({ followerMode: true, followerModeDurationMin: 10_080 });
    expect(twitchApi.helixFetch).toHaveBeenLastCalledWith(expect.any(String), { method: "PATCH", body: { follower_mode: true, follower_mode_duration: 10_080 } });
  });

  it("leaves the stored follow time alone when none is given or the mode goes off", async () => {
    await twitchApi.updateChatSettings({ followerMode: true });
    expect(twitchApi.helixFetch).toHaveBeenLastCalledWith(expect.any(String), { method: "PATCH", body: { follower_mode: true } });
    await twitchApi.updateChatSettings({ followerMode: false, followerModeDurationMin: 5 });
    expect(twitchApi.helixFetch).toHaveBeenLastCalledWith(expect.any(String), { method: "PATCH", body: { follower_mode: false } });
  });
});

const MODERATOR = "broadcaster_id=123&moderator_id=123";
const calls = () => vi.mocked(twitchApi.helixFetch).mock.calls;

describe("calls for the commands about one person", () => {
  it("lifts bans, warns and marks suspicious accounts as the moderator", async () => {
    await twitchApi.unbanUser("4711");
    await twitchApi.warnUser("4711", "x".repeat(600));
    await twitchApi.setSuspiciousStatus("4711", "ACTIVE_MONITORING");
    await twitchApi.setSuspiciousStatus("4711", null);
    expect(calls()).toEqual([
      [`moderation/bans?${MODERATOR}&user_id=4711`, { method: "DELETE" }],
      [`moderation/warnings?${MODERATOR}`, { method: "POST", body: { data: { user_id: "4711", reason: "x".repeat(500) } } }],
      [`moderation/suspicious_users?${MODERATOR}`, { method: "POST", body: { user_id: "4711", status: "ACTIVE_MONITORING" } }],
      [`moderation/suspicious_users?${MODERATOR}&user_id=4711`, { method: "DELETE" }],
    ]);
  });

  it("blocks, whispers and changes the colour for the signed-in account", async () => {
    vi.mocked(twitchApi.validateConnection).mockResolvedValue({ login: "bot", userId: "999" });
    await twitchApi.setBlocked("4711", true);
    await twitchApi.setBlocked("4711", false);
    await twitchApi.sendWhisper("4711", "Hallo");
    await twitchApi.setChatColor("#9146FF");
    expect(calls()).toEqual([
      ["users/blocks?target_user_id=4711", { method: "PUT" }],
      ["users/blocks?target_user_id=4711", { method: "DELETE" }],
      ["whispers?from_user_id=999&to_user_id=4711", { method: "POST", body: { message: "Hallo" }, keepTokenOn401: /phone/i }],
      ["chat/color?user_id=999&color=%239146FF", { method: "PUT" }],
    ]);
  });
});

describe("calls only the channel account may make", () => {
  const owner: Array<[string, () => Promise<unknown>, [string, unknown?]]> = [
    ["mod", () => twitchApi.setModerator("4711", true), ["moderation/moderators?broadcaster_id=123&user_id=4711", { method: "POST" }]],
    ["unmod", () => twitchApi.setModerator("4711", false), ["moderation/moderators?broadcaster_id=123&user_id=4711", { method: "DELETE" }]],
    ["vip", () => twitchApi.setVip("4711", true), ["channels/vips?broadcaster_id=123&user_id=4711", { method: "POST" }]],
    ["unvip", () => twitchApi.setVip("4711", false), ["channels/vips?broadcaster_id=123&user_id=4711", { method: "DELETE" }]],
    ["commercial", () => twitchApi.startCommercial(60), ["channels/commercial", { method: "POST", body: { broadcaster_id: "123", length: 60 } }]],
    ["mods", () => twitchApi.listRoleMembers("moderator"), ["moderation/moderators?broadcaster_id=123&first=100"]],
    ["vips", () => twitchApi.listRoleMembers("vip"), ["channels/vips?broadcaster_id=123&first=100"]],
  ];

  it.each(owner)("%s goes to the matching endpoint", async (_name, run, expected) => {
    vi.mocked(twitchApi.helixFetch).mockResolvedValue({ data: [{ length: 60 }] });
    await run();
    expect(calls()).toEqual([expected.filter((part) => part !== undefined)]);
  });

  it.each(owner)("%s asks Twitch nothing with another account", async (_name, run) => {
    // Twitch antwortete mit 401, und darauf würde die App das Token erneuern.
    vi.mocked(twitchApi.validateConnection).mockResolvedValue({ login: "bot", userId: "999" });
    await expect(run()).rejects.toBeInstanceOf(TwitchBroadcasterOnlyError);
    expect(twitchApi.helixFetch).not.toHaveBeenCalled();
  });

  it("reports the length and message Twitch gives for a commercial", async () => {
    vi.mocked(twitchApi.helixFetch).mockResolvedValue({ data: [{ length: 90, message: "limited", retry_after: 480 }] });
    await expect(twitchApi.startCommercial(180)).resolves.toEqual({ seconds: 90, message: "limited", retryAfterSec: 480 });
  });

  it("lists display names and says when there are more", async () => {
    vi.mocked(twitchApi.helixFetch).mockResolvedValue({ data: [{ user_name: "Anna", user_login: "anna" }, { user_login: "ben" }], pagination: { cursor: "next" } });
    await expect(twitchApi.listRoleMembers("moderator")).resolves.toEqual({ names: ["Anna", "ben"], more: true });
    // Die letzte VIP-Seite trägt noch einen Zeiger: Nur eine volle Seite bedeutet „weitere“.
    await expect(twitchApi.listRoleMembers("vip")).resolves.toMatchObject({ more: false });
  });
});

describe("pinned messages", () => {
  it("sends and pins in one step", async () => {
    vi.mocked(twitchApi.helixFetch).mockResolvedValue({ data: [{ message_id: "m1", is_sent: true }] });
    await twitchApi.sendPinnedMessage("Hallo");
    expect(calls()).toEqual([["chat/messages", { method: "POST", body: { broadcaster_id: "123", sender_id: "123", message: "Hallo", pin: true } }]]);
  });

  it("says why Twitch did not accept the message", async () => {
    vi.mocked(twitchApi.helixFetch).mockResolvedValue({ data: [{ is_sent: false, drop_reason: { code: "msg_rejected", message: "Nope." } }] });
    await expect(twitchApi.sendPinnedMessage("Hallo")).rejects.toMatchObject({ reason: "Nope." });
    await expect(twitchApi.sendPinnedMessage("Hallo")).rejects.toBeInstanceOf(TwitchMessageDroppedError);
  });

  it("removes the pinned message, and says when there is none", async () => {
    vi.mocked(twitchApi.helixFetch).mockResolvedValueOnce({ data: [{ message_id: "m1" }] }).mockResolvedValueOnce({});
    await twitchApi.unpinMessage();
    expect(calls()).toEqual([[`chat/pins?${MODERATOR}`], [`chat/pins?${MODERATOR}&message_id=m1`, { method: "DELETE" }]]);
    vi.mocked(twitchApi.helixFetch).mockResolvedValue({ data: [] });
    await expect(twitchApi.unpinMessage()).rejects.toBeInstanceOf(TwitchNothingPinnedError);
  });
});

describe("unique chat", () => {
  it("switches unique chat mode", async () => {
    await twitchApi.updateChatSettings({ uniqueMode: true });
    expect(calls().at(-1)).toEqual([`chat/settings?${MODERATOR}`, { method: "PATCH", body: { unique_chat_mode: true } }]);
  });
});

describe("a 401 that is not about the token", () => {
  it("keeps the token when Twitch asks for a verified phone number, but renews it otherwise", async () => {
    vi.mocked(twitchApi.helixFetch).mockRestore();
    vi.spyOn(settingsRepo, "getAll").mockResolvedValue({ "twitch.clientId": "client" });
    vi.spyOn(twitchAuth, "getValidAccessToken").mockResolvedValue("token");
    const refresh = vi.spyOn(twitchAuth, "refreshAccessToken").mockResolvedValue("neu");
    const answer = (message: string) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message }), { status: 401 })));
    answer("The sender must have a verified phone number.");
    await expect(twitchApi.sendWhisper("4711", "Hallo")).rejects.toMatchObject({ status: 401 });
    expect(refresh).not.toHaveBeenCalled();
    answer("Invalid OAuth token");
    await expect(twitchApi.sendWhisper("4711", "Hallo")).rejects.toMatchObject({ status: 401 });
    expect(refresh).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
});
