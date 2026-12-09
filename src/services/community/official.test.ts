import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getDb, runTransaction } = vi.hoisted(() => ({ getDb: vi.fn(), runTransaction: vi.fn() }));
vi.mock("@/services/database/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/database/client")>(),
  getDb,
  runTransaction,
}));
vi.mock("./recap", () => ({ recordRecapEventSafely: vi.fn() }));
vi.mock("@/services/twitch/api", () => ({
  twitchApi: {
    createPoll: vi.fn(), getPoll: vi.fn(), endPoll: vi.fn(),
    createPrediction: vi.fn(), getPrediction: vi.fn(), updatePrediction: vi.fn(),
  },
}));

import { twitchApi } from "@/services/twitch/api";
import { communityRepo } from "@/services/database/repositories/community";
import { pollsService } from "./polls";
import { predictionsService } from "./predictions";

const api = vi.mocked(twitchApi);
const migrations = new URL("../../../src-tauri/migrations/", import.meta.url);
let sqlite: DatabaseSync;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  for (const name of [
    "001_initial.sql", "002_maintenance_and_indexes.sql", "003_soundboard_metadata.sql",
    "004_community_giveaways.sql", "006_official_polls_predictions.sql",
  ]) sqlite.exec(readFileSync(new URL(name, migrations), "utf8"));
  getDb.mockResolvedValue({
    select: async (sql: string, params: SQLInputValue[] = []) => sqlite.prepare(sql).all(...params),
    execute: async (sql: string, params: SQLInputValue[] = []) => ({ rowsAffected: Number(sqlite.prepare(sql).run(...params).changes) }),
  });
  runTransaction.mockImplementation(async (statements: Array<{ sql: string; binds: SQLInputValue[]; expectRowsAffected?: number }>) => {
    sqlite.exec("BEGIN");
    try {
      const results = statements.map((s) => {
        const changes = Number(sqlite.prepare(s.sql).run(...s.binds).changes);
        if (s.expectRowsAffected !== undefined && changes !== s.expectRowsAffected) throw new Error("unexpected rows affected");
        return { rowsAffected: changes };
      });
      sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  });
});
afterEach(() => {
  sqlite.close();
  vi.resetAllMocks();
});

const remotePoll = (status: "ACTIVE" | "TERMINATED", votes: [number, number]) => ({
  id: "tw-poll", title: "Spiel?", status,
  choices: [{ id: "c1", title: "A", votes: votes[0] }, { id: "c2", title: "B", votes: votes[1] }],
});

