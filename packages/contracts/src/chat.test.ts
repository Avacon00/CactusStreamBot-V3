import { describe, expect, it } from "vitest";
import type { NormalizedChatMessage } from "./chat";
import { isCommandEligible } from "./chat";

function msg(over: Partial<NormalizedChatMessage>): NormalizedChatMessage {
  return {
    id: "m1",
    provider: "twitch",
    channelId: "ch1",
    messageId: "twitch:m1",
    userId: "u1",
    displayName: "Tester",
    roles: ["everyone"],
    text: "!sr https://youtu.be/dQw4w9WgXcQ",
    timestampMs: 1730000000000,
    ...over,
  };
}

describe("isCommandEligible (§11: nur Twitch-Nutzernachrichten lösen Befehls-/Community-Pfade aus)", () => {
  it("Twitch-Nutzernachricht ist berechtigt", () => {
    expect(isCommandEligible(msg({}))).toBe(true);
  });

  it("System-/Automod-Hinweis ist nie berechtigt", () => {
    expect(isCommandEligible(msg({ isSystem: true }))).toBe(false);
  });

  it("YouTube löst keine Twitch-Pfade aus (Feed-only)", () => {
    expect(isCommandEligible(msg({ provider: "youtube" }))).toBe(false);
    expect(isCommandEligible(msg({ provider: "youtube", isSystem: false }))).toBe(false);
  });

  it("isSystem:false ist kein Ausschluss (Twitch bleibt berechtigt)", () => {
    expect(isCommandEligible(msg({ isSystem: false }))).toBe(true);
  });
});
