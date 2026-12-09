import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Bildquellen der App", () => {
  it("erlaubt Bilder von GIPHY, sonst blieben Twitch-GIFs leer", () => {
    const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")) as { app: { security: { csp: string } } };
    const images = config.app.security.csp.split(";").map((part) => part.trim()).find((part) => part.startsWith("img-src "));
    expect(images?.split(" ")).toContain("https://*.giphy.com");
  });
});
