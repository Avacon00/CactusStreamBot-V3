import { beforeEach, expect, it, vi } from "vitest";
import { runCommunityForChatMessage } from "@/hooks/use-community";
import { recapService } from "./recap";

const { eventsRepo, communityRepo } = vi.hoisted(() => ({
  eventsRepo: { getOpenSession: vi.fn(), startSession: vi.fn(), endSession: vi.fn() },
  communityRepo: { listRunningGiveawayKeywords: vi.fn(), addGiveawayEntry: vi.fn(), recordGiveawayResponse: vi.fn() },
}));
vi.mock("@/services/database", () => ({ eventsRepo, communityRepo }));
vi.mock("@/services/community/loyalty", () => ({ loyaltyService: { grantChatPoints: vi.fn() } }));

beforeEach(() => vi.resetAllMocks());

it("Chat nimmt ein gespeichertes Giveaway ohne geladene Community-Seite an", async () => {
  communityRepo.listRunningGiveawayKeywords.mockResolvedValue([{ id: "previous", keyword: "!Join" }]);
  communityRepo.addGiveawayEntry.mockResolvedValue(true);
  const message = {
    id: "msg", provider: "twitch", channelId: "channel", userId: "viewer", displayName: "Viewer",
    messageId: "message-1", timestampMs: 1, roles: ["everyone"], text: " !JOIN  ",
  } as const;
  await runCommunityForChatMessage({ ...message, roles: [...message.roles] });
  expect(communityRepo.addGiveawayEntry).toHaveBeenCalledExactlyOnceWith("previous", "viewer", "Viewer", undefined, false);
  await runCommunityForChatMessage({ ...message, roles: [...message.roles], text: "!other" });
  expect(communityRepo.addGiveawayEntry).toHaveBeenCalledTimes(1);
});

it("Recap übernimmt denselben Stream und ersetzt eine verwaiste Sitzung beim Streamwechsel", async () => {
  eventsRepo.getOpenSession.mockResolvedValue({ session_id: "old", started_at_ms: 1000 });
  await recapService.reconcileStream(true, 1000, 2000);
  expect(eventsRepo.startSession).not.toHaveBeenCalled();
  expect(eventsRepo.endSession).not.toHaveBeenCalled();

  await recapService.reconcileStream(true, 5000, 8000);
  expect(eventsRepo.endSession).toHaveBeenCalledExactlyOnceWith("old", 5000);
  expect(eventsRepo.startSession).toHaveBeenCalledExactlyOnceWith(undefined, 5000);
  expect(eventsRepo.endSession).toHaveBeenCalledBefore(eventsRepo.startSession);

  eventsRepo.getOpenSession.mockResolvedValue({ session_id: "current", started_at_ms: 5000 });
  await recapService.reconcileStream(false, undefined, 9000);
  expect(eventsRepo.endSession).toHaveBeenLastCalledWith("current", 9000);
  expect(eventsRepo.startSession).toHaveBeenCalledTimes(1);
});

it("Recap startet beim Einstieg in einen bereits laufenden Stream", async () => {
  eventsRepo.getOpenSession.mockResolvedValue(null);
  await recapService.reconcileStream(true, 5000, 9000);
  expect(eventsRepo.startSession).toHaveBeenCalledExactlyOnceWith(undefined, 5000);
  expect(eventsRepo.endSession).not.toHaveBeenCalled();
});
