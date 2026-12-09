import { describe, expect, it } from "vitest";
import { shouldCommit, timerCommit, timerDue } from "./timers";
import { fixedRng, makeCommand } from "./test-utils";

const NOW = 1_700_000_000_000;
const MIN = 60_000;

describe("timerDue — Intervalle und Uhrzeitränder (§12)", () => {
  it("ist NICHT fällig exakt 1 ms vor Intervallende", () => {
    const cmd = makeCommand({ timerEnabled: true, timerIntervalMinutes: 5 });
    const r = timerDue(cmd, {
      nowMs: NOW + 5 * MIN - 1,
      lastRunAtMs: NOW,
      chatMessagesSinceLastRun: 0,
      isLive: true,
      rng: fixedRng(),
    });
    expect(r.due).toBe(false);
    expect(r.reason).toBe("interval");
    expect(r.nextEarliestMs).toBe(NOW + 5 * MIN);
  });

  it("IST fällig exakt am Intervallende (Grenzwert)", () => {
    const cmd = makeCommand({ timerEnabled: true, timerIntervalMinutes: 5 });
    const r = timerDue(cmd, {
      nowMs: NOW + 5 * MIN,
      lastRunAtMs: NOW,
      chatMessagesSinceLastRun: 0,
      isLive: true,
      rng: fixedRng(),
    });
    expect(r.due).toBe(true);
  });

  it("Uhrzeitsprung rückwärts (Systemzeit verstellt) → nicht fällig, kein negativer Fire", () => {
    const cmd = makeCommand({ timerEnabled: true, timerIntervalMinutes: 5 });
    const r = timerDue(cmd, {
      nowMs: NOW - 10 * MIN, // Zeit zurückgesprungen
      lastRunAtMs: NOW,
      chatMessagesSinceLastRun: 99,
      isLive: true,
      rng: fixedRng(),
    });
    expect(r.due).toBe(false);
    expect(r.reason).toBe("interval");
  });
});

describe("timerDue — Neustart und Erstanlage", () => {
  it("ohne Initialverzögerung: Neustart (lastRunAt null) ist sofort fällig", () => {
    const cmd = makeCommand({ timerEnabled: true });
    const r = timerDue(cmd, {
      nowMs: NOW,
      lastRunAtMs: null,
      chatMessagesSinceLastRun: 0,
      isLive: true,
      rng: fixedRng(),
    });
    expect(r.due).toBe(true);
  });

  it("erste Ausführung wird an der festen Startfrist fällig", () => {
    const cmd = makeCommand({ timerEnabled: true, timerInitialDelayMinutes: 2 });
    const check = (nowMs: number, firstRunAnchorMs = NOW) =>
      timerDue(cmd, {
        nowMs,
        firstRunAnchorMs,
        lastRunAtMs: null,
        chatMessagesSinceLastRun: 0,
        isLive: true,
        rng: fixedRng(),
      });
    const waiting = { due: false, reason: "initial-delay", nextEarliestMs: NOW + 2 * MIN };
    expect(check(NOW)).toEqual(waiting);
    expect(check(NOW + 2 * MIN - 1)).toEqual(waiting);
    expect(check(NOW + 2 * MIN)).toEqual({ due: true });
    expect(check(NOW + 2 * MIN + 1)).toEqual({ due: true });
    expect(check(NOW + 3 * MIN, NOW + 3 * MIN)).toMatchObject({ due: false, nextEarliestMs: NOW + 5 * MIN });
  });
});

describe("timerDue — deaktivierte Befehle und Modi", () => {
  it("deaktivierter Befehl feuert nie", () => {
    const cmd = makeCommand({ timerEnabled: true, enabled: false });
    const r = timerDue(cmd, { nowMs: NOW + 99 * MIN, lastRunAtMs: NOW, chatMessagesSinceLastRun: 99, isLive: true, rng: fixedRng() });
    expect(r.due).toBe(false);
    expect(r.reason).toBe("command-disabled");
  });

  it("timerEnabled=false → keine Timer-Entscheidung", () => {
    const cmd = makeCommand({ timerEnabled: false });
    const r = timerDue(cmd, { nowMs: NOW, lastRunAtMs: null, chatMessagesSinceLastRun: 0, isLive: true, rng: fixedRng() });
    expect(r.due).toBe(false);
    expect(r.reason).toBe("timer-disabled");
  });

  it("live-only bei offline → nicht fällig", () => {
    const cmd = makeCommand({ timerEnabled: true, timerOnlyWhenLive: true });
    const r = timerDue(cmd, { nowMs: NOW + 99 * MIN, lastRunAtMs: NOW, chatMessagesSinceLastRun: 0, isLive: false, rng: fixedRng() });
    expect(r.due).toBe(false);
    expect(r.reason).toBe("not-live");
  });

  it("Mindestaktivität: zu wenige Chat-Nachrichten blockieren", () => {
    const cmd = makeCommand({ timerEnabled: true, timerMinChatMessages: 10 });
    const r = timerDue(cmd, { nowMs: NOW + 99 * MIN, lastRunAtMs: NOW, chatMessagesSinceLastRun: 9, isLive: true, rng: fixedRng() });
    expect(r.due).toBe(false);
    expect(r.reason).toBe("insufficient-activity");
  });
});

describe("timerDue — Zufallsverzögerung (rng injiziert)", () => {
  it("rng=0.5 verzögert um die halbe Random-Spanne", () => {
    const cmd = makeCommand({ timerEnabled: true, timerIntervalMinutes: 5, timerRandomDelayMinutes: 4 });
    // Intervall erreicht, aber Jitter von 2 Minuten noch nicht:
    const r = timerDue(cmd, {
      nowMs: NOW + 5 * MIN + MIN, // +1 min elapsed über Intervall
      lastRunAtMs: NOW,
      chatMessagesSinceLastRun: 0,
      isLive: true,
      rng: fixedRng(0.5),
    });
    expect(r.due).toBe(false);
    expect(r.reason).toBe("random-delay");
  });

  it("nach Ablauf von Intervall + Jitter wird gefeuert", () => {
    const cmd = makeCommand({ timerEnabled: true, timerIntervalMinutes: 5, timerRandomDelayMinutes: 4 });
    const r = timerDue(cmd, {
      nowMs: NOW + 5 * MIN + 2 * MIN + 1,
      lastRunAtMs: NOW,
      chatMessagesSinceLastRun: 0,
      isLive: true,
      rng: fixedRng(0.5),
    });
    expect(r.due).toBe(true);
  });
});

describe("Commit-Semantik — Retries zählen nicht doppelt (§12)", () => {
  it("timerCommit liefert jetzt-Zeitstempel", () => {
    expect(timerCommit(NOW)).toBe(NOW);
  });

  it("shouldCommit blockiert denselben attemptId (Retry nach Provider-Fehler)", () => {
    const committed = new Set<string>();
    expect(shouldCommit(committed, "attempt-1")).toBe(true);
    committed.add("attempt-1");
    // Retry desselben Versuchs → kein zweiter Commit, Zähler bleibt:
    expect(shouldCommit(committed, "attempt-1")).toBe(false);
    // Neuer, eigener Versuch → ok:
    expect(shouldCommit(committed, "attempt-2")).toBe(true);
  });
});
