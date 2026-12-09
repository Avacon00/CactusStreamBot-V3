import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/test/sqlite-db";

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../client")>();
  return { ...actual, getDb: async () => holder.db };
});

import { countersRepo } from "./counters";

beforeEach(() => {
  holder.db = createTestDb();
});

describe("countersRepo (echtes SQL)", () => {
  it("zählt hoch und runter, ab 0 beginnend", async () => {
    expect(await countersRepo.apply("tode", "add", 1)).toBe(1);
    expect(await countersRepo.apply("tode", "add", 2)).toBe(3);
    expect(await countersRepo.apply("tode", "subtract", 5)).toBe(-2);
  });

  it("setzt und setzt zurück", async () => {
    expect(await countersRepo.apply("runde", "set", 42)).toBe(42);
    expect(await countersRepo.apply("runde", "reset", 99)).toBe(0);
    expect(await countersRepo.getMany(["runde"])).toEqual({ runde: 0 });
  });

  it("verliert bei gleichzeitigen Änderungen nichts", async () => {
    await Promise.all(Array.from({ length: 25 }, () => countersRepo.apply("flut", "add", 1)));
    expect(await countersRepo.getMany(["flut"])).toEqual({ flut: 25 });
  });

  it("liefert nur vorhandene Zähler, sortiert die Liste und löscht", async () => {
    await countersRepo.apply("b", "add", 2);
    await countersRepo.apply("a", "add", 1);
    expect(await countersRepo.getMany(["a", "nie", "b"])).toEqual({ a: 1, b: 2 });
    expect(await countersRepo.getMany([])).toEqual({});
    expect((await countersRepo.list()).map((c) => c.name)).toEqual(["a", "b"]);
    expect(await countersRepo.remove("a")).toBe(true);
    expect(await countersRepo.remove("a")).toBe(false);
  });

  it("lehnt ungültige Namen und Werte ab", async () => {
    await expect(countersRepo.apply("Böse Name", "add", 1)).rejects.toThrow(/invalid counter name/);
    await expect(countersRepo.apply("ok", "add", 1.5)).rejects.toThrow(/whole number/);
    await expect(countersRepo.apply("ok", "set", Number.NaN)).rejects.toThrow();
    await expect(countersRepo.getMany(["../x"])).rejects.toThrow();
  });

  it("normalisiert Groß-/Kleinschreibung", async () => {
    await countersRepo.apply("TODE", "add", 1);
    expect(await countersRepo.getMany(["Tode"])).toEqual({ tode: 1 });
  });
});
