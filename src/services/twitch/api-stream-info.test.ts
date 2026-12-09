import { afterEach, expect, it, vi } from "vitest";
import { twitchApi } from "./api";

afterEach(() => vi.restoreAllMocks());

it("reads the stream ID and a confirmed zero count through an uncached Helix request", async () => {
  vi.spyOn(twitchApi, "resolveBroadcasterId").mockResolvedValue("123");
  const helix = vi.spyOn(twitchApi, "helixFetch").mockResolvedValue({
    data: [{
      id: "stream-456",
      type: "live",
      started_at: "2026-11-19T18:00:00Z",
      title: "Live now",
      game_name: "Just Chatting",
      viewer_count: 0,
    }],
  });
  await expect(twitchApi.getStreamInfo()).resolves.toEqual({
    live: true,
    streamId: "stream-456",
    startedAtMs: Date.parse("2026-11-19T18:00:00Z"),
    title: "Live now",
    gameName: "Just Chatting",
    viewerCount: 0,
  });
  expect(helix).toHaveBeenCalledWith("streams?user_id=123", { cache: "no-store" });
});
