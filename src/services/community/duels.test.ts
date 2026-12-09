import { describe, expect, it } from "vitest";
import { createDuelBook, DUEL_LIMITS } from "./duels";

const invite = (challengerId: string, targetId: string, wager = 10) => ({ challengerId, challengerName: `C${challengerId}`, targetId, targetName: `T${targetId}`, wager });

function book() {
  let now = 1_000;
  return { duels: createDuelBook(() => now), later: (ms: number) => (now += ms) };
}

describe("offene Duell-Einladungen (Audit M4)", () => {
  it("bindet Einsatz, beide Twitch-IDs und eine eigene Kennung fest an die Einladung", () => {
    const { duels } = book();
    const source = invite("a", "t", 30);
    const first = duels.open(source);
    expect(first).toMatchObject({ ok: true, invite: { challengerId: "a", targetId: "t", wager: 30 } });
    // Spätere Änderungen an der Eingabe wirken nicht mehr.
    source.wager = 999;
    const taken = duels.take("t");
    expect(taken).toMatchObject({ wager: 30, expiresAtMs: 1_000 + DUEL_LIMITS.ttlMs });
    expect(taken?.id).toEqual(expect.any(String));
    expect(duels.take("t")).toBeNull();
  });

  it("lässt eine offene Einladung stehen, wenn eine zweite dazukommt", () => {
    const { duels } = book();
    duels.open(invite("a", "t", 30));
    expect(duels.open(invite("b", "t", 500))).toEqual({ ok: false, reason: "target-busy" });
    expect(duels.open(invite("a", "t", 500))).toEqual({ ok: false, reason: "challenger-busy" });
    expect(duels.take("t")).toMatchObject({ challengerId: "a", wager: 30 });
  });

  it("erlaubt je Herausforderer nur eine offene Einladung", () => {
    const { duels } = book();
    duels.open(invite("a", "t1"));
    expect(duels.open(invite("a", "t2"))).toEqual({ ok: false, reason: "challenger-busy" });
    expect(duels.hasChallenger("a")).toBe(true);
    // Wer selbst herausgefordert ist, darf trotzdem jemanden herausfordern.
    expect(duels.open(invite("t1", "t3")).ok).toBe(true);
    duels.take("t1");
    expect(duels.hasChallenger("a")).toBe(false);
    expect(duels.open(invite("a", "t2")).ok).toBe(true);
  });

  it("räumt abgelaufene Einladungen ab und gibt die Plätze frei", () => {
    const { duels, later } = book();
    duels.open(invite("a", "t"));
    later(DUEL_LIMITS.ttlMs + 1);
    expect(duels.hasChallenger("a")).toBe(false);
    expect(duels.take("t")).toBeNull();
    expect(duels.open(invite("b", "t")).ok).toBe(true);
    expect(duels.size()).toBe(1);
  });

  it("begrenzt die Zahl offener Einladungen", () => {
    const { duels, later } = book();
    for (let i = 0; i < DUEL_LIMITS.maxOpen; i += 1) expect(duels.open(invite(`c${i}`, `t${i}`)).ok).toBe(true);
    expect(duels.open(invite("x", "y"))).toEqual({ ok: false, reason: "full" });
    expect(duels.size()).toBe(DUEL_LIMITS.maxOpen);
    later(DUEL_LIMITS.ttlMs + 1);
    expect(duels.open(invite("x", "y")).ok).toBe(true);
    expect(duels.size()).toBe(1);
  });
});
