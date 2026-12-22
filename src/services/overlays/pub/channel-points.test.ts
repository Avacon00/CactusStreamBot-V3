/**
 * Das Kanalpunkte-Overlay hängt direkt an EventSub: Auch hier darf gesperrter Zuschauertext nicht nach OBS
 * (Audit H1). Die Einlösung selbst bleibt sichtbar.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TwitchEvent } from "@cactus/contracts";
import type { PublisherContext } from "../types";

const { onEvent, getAll } = vi.hoisted(() => ({ onEvent: vi.fn(), getAll: vi.fn() }));
vi.mock("@/services/twitch/eventsub", () => ({
  twitchEventSub: { onEvent, onState: vi.fn() },
  nativePollSnapshot: () => null,
}));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll, setMany: vi.fn() } }));

import { invalidateRulesCache } from "@/services/moderation/gate";
import { publishers } from "./stream";

const channelPoints = publishers.find((publisher) => publisher.id === "pub:channel-points")!;
const publish = vi.fn();
let emit!: (event: TwitchEvent) => void;

function redemption(id: string, userInput: string): TwitchEvent {
  return {
    eventId: id, subscriptionType: "channel.channel_points_custom_reward_redemption.add", atMs: 1, id,
    userId: "viewer", userName: "kaktus", rewardId: "r", rewardTitle: `Belohnung ${id}`, userInput, status: "unfulfilled",
  };
}

beforeEach(() => {
  invalidateRulesCache();
  getAll.mockResolvedValue({
    "moderation.rules": [{ id: "r1", kind: "blacklist", enabled: true, action: "delete", params: { terms: ["verboten"] } }],
  });
  publish.mockReset();
  onEvent.mockImplementation((callback: (event: TwitchEvent) => void) => {
    emit = callback;
    return () => undefined;
  });
  channelPoints.start({ publish, isPaired: () => true } as unknown as PublisherContext);
});

afterEach(() => channelPoints.stop());

it("veröffentlicht gesperrte Reward-Eingaben ohne Text und behält die Reihenfolge", async () => {
  emit(redemption("a", "das ist verboten"));
  emit(redemption("b", "alles gut"));
  await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
  const feed = publish.mock.calls.at(-1)![1].feed as Array<{ title: string; message?: string }>;
  expect(feed.map((entry) => [entry.title, entry.message])).toEqual([
    ["Belohnung a", undefined],
    ["Belohnung b", "alles gut"],
  ]);
  expect(JSON.stringify(publish.mock.calls)).not.toContain("verboten");
});

it("veröffentlicht nach dem Stoppen nichts mehr", async () => {
  emit(redemption("spät", "alles gut"));
  channelPoints.stop();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(publish).not.toHaveBeenCalled();
});

it("resync sendet die echte Einlösungsliste erneut (nach einem Overlay-Test) und nichts für fremde Routen", async () => {
  emit(redemption("a", "alles gut"));
  await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
  channelPoints.resync?.("channel-points");
  expect(publish).toHaveBeenCalledTimes(2);
  expect((publish.mock.calls.at(-1)![1].feed as Array<{ title: string }>).map((entry) => entry.title)).toEqual(["Belohnung a"]);
  channelPoints.resync?.("goals");
  expect(publish).toHaveBeenCalledTimes(2);
});

it("resync ohne Einlösungen sendet eine leere Liste statt Beispieldaten stehen zu lassen", () => {
  channelPoints.resync?.("channel-points");
  expect(publish).toHaveBeenCalledWith("channel-points", { feed: [] });
});
