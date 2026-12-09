import { describe, expect, it } from "vitest";
import { createKeyedLock, isTwitchLogin, neutralizeCommandPrefix } from "./outgoing";

describe("neutralizeCommandPrefix", () => {
  it("entfernt führende Twitch-Befehlszeichen", () => {
    expect(neutralizeCommandPrefix("/ban jemand")).toBe("ban jemand");
    expect(neutralizeCommandPrefix(".timeout jemand 600")).toBe("timeout jemand 600");
    expect(neutralizeCommandPrefix("  //clear")).toBe("clear");
    expect(neutralizeCommandPrefix("\\ban x")).toBe("ban x");
  });

  it("lässt normalen Text und /me unverändert", () => {
    expect(neutralizeCommandPrefix("Hallo /welt")).toBe("Hallo /welt");
    expect(neutralizeCommandPrefix("/me winkt")).toBe("/me winkt");
    expect(neutralizeCommandPrefix("!so jemand")).toBe("!so jemand");
  });
});

describe("isTwitchLogin", () => {
  it("akzeptiert nur Anmeldenamen", () => {
    expect(isTwitchLogin("cactus_fan1")).toBe(true);
    expect(isTwitchLogin("a b")).toBe(false);
    expect(isTwitchLogin("/ban")).toBe(false);
    expect(isTwitchLogin("")).toBe(false);
    expect(isTwitchLogin("x".repeat(26))).toBe(false);
  });
});

describe("createKeyedLock", () => {
  it("führt Aufgaben desselben Schlüssels nacheinander aus", async () => {
    const run = createKeyedLock();
    const order: string[] = [];
    const slow = run("u1", async () => {
      order.push("a-start");
      await new Promise((r) => setTimeout(r, 20));
      order.push("a-end");
    });
    const fast = run("u1", async () => {
      order.push("b");
    });
    await Promise.all([slow, fast]);
    expect(order).toEqual(["a-start", "a-end", "b"]);
  });

  it("blockiert andere Schlüssel nicht und überlebt Fehler", async () => {
    const run = createKeyedLock();
    await expect(run("u1", async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    await expect(run("u1", async () => 5)).resolves.toBe(5);
    const order: string[] = [];
    await Promise.all([
      run("a", async () => {
        await new Promise((r) => setTimeout(r, 15));
        order.push("a");
      }),
      run("b", async () => {
        order.push("b");
      }),
    ]);
    expect(order).toEqual(["b", "a"]);
  });
});
