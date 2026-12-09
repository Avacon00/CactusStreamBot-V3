import { expect, it } from "vitest";
import { runtimeStrings } from "./runtime-strings";

it("die Live-Meldung für Discord führt zum Kanal", () => {
  expect(runtimeStrings().discordStreamLive("kaktus")).toContain("https://twitch.tv/kaktus");
  expect(runtimeStrings().discordStreamLive("")).not.toContain("twitch.tv");
});
