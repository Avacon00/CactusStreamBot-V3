import { describe, expect, it } from "vitest";
import { missingScopes, SCOPES_CHAT_MODERATION } from "./use-twitch-scopes";

describe("missingScopes", () => {
  it("meldet nur belegte fehlende Rechte", () => {
    expect(missingScopes(["chat:read", "moderator:manage:chat_settings"], SCOPES_CHAT_MODERATION)).toEqual([
      "moderator:manage:announcements",
    ]);
    expect(missingScopes(["moderator:manage:chat_settings", "moderator:manage:announcements"], SCOPES_CHAT_MODERATION)).toEqual([]);
  });

  it("behauptet nichts, wenn die Liste unbekannt ist", () => {
    expect(missingScopes(undefined, SCOPES_CHAT_MODERATION)).toBeNull();
    expect(missingScopes([], SCOPES_CHAT_MODERATION)).toBeNull();
    expect(missingScopes("chat:read", SCOPES_CHAT_MODERATION)).toBeNull();
  });
});
