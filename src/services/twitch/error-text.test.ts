import { describe, expect, it } from "vitest";
import de from "@/languages/de.json";
import { TwitchApiError } from "./api-error";
import { twitchErrorText } from "./error-text";

function t(key: string): string {
  const value = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], de);
  if (typeof value !== "string") throw new Error(`missing i18n key ${key}`);
  return value;
}

const body = (message: string) => JSON.stringify({ error: "Bad Request", status: 400, message });

describe("twitchErrorText", () => {
  it("übersetzt die bekannten Twitch-Regeln", () => {
    expect(twitchErrorText(new TwitchApiError(400, body("The broadcaster may not give themselves a Shoutout.")), t)).toContain("eigenen Kanal");
    expect(twitchErrorText(new TwitchApiError(400, body("The broadcaster is not streaming live or does not have one or more viewers.")), t)).toContain("live");
    expect(twitchErrorText(new TwitchApiError(403, body("Missing scope: moderator:manage:chat_settings")), t)).toContain("unter Konten frei");
  });

  it("ordnet Statuscodes zu 401, 429 und 5xx", () => {
    expect(twitchErrorText(new TwitchApiError(401, "{}"), t)).toContain("abgelehnt");
    expect(twitchErrorText(new TwitchApiError(429, "{}"), t)).toContain("Zu viele Anfragen");
    expect(twitchErrorText(new TwitchApiError(503, "x"), t)).toContain("antwortet gerade nicht");
  });

  it("lässt Unbekanntes im Rohtext und behält die Meldung der Fehlerklasse", () => {
    const err = new TwitchApiError(400, body("Etwas völlig Neues"));
    expect(twitchErrorText(err, t)).toBe(err.message);
    expect(err.message).toContain("Twitch API 400");
    expect(err.helixMessage).toBe("Etwas völlig Neues");
    expect(twitchErrorText(new Error("kaputt"), t)).toBe("kaputt");
  });
});

describe("twitchErrorText — gespeicherte Rohtexte", () => {
  it("erkennt den Status im Rohtext einer gespeicherten Fehlermeldung", () => {
    expect(twitchErrorText('Twitch API 429: {"message":"Too many"}', t)).toContain("Zu viele Anfragen");
    expect(twitchErrorText('Twitch API 400: {"message":"Missing scope: moderator:manage:announcements"}', t)).toContain("unter Konten frei");
  });
});
