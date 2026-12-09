import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { twitchApi } from "./api";

const poll = {
  data: [{ id: "p1", title: "Spiel?", status: "ACTIVE", choices: [{ id: "c1", title: "A", votes: 0 }, { id: "c2", title: "B", votes: 3 }] }],
};
const prediction = {
  data: [{
    id: "r1", title: "Gewinnt er?", status: "LOCKED", winning_outcome_id: "",
    outcomes: [{ id: "o1", title: "Ja", users: 2, channel_points: 500 }, { id: "o2", title: "Nein", users: 1, channel_points: 100 }],
  }],
};

beforeEach(() => {
  vi.spyOn(twitchApi, "resolveBroadcasterId").mockResolvedValue("123");
  vi.spyOn(twitchApi, "helixFetch").mockResolvedValue(poll);
});
afterEach(() => vi.restoreAllMocks());

describe("official Twitch polls", () => {
  it("creates a poll with trimmed text and parses the answer", async () => {
    await expect(twitchApi.createPoll({ title: " Spiel? ", choices: ["A", " B "], durationSeconds: 300 })).resolves.toEqual({
      id: "p1", title: "Spiel?", status: "ACTIVE",
      choices: [{ id: "c1", title: "A", votes: 0 }, { id: "c2", title: "B", votes: 3 }],
    });
    expect(twitchApi.helixFetch).toHaveBeenCalledWith("polls", {
      method: "POST",
      body: { broadcaster_id: "123", title: "Spiel?", choices: [{ title: "A" }, { title: "B" }], duration: 300 },
    });
  });

  it("refuses values Twitch would reject before sending anything", async () => {
    await expect(twitchApi.createPoll({ title: "x".repeat(61), choices: ["A", "B"], durationSeconds: 60 })).rejects.toThrow(/60/);
    await expect(twitchApi.createPoll({ title: "t", choices: ["A"], durationSeconds: 60 })).rejects.toThrow(/2 to 5/);
    await expect(twitchApi.createPoll({ title: "t", choices: ["A", "B"], durationSeconds: 10 })).rejects.toThrow(/15 to 1800/);
    await expect(twitchApi.createPoll({ title: "t", choices: ["A", " "], durationSeconds: 60 })).rejects.toThrow(/empty/);
    expect(twitchApi.helixFetch).not.toHaveBeenCalled();
  });

  it("ends and reads a poll", async () => {
    await twitchApi.endPoll("p1");
    expect(twitchApi.helixFetch).toHaveBeenLastCalledWith("polls", { method: "PATCH", body: { broadcaster_id: "123", id: "p1", status: "TERMINATED" } });
    await twitchApi.getPoll("p1");
    expect(twitchApi.helixFetch).toHaveBeenLastCalledWith("polls?broadcaster_id=123&id=p1");
  });

  it("explains a rejected request with the missing scope", async () => {
    vi.mocked(twitchApi.helixFetch).mockRejectedValueOnce(new Error("Twitch API 401: missing scope"));
    await expect(twitchApi.createPoll({ title: "t", choices: ["A", "B"], durationSeconds: 60 })).rejects.toThrow(/channel:manage:polls/);
  });

  it("rejects an unreadable answer instead of inventing a poll", async () => {
    vi.mocked(twitchApi.helixFetch).mockResolvedValueOnce({ data: [] });
    await expect(twitchApi.getPoll("p1")).rejects.toThrow(/unreadable/);
  });
});

describe("official Twitch predictions", () => {
  beforeEach(() => {
    vi.mocked(twitchApi.helixFetch).mockResolvedValue(prediction);
  });

  it("creates a prediction and maps outcomes", async () => {
    const created = await twitchApi.createPrediction({ title: "Gewinnt er?", outcomes: ["Ja", "Nein"], windowSeconds: 300 });
    expect(created.outcomes).toEqual([
      { id: "o1", title: "Ja", users: 2, channelPoints: 500 },
      { id: "o2", title: "Nein", users: 1, channelPoints: 100 },
    ]);
    expect(created.winningOutcomeId).toBeUndefined();
    expect(twitchApi.helixFetch).toHaveBeenCalledWith("predictions", {
      method: "POST",
      body: { broadcaster_id: "123", title: "Gewinnt er?", outcomes: [{ title: "Ja" }, { title: "Nein" }], prediction_window: 300 },
    });
  });

  it("checks limits", async () => {
    await expect(twitchApi.createPrediction({ title: "x".repeat(46), outcomes: ["A", "B"], windowSeconds: 60 })).rejects.toThrow(/45/);
    await expect(twitchApi.createPrediction({ title: "t", outcomes: ["A", "B"], windowSeconds: 20 })).rejects.toThrow(/30 to 1800/);
    await expect(twitchApi.createPrediction({ title: "t", outcomes: Array.from({ length: 11 }, (_, i) => `o${i}`), windowSeconds: 60 })).rejects.toThrow(/2 to 10/);
  });

  it("locks, resolves with a winner and cancels", async () => {
    await twitchApi.updatePrediction("r1", { status: "LOCKED" });
    expect(twitchApi.helixFetch).toHaveBeenLastCalledWith("predictions", { method: "PATCH", body: { broadcaster_id: "123", id: "r1", status: "LOCKED" } });
    await twitchApi.updatePrediction("r1", { status: "RESOLVED", winningOutcomeId: "o1" });
    expect(twitchApi.helixFetch).toHaveBeenLastCalledWith("predictions", {
      method: "PATCH", body: { broadcaster_id: "123", id: "r1", status: "RESOLVED", winning_outcome_id: "o1" },
    });
    await twitchApi.updatePrediction("r1", { status: "CANCELED" });
    await expect(twitchApi.updatePrediction("r1", { status: "RESOLVED", winningOutcomeId: " " })).rejects.toThrow(/winning/);
  });

  it("mentions Affiliate/Partner when Twitch refuses", async () => {
    vi.mocked(twitchApi.helixFetch).mockRejectedValueOnce(new Error("Twitch API 403: forbidden"));
    await expect(twitchApi.createPrediction({ title: "t", outcomes: ["A", "B"], windowSeconds: 60 })).rejects.toThrow(/Affiliate/);
  });
});
