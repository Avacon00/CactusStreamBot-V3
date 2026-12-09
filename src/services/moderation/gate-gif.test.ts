import { describe, expect, it, vi } from "vitest";
import type { ModerationContext, NormalizedChatMessage } from "@cactus/contracts";

const { evaluate } = vi.hoisted(() => ({ evaluate: vi.fn((_ctx: ModerationContext) => []) }));
vi.mock("./index", () => ({
  moderationService: {
    loadRules: async () => [{ id: "r", kind: "caps", enabled: true, action: "delete", params: {} }],
    evaluate,
  },
}));

import { decideChatModeration, invalidateRulesCache } from "./gate";

const message = (patch: Partial<NormalizedChatMessage>): NormalizedChatMessage => ({
  id: "twitch:m1", provider: "twitch", channelId: "c1", messageId: "m1", userId: "u1", displayName: "Zuschauerin",
  roles: ["subscriber"], text: "hallo", timestampMs: 1, ...patch,
});

describe("Moderation einer Nachricht mit GIF", () => {
  it("gibt den Regeln den Text ohne die Platzhalter mit", async () => {
    invalidateRulesCache();
    await decideChatModeration(message({
      text: "😀 [Hi GIF] schau [YES GIF]",
      gifs: [{ id: "a", start: 2, end: 9, url: "https://i.giphy.com/a.gif" }, { id: "b", start: 17, end: 25, url: "https://i.giphy.com/b.gif" }],
    }));
    expect(evaluate.mock.lastCall?.[0]).toMatchObject({ text: "😀 [Hi GIF] schau [YES GIF]", typedText: "😀  schau " });
  });

  it("lässt das Feld bei Nachrichten ohne GIF weg", async () => {
    await decideChatModeration(message({}));
    expect(evaluate.mock.lastCall?.[0]).not.toHaveProperty("typedText");
  });
});