describe("official polls", () => {
  it("starts on Twitch, stores the Twitch id and mirrors votes from Twitch only", async () => {
    api.createPoll.mockResolvedValue(remotePoll("ACTIVE", [0, 0]));
    const poll = await pollsService.createOfficial({ question: "Spiel?", options: ["A", "B"], durationSeconds: 300 });
    expect(api.createPoll).toHaveBeenCalledWith({ title: "Spiel?", choices: ["A", "B"], durationSeconds: 300 });
    expect(poll).toMatchObject({ status: "running", twitchId: "tw-poll", options: [{ label: "A", votes: 0 }, { label: "B", votes: 0 }] });

    await expect(pollsService.vote(poll.id, "viewer", 0)).rejects.toThrow(/counted on Twitch/);

    api.getPoll.mockResolvedValue(remotePoll("ACTIVE", [4, 2]));
    expect(await pollsService.syncRunningOfficial()).toEqual({ changed: true });
    expect((await communityRepo.getPoll(poll.id))?.options.map((o) => o.votes)).toEqual([4, 2]);
    expect(await pollsService.syncRunningOfficial()).toEqual({ changed: false });
  });

  it("ends on Twitch first and stores the final result", async () => {
    api.createPoll.mockResolvedValue(remotePoll("ACTIVE", [0, 0]));
    const poll = await pollsService.createOfficial({ question: "Spiel?", options: ["A", "B"], durationSeconds: 60 });
    api.endPoll.mockResolvedValue(remotePoll("TERMINATED", [7, 1]));
    const closed = await pollsService.close(poll.id);
    expect(api.endPoll).toHaveBeenCalledWith("tw-poll", "TERMINATED");
    expect(closed).toMatchObject({ status: "closed", options: [{ votes: 7 }, { votes: 1 }] });
  });

  it("keeps the last stored state and reports the error when Twitch cannot be read", async () => {
    api.createPoll.mockResolvedValue(remotePoll("ACTIVE", [0, 0]));
    const poll = await pollsService.createOfficial({ question: "Spiel?", options: ["A", "B"], durationSeconds: 60 });
    api.getPoll.mockRejectedValue(new Error("Twitch API 500"));
    expect(await pollsService.syncRunningOfficial()).toEqual({ changed: false, error: "Twitch API 500" });
    expect((await communityRepo.getPoll(poll.id))?.status).toBe("running");
  });

  it("stores nothing when Twitch refuses to create the poll", async () => {
    api.createPoll.mockRejectedValue(new Error("scope missing"));
    await expect(pollsService.createOfficial({ question: "Q", options: ["A", "B"], durationSeconds: 60 })).rejects.toThrow("scope missing");
    expect(await communityRepo.listPolls()).toEqual([]);
  });

  it("withdraws the poll from Twitch when it cannot be saved locally, and says so when that fails too", async () => {
    api.createPoll.mockResolvedValue(remotePoll("ACTIVE", [0, 0]));
    api.endPoll.mockResolvedValue(remotePoll("TERMINATED", [0, 0]));
    const create = vi.spyOn(communityRepo, "createPoll").mockRejectedValueOnce(new Error("database is locked"));
    await expect(pollsService.createOfficial({ question: "Spiel?", options: ["A", "B"], durationSeconds: 60 }))
      .rejects.toThrow(/withdrawn from Twitch: database is locked/);
    expect(api.endPoll).toHaveBeenCalledWith("tw-poll", "ARCHIVED");

    create.mockRejectedValueOnce(new Error("database is locked"));
    api.endPoll.mockRejectedValueOnce(new Error("Twitch API 500"));
    await expect(pollsService.createOfficial({ question: "Spiel?", options: ["A", "B"], durationSeconds: 60 }))
      .rejects.toThrow(/running on Twitch but could not be saved.*End it on Twitch/);
    create.mockRestore();
  });

  it("keeps local polls counting chat votes", async () => {
    const poll = await pollsService.create({ question: "Lokal?", options: ["Ja", "Nein"] });
    expect(poll.twitchId).toBeUndefined();
    await pollsService.vote(poll.id, "u1", 1);
    expect((await communityRepo.getPoll(poll.id))?.options.map((o) => o.votes)).toEqual([0, 1]);
    expect(api.endPoll).not.toHaveBeenCalled();
    expect((await pollsService.close(poll.id)).status).toBe("closed");
  });
});

const remotePrediction = (status: "ACTIVE" | "LOCKED" | "RESOLVED" | "CANCELED", extra: { winner?: string; points?: [number, number] } = {}) => ({
  id: "tw-pred", title: "Gewinnt er?", status,
  ...(extra.winner ? { winningOutcomeId: extra.winner } : {}),
  outcomes: [
    { id: "o1", title: "Ja", users: extra.points ? 3 : 0, channelPoints: extra.points?.[0] ?? 0 },
    { id: "o2", title: "Nein", users: extra.points ? 1 : 0, channelPoints: extra.points?.[1] ?? 0 },
  ],
});

