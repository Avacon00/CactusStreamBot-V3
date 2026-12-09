import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { twitchApi } from "./api";

const categories = {
  aggression: 1,
  bullying: 2,
  disability: 3,
  misogyny: 4,
  race_ethnicity_or_religion: 1,
  sex_based_terms: 2,
  sexuality_sex_or_gender: 3,
  swearing: 0,
} as const;
const response = {
  data: [{ broadcaster_id: "123", moderator_id: "456", overall_level: null, ...categories }],
};
const endpoint = "moderation/automod/settings?broadcaster_id=123&moderator_id=456";

beforeEach(() => {
  vi.spyOn(twitchApi, "resolveBroadcasterId").mockResolvedValue("123");
  vi.spyOn(twitchApi, "validateConnection").mockResolvedValue({ login: "mod", userId: "456" });
  vi.spyOn(twitchApi, "helixFetch").mockResolvedValue(response);
});

afterEach(() => vi.restoreAllMocks());

describe("Twitch AutoMod settings", () => {
  it("uses the configured broadcaster and authorizing moderator and reads the actual levels", async () => {
    await expect(twitchApi.getAutoModSettings()).resolves.toEqual({
      broadcasterId: "123", moderatorId: "456", overall: null, categories,
    });
    expect(twitchApi.helixFetch).toHaveBeenCalledWith(endpoint);
  });

  it("sends complete category settings or the overall level on its own", async () => {
    const loaded = await twitchApi.getAutoModSettings();
    await twitchApi.updateAutoModSettings({ ...loaded, categories: { ...categories, bullying: 3 } });
    expect(twitchApi.helixFetch).toHaveBeenLastCalledWith(endpoint, {
      method: "PUT", body: { ...categories, bullying: 3 },
    });
    await twitchApi.updateAutoModSettings({ ...loaded, overall: 4 });
    expect(twitchApi.helixFetch).toHaveBeenLastCalledWith(endpoint, { method: "PUT", body: { overall_level: 4 } });
  });

  it("rejects incomplete provider values and avoids writing after the channel changes", async () => {
    vi.mocked(twitchApi.helixFetch).mockResolvedValueOnce({ data: [{ ...response.data[0], disability: undefined }] });
    await expect(twitchApi.getAutoModSettings()).rejects.toThrow(/AutoMod/);
    const loaded = await twitchApi.getAutoModSettings();
    vi.mocked(twitchApi.resolveBroadcasterId).mockResolvedValue("789");
    await expect(twitchApi.updateAutoModSettings({ ...loaded, overall: 1 })).rejects.toThrow(/channel changed/);
    expect(vi.mocked(twitchApi.helixFetch).mock.calls.every(([, options]) => options?.method !== "PUT")).toBe(true);
  });
});

it("retains an unban request when Helix reports that approval remains pending", async () => {
  vi.mocked(twitchApi.helixFetch).mockResolvedValueOnce({ data: [{ id: "req", status: "pending" }] });
  await expect(twitchApi.resolveUnbanRequest("req", "approved")).rejects.toThrow(/did not confirm/);
  vi.mocked(twitchApi.helixFetch).mockResolvedValueOnce({ data: [{ id: "req", status: "approved" }] });
  await expect(twitchApi.resolveUnbanRequest("req", "approved")).resolves.toBeUndefined();
});
