import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionRecapEvent } from "@cactus/contracts";

const db = vi.hoisted(() => ({ execute: vi.fn(), select: vi.fn() }));
vi.mock("../client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../client")>();
  return { ...actual, getDb: async () => db };
});

import { eventsRepo } from "./events";

const event: SessionRecapEvent = { kind: "bits", atMs: 1_700_000_000_123, userId: "u1", displayName: "ChatFan", amount: 200 };

beforeEach(() => {
  db.execute.mockReset();
  db.select.mockReset();
});

describe("eventsRepo Aktivitätsliste", () => {
  it("liest höchstens 20 relevante Einträge und übernimmt gespeicherte Zeitstempel", async () => {
    db.select.mockResolvedValueOnce([{ id: 27, session_id: "closed-session", kind: "bits", at_ms: event.atMs, payload: JSON.stringify(event) }]);
    expect(await eventsRepo.listRecentActivity()).toEqual([{ id: 27, event }]);
    expect(db.select).toHaveBeenCalledWith(
      expect.stringMatching(/WHERE kind IN \(\?, .+\) ORDER BY id DESC LIMIT 20$/),
      expect.arrayContaining(["follow", "sub", "raid", "bits", "reward-redemption"]),
    );
    expect(db.select.mock.calls[0]?.[1]).not.toContain("tts-spoken");
  });

  it("meldet neue Aktivität erst nach einem erfolgreichen Schreibvorgang", async () => {
    const listener = vi.fn();
    const unsubscribe = eventsRepo.subscribeRecentActivity(listener);
    try {
      let commit!: () => void;
      db.execute.mockImplementationOnce(() => new Promise<void>((resolve) => { commit = resolve; }));
      const writing = eventsRepo.append(event, "session");
      await Promise.resolve();
      expect(listener).not.toHaveBeenCalled();
      commit();
      expect(await writing).toBe(true);
      expect(listener).toHaveBeenCalledTimes(1);

      db.execute.mockRejectedValueOnce(new Error("SQL write error"));
      await expect(eventsRepo.append(event, "session")).rejects.toThrow("SQL write error");
      await eventsRepo.append({ kind: "tts-spoken", atMs: 2, textLength: 4, providerId: "test" }, "session");
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it("meldet fehlerhafte gespeicherte Ereignisse als Lesefehler", async () => {
    db.select.mockResolvedValueOnce([{
      id: 8, session_id: null, kind: "bits", at_ms: event.atMs, payload: JSON.stringify({ ...event, amount: null }),
    }]);
    await expect(eventsRepo.listRecentActivity()).rejects.toThrow('field "amount" missing or not number');
  });
});
