/**
 * commandsRepo: Cooldown-Klammerung (0..MAX_COMMAND_COOLDOWN_SECONDS),
 * Built-in-Seeding-Idempotenz und Kollisionsschutz.
 */

import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_COMMAND_COOLDOWN_SECONDS, type CommandWithTimer } from "@cactus/contracts";

const { db, runTransaction } = vi.hoisted(() => ({
  db: { execute: vi.fn(), select: vi.fn() },
  runTransaction: vi.fn(),
}));

vi.mock("../client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../client")>();
  return { ...actual, getDb: async () => db, runTransaction };
});

import { clampCooldown, commandsRepo } from "./commands";

function makeDraft(cooldownSeconds?: number): Omit<CommandWithTimer, "id" | "count"> {
  return {
    name: "hello",
    response: "hi",
    enabled: true,
    userLevel: "everyone",
    cooldownSeconds,
    origin: "custom",
    timerEnabled: false,
    timerIntervalMinutes: 30,
    timerInitialDelayMinutes: 0,
    timerMinChatMessages: 0,
    timerOnlyWhenLive: false,
    timerRandomDelayMinutes: 0,
    timerLastRunAt: null,
  };
}

beforeEach(() => {
  db.execute.mockReset();
  db.select.mockReset();
  runTransaction.mockReset();
  db.execute.mockResolvedValue({ rowsAffected: 1 });
  runTransaction.mockResolvedValue([]);
});

it("Timer und Chat erhöhen denselben SQLite-Zähler ohne andere Felder anzutasten", async () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    sqlite.exec(readFileSync(new URL("../../../../src-tauri/migrations/001_initial.sql", import.meta.url), "utf8"));
    db.execute.mockImplementation(async (sql: string, values: SQLInputValue[]) =>
      ({ rowsAffected: sqlite.prepare(sql).run(...values).changes }));
    const draft = await commandsRepo.create(makeDraft());
    sqlite.prepare("UPDATE commands SET count = 41 WHERE id = ?").run(draft.id);
    await Promise.all([commandsRepo.commitTimer(draft.id, 123), commandsRepo.incrementCount(draft.id)]);
    await commandsRepo.update({ ...draft, response: "edited" });
    expect(sqlite.prepare("SELECT * FROM commands").get()).toMatchObject({
      count: 43, timer_last_run_at: 123, response: "edited",
    });
    await expect(commandsRepo.commitTimer("missing", 456)).rejects.toThrow("not found");
  } finally {
    sqlite.close();
  }
});

