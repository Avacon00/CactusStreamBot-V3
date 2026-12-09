import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NormalizedChatMessage } from "@cactus/contracts";

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("../client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../client")>(),
  getDb,
}));
vi.mock("@/services/community/recap", () => ({ recordRecapEventSafely: vi.fn() }));
vi.mock("@/services/community/loyalty", () => ({ loyaltyService: { grantChatPoints: vi.fn() } }));
vi.mock("@/services/discord", () => ({ discordService: { notify: vi.fn() } }));

import { runCommunityForChatMessage } from "@/hooks/use-community";
import { giveawaysService } from "@/services/community/giveaways";
import { communityRepo } from "./community";

const migrations = new URL("../../../../src-tauri/migrations/", import.meta.url);
const START = 1_700_000_000_000;
const MINUTE = 60_000;
let sqlite: DatabaseSync;

function migrate(name: string): void {
  sqlite.exec(readFileSync(new URL(name, migrations), "utf8"));
}

function chat(overrides: Partial<NormalizedChatMessage> = {}): NormalizedChatMessage {
  return {
    id: "twitch:reply", messageId: "reply", provider: "twitch", channelId: "channel",
    userId: "winner", displayName: "Winner", roles: ["everyone"], text: "I'm here",
    timestampMs: Date.now(), ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  sqlite = new DatabaseSync(":memory:");
  migrate("001_initial.sql");
  migrate("002_maintenance_and_indexes.sql");
  migrate("003_soundboard_metadata.sql");
  sqlite.exec(`
    INSERT INTO giveaways (id, title, keyword, status, winner_id, winner_display_name, created_at_ms, ended_at_ms)
    VALUES ('legacy-winner', 'Old mug', 'old', 'ended', 'viewer', 'Viewer', 1, 2),
           ('legacy-open', 'Old stickers', '!join', 'running', NULL, NULL, 1, NULL);
    INSERT INTO giveaway_entries VALUES ('legacy-open', 'old-entry', 'Old entry', 2);
  `);
  migrate("004_community_giveaways.sql");
  getDb.mockResolvedValue({
    select: async (sql: string, params: SQLInputValue[] = []) => sqlite.prepare(sql).all(...params),
    execute: async (sql: string, params: SQLInputValue[] = []) => ({
      rowsAffected: sqlite.prepare(sql).run(...params).changes,
    }),
  });
});

afterEach(() => {
  sqlite?.close();
  vi.useRealTimers();
});

it("preserves legacy entries and winners with no retroactive deadlines", async () => {
  expect(await communityRepo.getGiveaway("legacy-winner")).toEqual({
    id: "legacy-winner", title: "Old mug", keyword: "old", status: "ended",
    winnerId: "viewer", winnerDisplayName: "Viewer", createdAtMs: 1, endedAtMs: 2, entries: [],
  });
  await runCommunityForChatMessage(chat({ text: " !JOIN " }));
  expect((await communityRepo.getGiveaway("legacy-open"))?.entries.map((entry) => entry.userId))
    .toEqual(["old-entry", "winner"]);
});

it("persists entry requirements and stops chat entries at the cutoff while allowing a draw", async () => {
  const g = await giveawaysService.create({
    title: "", keyword: "!CACTUS", responseWindowMinutes: 3, entryWindowMinutes: 5, subscribersOnly: true,
  });
  expect(await communityRepo.getGiveaway(g.id)).toMatchObject({
    title: "!CACTUS", keyword: "CACTUS", responseWindowMinutes: 3,
    entryClosesAtMs: START + 5 * MINUTE, subscribersOnly: true,
  });

  await runCommunityForChatMessage(chat({ text: "!cactus", roles: ["vip", "moderator"] }));
  await runCommunityForChatMessage(chat({ text: "!cactus", roles: ["subscriber"], badges: ["premium/1"] }));
  expect((await communityRepo.getGiveaway(g.id))?.entries).toEqual([]);
  await runCommunityForChatMessage(chat({ text: "!cactus", roles: ["subscriber"], badges: ["founder/0"] }));
  await runCommunityForChatMessage(chat({ text: "!cactus", roles: ["subscriber"], badges: ["subscriber/1"] }));

  vi.setSystemTime(START + 5 * MINUTE);
  await runCommunityForChatMessage(chat({ text: "!cactus", userId: "late", roles: ["subscriber"] }));
  expect(await giveawaysService.enter(g.id, "late", "Late", true)).toBe(false);
  expect((await communityRepo.getGiveaway(g.id))?.entries.map((entry) => entry.userId)).toEqual(["winner"]);
  expect(await giveawaysService.draw(g.id)).toMatchObject({
    status: "ended", winnerId: "winner", responseDeadlineAtMs: START + 8 * MINUTE,
  });
});

it("keeps untimed entries open and stores no deadline when a draw has no winner", async () => {
  const open = await giveawaysService.create({ title: "Open", keyword: "open", entryWindowMinutes: 0 });
  const empty = await giveawaysService.create({ title: "Empty", keyword: "empty", responseWindowMinutes: 2 });
  vi.setSystemTime(START + 60 * MINUTE);
  expect(await giveawaysService.enter(open.id, "later", "Later")).toBe(true);
  expect((await communityRepo.getGiveaway(open.id))?.entryClosesAtMs).toBeUndefined();
  expect((await giveawaysService.draw(open.id)).responseDeadlineAtMs).toBe(START + 63 * MINUTE);
  const closed = await giveawaysService.draw(empty.id);
  expect(closed.status).toBe("ended");
  expect(closed.winnerId).toBeUndefined();
  expect(closed.responseDeadlineAtMs).toBeUndefined();
});

