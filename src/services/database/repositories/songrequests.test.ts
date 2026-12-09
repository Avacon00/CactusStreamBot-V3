/**
 * songrequestsRepo: Zustands-Guard, Freigabepuffer, Massenübergang und
 * Dauer-Nachtrag auf SQL-Ebene. Gemockt wird nur die DB-Verbindung — geprüft
 * wird das tatsächliche Statement und seine Bindung, nicht eine Nachbildung.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SongRequest, SongRequestState } from "@cactus/contracts";

const db = vi.hoisted(() => ({ execute: vi.fn(), select: vi.fn() }));
vi.mock("../client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../client")>();
  return { ...actual, getDb: async () => db };
});

import { songrequestsRepo } from "./songrequests";

function row(over: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: "sr-1",
    provider: "youtube",
    video_id: "abc",
    title: "Titel",
    channel_title: "Kanal",
    requested_by: JSON.stringify({ userId: "u", displayName: "Zuschauer" }),
    duration_sec: null,
    state: "queued",
    error_reason: null,
    queued_at_ms: 10,
    ...over,
  };
}

const draft: Omit<SongRequest, "id" | "state" | "queuedAtMs"> = {
  provider: "youtube",
  videoId: "abc",
  title: "Titel",
  channelTitle: "Kanal",
  requestedBy: { userId: "u", displayName: "Zuschauer" },
};

beforeEach(() => {
  db.execute.mockReset();
  db.select.mockReset();
  db.execute.mockResolvedValue({ rowsAffected: 1 });
});

describe("Zustands-Guard (Vertrag §3.5)", () => {
  it.each<SongRequestState>(["queued", "awaiting_approval", "playing", "played", "skipped", "failed", "removed", "rejected"])(
    "akzeptiert %s",
    async (state) => {
      db.select.mockResolvedValueOnce([row({ state })]);
      const updated = await songrequestsRepo.updateState("sr-1", state);
      expect(updated.state).toBe(state);
      expect(db.execute).toHaveBeenCalledWith(expect.stringContaining("SET state = ?"), [state, null, "sr-1"]);
    },
  );

  it("lehnt einen unbekannten Zustand ab, bevor die DB gerufen wird", async () => {
    await expect(songrequestsRepo.updateState("sr-1", "wird-never" as SongRequestState)).rejects.toThrow(
      "unknown song request state",
    );
    expect(db.execute).not.toHaveBeenCalled();
  });

  it("mappt eine unbekannte Zeile nicht schweigend, sondern wirft", async () => {
    db.select.mockResolvedValueOnce([row({ state: "corrupt" })]);
    await expect(songrequestsRepo.updateState("sr-1", "removed")).rejects.toThrow('unknown state "corrupt"');
  });
});

describe("Einstellung in Queue oder Freigabepuffer", () => {
  it("schreibt awaiting_approval, wenn der Store den Puffer wählt", async () => {
    const inserted = await songrequestsRepo.insert(draft, "awaiting_approval");
    expect(inserted.state).toBe("awaiting_approval");
    const [sql, binds] = db.execute.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("INSERT INTO songrequests");
    expect(binds).toContain("awaiting_approval");
  });

  it("neue Wünsche können nicht direkt als gespielt enden", async () => {
    await expect(songrequestsRepo.insert(draft, "playing")).rejects.toThrow("cannot be inserted in state");
    await expect(songrequestsRepo.insert(draft, "rejected")).rejects.toThrow("cannot be inserted in state");
    expect(db.execute).not.toHaveBeenCalled();
  });
});

describe("Lesende Abfragen", () => {
  it("listAwaitingApproval filtert genau den Freigabepuffer", async () => {
    db.select.mockResolvedValueOnce([row({ state: "awaiting_approval" })]);
    const list = await songrequestsRepo.listAwaitingApproval();
    expect(list).toHaveLength(1);
    expect(db.select).toHaveBeenCalledWith(expect.stringContaining("state IN (?)"), ["awaiting_approval"]);
  });

  it("listPending hält queued+playing und stuft stale playing zu queued zurück", async () => {
    db.select.mockResolvedValueOnce([row({ state: "playing" })]);
    const list = await songrequestsRepo.listPending();
    expect(list[0]?.state).toBe("queued");
    expect(db.select.mock.calls[0]?.[0]).toContain("state IN ('queued', 'playing')");
  });

  it("listByState liest die Historie neueste zuerst mit LIMIT", async () => {
    db.select.mockResolvedValueOnce([]);
    await songrequestsRepo.listByState("rejected", 5);
    const [sql, binds] = db.select.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("ORDER BY queued_at_ms DESC LIMIT ?");
    expect(binds).toEqual(["rejected", 5]);
  });
});

describe("Massenübergang (clearQueue) und Dauer", () => {
  it("markStates ist EIN UPDATE mit IN-Liste und zählt nur betroffene Zeilen", async () => {
    db.execute.mockResolvedValueOnce({ rowsAffected: 2 });
    const affected = await songrequestsRepo.markStates(["a", "b"], "removed");
    expect(affected).toBe(2);
    expect(db.execute.mock.calls).toHaveLength(1);
    const [sql, binds] = db.execute.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("WHERE id IN (?, ?)");
    expect(binds).toEqual(["removed", null, "a", "b"]);
  });

  it("markStates ohne ids berührt die Datenbank nicht", async () => {
    expect(await songrequestsRepo.markStates([], "removed")).toBe(0);
    expect(db.execute).not.toHaveBeenCalled();
  });

  it("setDuration rundet und verwirft unbrauchbare Werte", async () => {
    await songrequestsRepo.setDuration("sr-1", 213.6);
    expect(db.execute).toHaveBeenCalledWith("UPDATE songrequests SET duration_sec = ? WHERE id = ?", [214, "sr-1"]);

    db.execute.mockClear();
    await expect(songrequestsRepo.setDuration("sr-1", 0)).rejects.toThrow("invalid duration");
    await expect(songrequestsRepo.setDuration("sr-1", Number.NaN)).rejects.toThrow("invalid duration");
    expect(db.execute).not.toHaveBeenCalled();
  });

  it("setDuration meldet eine fehlende Zeile als Fehler (§06)", async () => {
    db.execute.mockResolvedValueOnce({ rowsAffected: 0 });
    await expect(songrequestsRepo.setDuration("weg", 12)).rejects.toThrow("song request not found");
  });
});
