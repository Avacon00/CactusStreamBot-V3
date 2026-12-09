// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Giveaway } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";

const { communityRepo, discord, recap } = vi.hoisted(() => ({
  communityRepo: {
    getGiveaway: vi.fn(),
    listGiveaways: vi.fn(),
    createGiveaway: vi.fn(),
    addGiveawayEntry: vi.fn(),
    setGiveawayStatus: vi.fn(),
  },
  discord: { notify: vi.fn(async () => true) },
  recap: { recordRecapEventSafely: vi.fn(async () => undefined) },
}));

vi.mock("@/services/database", () => ({ communityRepo }));
vi.mock("@/services/discord", () => ({ discordService: discord }));
vi.mock("./recap", () => ({ recordRecapEventSafely: recap.recordRecapEventSafely }));

import { giveawaysService } from "./giveaways";

function runningGiveaway(entries: Giveaway["entries"]): Giveaway {
  return {
    id: "gw-1",
    title: "Cactus Mug",
    keyword: "cactus",
    status: "running",
    entries,
    createdAtMs: 1,
  };
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  for (const fn of Object.values(communityRepo)) fn.mockReset();
  discord.notify.mockReset();
  discord.notify.mockResolvedValue(true);
  recap.recordRecapEventSafely.mockReset();
  recap.recordRecapEventSafely.mockResolvedValue(undefined);
});

describe("giveawaysService.draw Discord-Benachrichtigung", () => {
  it("sendet giveaway-winner an Discord, wenn ein Gewinner gezogen wurde", async () => {
    const gw = runningGiveaway([{ userId: "u-1", displayName: "WinnerFan", enteredAtMs: 2 }]);
    const ended: Giveaway = { ...gw, status: "ended", winnerId: "u-1", winnerDisplayName: "WinnerFan", endedAtMs: 3 };
    communityRepo.getGiveaway.mockResolvedValue(gw);
    communityRepo.setGiveawayStatus.mockResolvedValue(ended);

    const result = await giveawaysService.draw("gw-1");

    expect(result.winnerDisplayName).toBe("WinnerFan");
    expect(discord.notify).toHaveBeenCalledWith(
      "giveaway-winner",
      "Verlosung „Cactus Mug“: Gewinner ist WinnerFan",
    );
  });

  it("sendet keine Discord-Meldung, wenn keine Einträge vorhanden sind", async () => {
    const gw = runningGiveaway([]);
    const ended: Giveaway = { ...gw, status: "ended", endedAtMs: 3 };
    communityRepo.getGiveaway.mockResolvedValue(gw);
    communityRepo.setGiveawayStatus.mockResolvedValue(ended);

    await giveawaysService.draw("gw-1");

    expect(discord.notify).not.toHaveBeenCalled();
  });
});
