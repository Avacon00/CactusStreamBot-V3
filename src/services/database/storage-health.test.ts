/**
 * storage-health (§06): Sekundär-Schreibverluste dürfen nicht unsichtbar sein.
 * Vorher endeten sie als vereinzeltes console.warn — wiederholter Datenverlust
 * (volle Platte, gelockte DB) fiel niemandem auf.
 */

import { describe, expect, it, vi } from "vitest";
import {
  getStorageHealth,
  reportStorageFailure,
  subscribeStorageHealth,
} from "@/services/database/storage-health";

describe("storage-health", () => {
  it("zählt Verluste und hält Scope + Ursache fest", () => {
    const before = getStorageHealth().total;
    reportStorageFailure("tts_history.insert", new Error("database is locked"));
    const after = getStorageHealth();

    expect(after.total).toBe(before + 1);
    const last = after.recent[after.recent.length - 1];
    expect(last?.scope).toBe("tts_history.insert");
    expect(last?.message).toBe("database is locked");
    expect(typeof last?.atMs).toBe("number");
  });

  it("nimmt auch Nicht-Error-Werte an, ohne zu werfen", () => {
    const before = getStorageHealth().total;
    expect(() => reportStorageFailure("test.scope", "plain string")).not.toThrow();
    expect(getStorageHealth().total).toBe(before + 1);
    expect(getStorageHealth().recent.at(-1)?.message).toBe("plain string");
  });

  it("Ringpuffer ist gedeckelt, der Gesamtzähler läuft weiter", () => {
    for (let i = 0; i < 120; i += 1) reportStorageFailure("test.flood", i);
    const snap = getStorageHealth();
    expect(snap.recent.length).toBeLessThanOrEqual(50);
    expect(snap.total).toBeGreaterThanOrEqual(120);
  });

  it("Abo liefert sofort einen Snapshot, dann jede Änderung — und lässt sich lösen", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeStorageHealth(listener);
    expect(listener).toHaveBeenCalledTimes(1); // sofortiger Snapshot

    reportStorageFailure("test.subscribe", new Error("x"));
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener.mock.calls.at(-1)?.[0]?.total).toBe(getStorageHealth().total);

    unsubscribe();
    reportStorageFailure("test.after-unsubscribe", new Error("y"));
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("ein werfender Listener bricht die Benachrichtigung nicht ab", () => {
    const bad = subscribeStorageHealth(() => {
      throw new Error("listener kaputt");
    });
    const good = vi.fn();
    const off = subscribeStorageHealth(good);
    expect(() => reportStorageFailure("test.listener", new Error("z"))).not.toThrow();
    expect(good).toHaveBeenCalled();
    bad();
    off();
  });
});
