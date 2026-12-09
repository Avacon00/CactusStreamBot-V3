import { describe, expect, it } from "vitest";
import { validateDiscordWebhookUrl } from "@/services/discord";

// Generische Testvektoren — KEIN echtes Webhook-Material (§10).
const VALID = "https://discord.com/api/webhooks/1234567890/abcdefghijkl";

describe("validateDiscordWebhookUrl (§10/§16)", () => {
  it("akzeptiert gültige https-Webhook-URLs", () => {
    expect(validateDiscordWebhookUrl(VALID)).toBeNull();
    expect(validateDiscordWebhookUrl(`  ${VALID}  `)).toBeNull();
    expect(validateDiscordWebhookUrl("https://discordapp.com/api/webhooks/1/a")).toBeNull();
  });

  it("lehnt ab: leer, http, fremder Host, falscher Pfad, Credentials, Unsinn", () => {
    expect(validateDiscordWebhookUrl("")).toMatch(/empty/);
    expect(validateDiscordWebhookUrl("http://discord.com/api/webhooks/1/a")).toMatch(/protocol/);
    expect(validateDiscordWebhookUrl("https://evil.example/api/webhooks/1/a")).toMatch(/host/);
    expect(validateDiscordWebhookUrl("https://discord.com/api/other")).toMatch(/webhook/);
    expect(validateDiscordWebhookUrl("https://user:pw@discord.com/api/webhooks/1/a")).toMatch(/credentials/);
    expect(validateDiscordWebhookUrl("not a url")).toMatch(/not a valid URL/);
  });

  it("Meldungen enthalten nie die Eingabe-URL oder Token-Material (§10)", () => {
    const bad = [
      "http://discord.com/api/webhooks/1/SUPERSECRET",
      "https://evil.example/api/webhooks/2/SUPERSECRET",
      "https://discord.com/api/elsewhere/SUPERSECRET",
      "https://user:SUPERSECRET@discord.com/api/webhooks/1/a",
    ];
    for (const url of bad) {
      const msg = validateDiscordWebhookUrl(url);
      expect(msg).not.toBeNull();
      expect(msg).not.toContain("SUPERSECRET");
      expect(msg).not.toContain(url);
    }
  });
});