it("commits only one of two concurrent draw requests", async () => {
  const g = await giveawaysService.create({ title: "Mug", keyword: "mug", responseWindowMinutes: 2 });
  await giveawaysService.enter(g.id, "viewer", "Viewer");
  const results = await Promise.allSettled([giveawaysService.draw(g.id), giveawaysService.draw(g.id)]);
  expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(await communityRepo.getGiveaway(g.id)).toMatchObject({
    winnerId: "viewer", responseDeadlineAtMs: START + 2 * MINUTE,
  });
});

it("rejects a draw snapshot that omits a newly committed entrant", async () => {
  const g = await giveawaysService.create({ title: "Mug", keyword: "mug" });
  await giveawaysService.enter(g.id, "viewer", "Viewer");
  await expect(communityRepo.setGiveawayStatus(g, "ended", {
    endedAtMs: START, expectedEntryCount: 0,
  })).rejects.toThrow(/changed/);
  expect((await communityRepo.getGiveaway(g.id))?.status).toBe("running");
  expect((await giveawaysService.draw(g.id)).winnerId).toBe("viewer");
});

it("records only the first in-window Twitch reply from the drawn winner", async () => {
  const g = await giveawaysService.create({ title: "Mug", keyword: "mug", responseWindowMinutes: 2 });
  await giveawaysService.enter(g.id, "winner", "Winner");
  await giveawaysService.draw(g.id);
  const reloaded = await communityRepo.getGiveaway(g.id);
  expect(reloaded?.responseDeadlineAtMs).toBe(START + 2 * MINUTE);

  await runCommunityForChatMessage(chat({ timestampMs: START - 1 }));
  await runCommunityForChatMessage(chat({ timestampMs: START + 1, userId: "bystander" }));
  await runCommunityForChatMessage(chat({ timestampMs: START + 1, provider: "youtube" }));
  await runCommunityForChatMessage(chat({ timestampMs: START + 2 * MINUTE }));
  expect((await communityRepo.getGiveaway(g.id))?.winnerRespondedAtMs).toBeUndefined();

  await runCommunityForChatMessage(chat({ timestampMs: START + MINUTE }));
  await runCommunityForChatMessage(chat({ timestampMs: START + MINUTE + 1 }));
  expect((await communityRepo.getGiveaway(g.id))?.winnerRespondedAtMs).toBe(START + MINUTE);
});

it("rerolls an expired unanswered draw, gives the replacement a fresh deadline and rejects stale evidence", async () => {
  const g = await giveawaysService.create({ title: "Mug", keyword: "mug", responseWindowMinutes: 2 });
  await giveawaysService.enter(g.id, "first", "First");
  await giveawaysService.enter(g.id, "second", "Second");
  const first = await giveawaysService.draw(g.id);
  await expect(giveawaysService.redraw(g.id)).rejects.toThrow(/response/);

  vi.setSystemTime(START + 2 * MINUTE);
  const second = await giveawaysService.redraw(g.id);
  expect(second.winnerId).toBe(first.winnerId === "first" ? "second" : "first");
  expect(second.responseDeadlineAtMs).toBe(START + 4 * MINUTE);
  await expect(giveawaysService.saveEvidence(g.id, first.winnerId!, first.endedAtMs, {
    prizeReceived: true, reason: "", moderatorNote: "",
  })).rejects.toThrow(/winner/);
  expect((await communityRepo.getGiveaway(g.id))?.evidence).toBeUndefined();
});

it("saves and reloads received and unreceived evidence with the moderator note", async () => {
  const id = "legacy-winner";
  await expect(giveawaysService.saveEvidence(id, "viewer", 2, {
    prizeReceived: false, reason: "   ", moderatorNote: "Followed up",
  })).rejects.toThrow(/reason/);
  expect((await communityRepo.getGiveaway(id))?.evidence).toBeUndefined();

  await giveawaysService.saveEvidence(id, "viewer", 2, {
    prizeReceived: false, reason: " No delivery address ", moderatorNote: " Followed up ",
  });
  expect((await communityRepo.getGiveaway(id))?.evidence).toEqual({
    prizeReceived: false, reason: "No delivery address", moderatorNote: "Followed up", savedAtMs: START,
  });

  await giveawaysService.saveEvidence(id, "viewer", 2, {
    prizeReceived: true, reason: "No delivery address", moderatorNote: "Delivered on retry",
  });
  expect((await communityRepo.getGiveaway(id))?.evidence).toEqual({
    prizeReceived: true, reason: "", moderatorNote: "Delivered on retry", savedAtMs: START,
  });
  await expect(giveawaysService.saveEvidence("legacy-open", "winner", undefined, {
    prizeReceived: true, reason: "", moderatorNote: "",
  })).rejects.toThrow(/winner/);
});
