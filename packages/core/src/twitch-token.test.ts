import { describe, expect, it } from "vitest";
import {
  TWITCH_TOKEN_REFRESH_MARGIN_MS,
  TWITCH_TOKEN_WARN_MS,
  twitchTokenExpiresAt,
  twitchTokenLevel,
  twitchTokenRefreshDue,
} from "./twitch-token";

const NOW = 1_000_000;

describe("Twitch-Token-Lebensdauer", () => {
  it("rechnet expires_in in einen Zeitpunkt um; 0 heißt: läuft nicht ab", () => {
    expect(twitchTokenExpiresAt(3600, NOW)).toBe(NOW + 3_600_000);
    expect(twitchTokenExpiresAt(0, NOW)).toBeNull();
    expect(twitchTokenExpiresAt(Number.NaN, NOW)).toBeNull();
  });

  it("warnt in der letzten Stunde und meldet Ablauf ehrlich", () => {
    expect(twitchTokenLevel(null, NOW)).toBe("ok");
    expect(twitchTokenLevel(NOW + TWITCH_TOKEN_WARN_MS + 1, NOW)).toBe("ok");
    expect(twitchTokenLevel(NOW + TWITCH_TOKEN_WARN_MS, NOW)).toBe("warn");
    expect(twitchTokenLevel(NOW, NOW)).toBe("expired");
  });

  it("erneuert nur kurz vor Ablauf und nur mit Refresh-Token", () => {
    const soon = NOW + TWITCH_TOKEN_REFRESH_MARGIN_MS;
    expect(twitchTokenRefreshDue(soon, NOW, true)).toBe(true);
    expect(twitchTokenRefreshDue(soon + 1, NOW, true)).toBe(false);
    expect(twitchTokenRefreshDue(soon, NOW, false)).toBe(false);
    expect(twitchTokenRefreshDue(null, NOW, true)).toBe(false);
    expect(twitchTokenRefreshDue(NOW - 1, NOW, true)).toBe(true);
  });
});