describe("clampCooldown (0..3600s)", () => {
  it("klemmt Werte unter 0 auf 0, über 3600 auf MAX und lässt undefined unangetastet", () => {
    expect(clampCooldown(undefined)).toBeUndefined();
    expect(clampCooldown(-50)).toBe(0);
    expect(clampCooldown(0)).toBe(0);
    expect(clampCooldown(42.9)).toBe(42);
    expect(clampCooldown(3600)).toBe(3600);
    expect(clampCooldown(99_999)).toBe(MAX_COMMAND_COOLDOWN_SECONDS);
    expect(clampCooldown(Number.NaN)).toBe(0);
    expect(clampCooldown(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("klemmt cooldownSeconds beim Erstellen, Aktualisieren und Importieren", async () => {
    const created = await commandsRepo.create(makeDraft(7200));
    expect(created.cooldownSeconds).toBe(MAX_COMMAND_COOLDOWN_SECONDS);
    expect(db.execute).toHaveBeenLastCalledWith(
      expect.stringContaining("INSERT INTO commands"),
      expect.arrayContaining([MAX_COMMAND_COOLDOWN_SECONDS]),
    );

    const updated = await commandsRepo.update({ ...created, cooldownSeconds: -12 });
    expect(updated.cooldownSeconds).toBe(0);

    db.select
      .mockResolvedValueOnce([]) // commands
      .mockResolvedValueOnce([]); // command_aliases
    await commandsRepo.importCommands({
      version: 1,
      exportedAt: "2026-11-14T00:00:00Z",
      commands: [{ ...created, id: "old-id", name: "imp", cooldownSeconds: 86_400 }],
      aliases: [],
    });
    const stmts = runTransaction.mock.calls[0]?.[0] as Array<{ binds: unknown[] }>;
    expect(stmts).toHaveLength(1);
    expect(stmts[0]?.binds).toContain(MAX_COMMAND_COOLDOWN_SECONDS);
  });
});

describe("commandsRepo.seedBuiltinsIfNeeded", () => {
  it("beendet sofort ohne DB-Schreibvorgänge, wenn die aktuelle Seed-Version schon erreicht ist", async () => {
    db.select.mockResolvedValueOnce([
      { key: "commands.builtinsSeedVersion", value: "2" },
    ]);

    const count = await commandsRepo.seedBuiltinsIfNeeded("de");

    expect(count).toBe(0);
    expect(runTransaction).not.toHaveBeenCalled();
    expect(db.execute).not.toHaveBeenCalled();
  });

  it("legt auf einer Installation mit Charge 1 nur uptime/followage/lurk nach", async () => {
    db.select
      .mockResolvedValueOnce([{ key: "commands.builtinsSeeded", value: "true" }]) // alter Stand ohne Versionsnummer
      .mockResolvedValueOnce([]) // SELECT name FROM commands
      .mockResolvedValueOnce([]); // SELECT alias FROM command_aliases

    const count = await commandsRepo.seedBuiltinsIfNeeded("de");

    expect(count).toBe(3);
    const statements = runTransaction.mock.calls[0]?.[0] as Array<{ sql: string; binds: unknown[] }>;
    expect(statements.filter((s) => s.sql.startsWith("INSERT INTO commands")).map((s) => s.binds[1])).toEqual([
      "uptime",
      "followage",
      "lurk",
    ]);
  });

  it("seeded points/top/game/coinflip samt Aliasen idempotent auf frischer Datenbank", async () => {
    db.select
      .mockResolvedValueOnce([]) // settingsRepo.getAll()
      .mockResolvedValueOnce([]) // SELECT name FROM commands
      .mockResolvedValueOnce([]); // SELECT alias FROM command_aliases

    const count = await commandsRepo.seedBuiltinsIfNeeded("de");

    expect(count).toBe(7);
    expect(runTransaction).toHaveBeenCalledTimes(1);
    const statements = runTransaction.mock.calls[0]?.[0] as Array<{
      sql: string;
      binds: unknown[];
    }>;
    // 7 commands + 4 aliases (punkte, spiel, cf, followzeit)
    expect(statements).toHaveLength(11);
    const cmdNames = statements
      .filter((s) => s.sql.startsWith("INSERT INTO commands"))
      .map((s) => s.binds[1]);
    const aliasNames = statements
      .filter((s) => s.sql.startsWith("INSERT INTO command_aliases"))
      .map((s) => s.binds[1]);
    expect(cmdNames).toEqual(["points", "top", "game", "coinflip", "uptime", "followage", "lurk"]);
    expect(aliasNames).toEqual(["punkte", "spiel", "cf", "followzeit"]);

    expect(db.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO settings"),
      expect.arrayContaining(["commands.builtinsSeedVersion", "2"]),
    );
  });

  it("überspringt existierende Namen und Aliase ohne sie zu überschreiben", async () => {
    db.select
      .mockResolvedValueOnce([]) // settingsRepo.getAll()
      .mockResolvedValueOnce([{ name: "Points" }, { name: "cf" }]) // existing commands
      .mockResolvedValueOnce([{ alias: "spiel" }]); // existing alias

    const count = await commandsRepo.seedBuiltinsIfNeeded("en");

    expect(count).toBe(6); // points übersprungen, alle übrigen geseedet
    const statements = runTransaction.mock.calls[0]?.[0] as Array<{
      sql: string;
      binds: unknown[];
    }>;
    const cmdNames = statements
      .filter((s) => s.sql.startsWith("INSERT INTO commands"))
      .map((s) => s.binds[1]);
    const aliasNames = statements
      .filter((s) => s.sql.startsWith("INSERT INTO command_aliases"))
      .map((s) => s.binds[1]);
    expect(cmdNames).toEqual(["top", "game", "coinflip", "uptime", "followage", "lurk"]);
    expect(aliasNames).toEqual(["followzeit"]); // spiel war als Alias belegt, cf war als Befehl belegt
  });
});
