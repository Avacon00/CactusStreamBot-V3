/** `createClip` liefert neben dem Bearbeitungslink die öffentliche Ansichtsadresse (Audit N1). */
import { afterEach, expect, it, vi } from "vitest";
import { twitchApi } from "./api";

afterEach(() => vi.restoreAllMocks());

it("leitet die Ansichtsadresse aus der Clip-ID ab und hält den Bearbeitungslink getrennt", async () => {
  vi.spyOn(twitchApi, "resolveBroadcasterId").mockResolvedValue("42");
  vi.spyOn(twitchApi, "helixFetch").mockResolvedValue({
    data: [{ id: "AwkwardHelplessSalamander-abc_1", edit_url: "https://clips.twitch.tv/AwkwardHelplessSalamander-abc_1/edit" }],
  });

  await expect(twitchApi.createClip()).resolves.toEqual({
    id: "AwkwardHelplessSalamander-abc_1",
    editUrl: "https://clips.twitch.tv/AwkwardHelplessSalamander-abc_1/edit",
    url: "https://clips.twitch.tv/AwkwardHelplessSalamander-abc_1",
  });
});

it("lässt aus einer ungewöhnlichen ID keine andere Adresse entstehen", async () => {
  vi.spyOn(twitchApi, "resolveBroadcasterId").mockResolvedValue("42");
  vi.spyOn(twitchApi, "helixFetch").mockResolvedValue({ data: [{ id: "x/edit?y=1", edit_url: "https://clips.twitch.tv/x/edit" }] });

  await expect(twitchApi.createClip()).resolves.toMatchObject({ url: "https://clips.twitch.tv/x%2Fedit%3Fy%3D1" });
});
