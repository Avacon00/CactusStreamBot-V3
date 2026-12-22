/**
 * Fusion-Chat unter Dauerverkehr (Audit N4): OBS bekommt in festen Abständen den neuesten freigegebenen Stand,
 * auch wenn nie eine Pause entsteht.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NormalizedChatMessage } from "@cactus/contracts";
import type { PublisherContext } from "../types";

vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll: async () => ({}), setMany: vi.fn() } }));
vi.mock("@/services/twitch/eventsub", () => ({ twitchEventSub: { onEvent: vi.fn(() => () => undefined), onState: vi.fn() } }));

import { useChatStore } from "@/stores/useChatStore";
import { publishers } from "./chat";

const fusion = publishers.find((publisher) => publisher.id === "pub:fusion-chat")!;
const publish = vi.fn();

function message(n: number): NormalizedChatMessage {
  return {
    id: `twitch:${n}`, provider: "twitch", channelId: "1", messageId: String(n), userId: "u", displayName: "V",
    roles: ["everyone"], text: `nachricht ${n}`, timestampMs: n,
  };
}

/** Letzter veröffentlichter Text. */
function latest(): string | undefined {
  return (publish.mock.calls.at(-1)?.[1] as { messages: Array<{ text: string }> }).messages.at(-1)?.text;
}

beforeEach(() => {
  vi.useFakeTimers();
  useChatStore.getState().clear();
  publish.mockReset();
  fusion.start({ publish, isPaired: () => true } as unknown as PublisherContext);
});

afterEach(() => {
  fusion.stop();
  vi.useRealTimers();
});

it("veröffentlicht bei Dauerverkehr spätestens alle 500 ms den neuesten Stand", async () => {
  const published: Array<string | undefined> = [];
  // Alle 100 ms eine Nachricht, drei Sekunden lang, ohne Pause.
  for (let n = 1; n <= 30; n += 1) {
    useChatStore.getState().push(message(n));
    await vi.advanceTimersByTimeAsync(100);
    if (publish.mock.calls.length > published.length) published.push(latest());
  }
  expect(published).toEqual([5, 10, 15, 20, 25, 30].map((n) => `nachricht ${n}`));
});

it("bündelt einen Schub zu einer Veröffentlichung und bleibt danach still", async () => {
  for (let n = 1; n <= 20; n += 1) useChatStore.getState().push(message(n));
  await vi.advanceTimersByTimeAsync(499);
  expect(publish).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(latest()).toBe("nachricht 20");
  await vi.advanceTimersByTimeAsync(5_000);
  expect(publish).toHaveBeenCalledTimes(1);
});

it("lässt nach einer Löschung keine veraltete Veröffentlichung nachlaufen", async () => {
  useChatStore.getState().push(message(1));
  useChatStore.getState().push(message(2));
  useChatStore.getState().remove({ kind: "message", messageId: "2" });
  expect(publish).toHaveBeenCalledTimes(1);
  expect(latest()).toBe("nachricht 1");
  await vi.advanceTimersByTimeAsync(5_000);
  expect(publish).toHaveBeenCalledTimes(1);
});

it("resync sendet den echten Chat sofort erneut (nach einem Overlay-Test), fremde Routen nicht", async () => {
  useChatStore.getState().push(message(1));
  await vi.advanceTimersByTimeAsync(500);
  expect(publish).toHaveBeenCalledTimes(1);
  fusion.resync?.("fusion-chat");
  expect(publish).toHaveBeenCalledTimes(2);
  expect(latest()).toBe("nachricht 1");
  fusion.resync?.("goals");
  expect(publish).toHaveBeenCalledTimes(2);
});
