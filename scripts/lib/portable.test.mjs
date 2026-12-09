import { describe, expect, it } from "vitest";
import { userDataIn } from "./portable.mjs";

describe("portables Paket", () => {
  it("lässt Programmdateien durch", () => {
    expect(userDataIn(["CactusStreamBot.exe", "LIESMICH.txt", "licenses/Geist-OFL.txt", "streamdeck\\com.cactusstreambot.deck.sdPlugin\\bin\\plugin.js"])).toEqual([]);
  });

  it("meldet alles, was aus einer Benutzung stammt", () => {
    const used = ["data", "data\\cactus.db", "x/cactus.db-wal", "streamdeck/a.sdPlugin/logs/a.0.log", "overlay-pairings.json", "location.txt", ".bot.cactus.stream.v3.factory-reset"];
    expect(userDataIn(used)).toEqual(used);
  });
});