describe("official predictions", () => {
  it("uses Twitch's outcome ids and follows lock, resolve and totals", async () => {
    api.createPrediction.mockResolvedValue(remotePrediction("ACTIVE"));
    const created = await predictionsService.createOfficial({ title: "Gewinnt er?", outcomes: ["Ja", "Nein"], windowSeconds: 300 });
    expect(created).toMatchObject({ status: "open", twitchId: "tw-pred", outcomes: [{ id: "o1" }, { id: "o2" }] });

    api.updatePrediction.mockResolvedValueOnce(remotePrediction("LOCKED", { points: [500, 100] }));
    const locked = await predictionsService.lock(created.id);
    expect(api.updatePrediction).toHaveBeenCalledWith("tw-pred", { status: "LOCKED" });
    expect(locked).toMatchObject({ status: "locked", outcomes: [{ points: 500, backers: 3 }, { points: 100, backers: 1 }] });

    api.updatePrediction.mockResolvedValueOnce(remotePrediction("RESOLVED", { winner: "o1", points: [500, 100] }));
    expect(await predictionsService.resolve(created.id, "o1")).toMatchObject({ status: "resolved", winnerOutcomeId: "o1" });
    expect(api.updatePrediction).toHaveBeenLastCalledWith("tw-pred", { status: "RESOLVED", winningOutcomeId: "o1" });
  });

  it("changes nothing locally when Twitch rejects the change", async () => {
    api.createPrediction.mockResolvedValue(remotePrediction("ACTIVE"));
    const created = await predictionsService.createOfficial({ title: "Gewinnt er?", outcomes: ["Ja", "Nein"], windowSeconds: 60 });
    api.updatePrediction.mockRejectedValue(new Error("Twitch API 400"));
    await expect(predictionsService.resolve(created.id, "o2")).rejects.toThrow("Twitch API 400");
    expect((await communityRepo.getPrediction(created.id))?.status).toBe("open");
  });

  it("cancels on Twitch, syncs running ones and refuses local chat betting", async () => {
    api.createPrediction.mockResolvedValue(remotePrediction("ACTIVE"));
    const created = await predictionsService.createOfficial({ title: "Gewinnt er?", outcomes: ["Ja", "Nein"], windowSeconds: 60 });
    await expect(predictionsService.back(created.id, "o1", 10)).rejects.toThrow(/on Twitch/);

    api.getPrediction.mockResolvedValue(remotePrediction("ACTIVE", { points: [50, 0] }));
    expect(await predictionsService.syncRunningOfficial()).toEqual({ changed: true });
    expect((await communityRepo.getPrediction(created.id))?.outcomes[0]).toMatchObject({ points: 50, backers: 3 });

    api.updatePrediction.mockResolvedValue(remotePrediction("CANCELED"));
    expect(await predictionsService.cancel(created.id)).toMatchObject({ status: "cancelled" });
    expect(api.updatePrediction).toHaveBeenLastCalledWith("tw-pred", { status: "CANCELED" });
  });

  it("cancels the prediction on Twitch when it cannot be saved locally", async () => {
    api.createPrediction.mockResolvedValue(remotePrediction("ACTIVE"));
    api.updatePrediction.mockResolvedValue(remotePrediction("CANCELED"));
    const create = vi.spyOn(communityRepo, "createPrediction").mockRejectedValueOnce(new Error("database is locked"));
    await expect(predictionsService.createOfficial({ title: "Gewinnt er?", outcomes: ["Ja", "Nein"], windowSeconds: 60 }))
      .rejects.toThrow(/cancelled on Twitch.*database is locked/);
    expect(api.updatePrediction).toHaveBeenCalledWith("tw-pred", { status: "CANCELED" });

    create.mockRejectedValueOnce(new Error("database is locked"));
    api.updatePrediction.mockRejectedValueOnce(new Error("Twitch API 500"));
    await expect(predictionsService.createOfficial({ title: "Gewinnt er?", outcomes: ["Ja", "Nein"], windowSeconds: 60 }))
      .rejects.toThrow(/Cancel it on Twitch before starting another/);
    create.mockRestore();
  });

  it("cancels a local prediction without Twitch", async () => {
    const local = await predictionsService.create({ title: "Lokal", outcomes: ["A", "B"] });
    expect(await predictionsService.cancel(local.id)).toMatchObject({ status: "cancelled" });
    expect(api.updatePrediction).not.toHaveBeenCalled();
  });
});
