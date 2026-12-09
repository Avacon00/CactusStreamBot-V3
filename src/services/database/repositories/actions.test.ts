import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_LIMITS } from "@cactus/contracts";
import { createTestDb } from "@/test/sqlite-db";

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../client")>();
  return { ...actual, getDb: async () => holder.db };
});

import { actionsRepo } from "./actions";

const draft = (patch: Record<string, unknown> = {}) => ({
  name: "Tod-Zähler",
  enabled: true,
  trigger: { kind: "command", name: "tod" },
  conditions: { cooldownGlobalSeconds: 5 },
  steps: [
    { type: "counter", name: "tode", op: "add", value: 1 },
    { type: "chat", text: "Tode: {counter:tode}" },
  ],
  ...patch,
});

beforeEach(() => {
  holder.db = createTestDb();
});

describe("actionsRepo (echtes SQL)", () => {
  it("legt eine Aktion an und liest sie unverändert zurück", async () => {
    const created = await actionsRepo.create(draft(), 1000);
    expect(created).toMatchObject({ name: "Tod-Zähler", runCount: 0, lastRunAtMs: null, createdAtMs: 1000 });
    const list = await actionsRepo.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual(created);
    expect(list[0]?.conditions.cooldownGlobalSeconds).toBe(5);
    expect(list[0]?.steps).toHaveLength(2);
  });

  it("prüft vor dem Schreiben: Unbrauchbares wird nicht gespeichert", async () => {
    await expect(actionsRepo.create(draft({ steps: [] }))).rejects.toThrow(/at least one/);
    await expect(actionsRepo.create(draft({ trigger: { kind: "x" } }))).rejects.toThrow(/trigger.kind/);
    expect(await actionsRepo.list()).toHaveLength(0);
  });

  it("ändert eine Aktion, ohne die Lauf-Zähler zu berühren", async () => {
    const created = await actionsRepo.create(draft(), 1000);
    await actionsRepo.recordRun(created.id, 5000);
    await actionsRepo.recordRun(created.id, 6000);
    const updated = await actionsRepo.update(created.id, draft({ name: "Neu" }), 7000);
    expect(updated).toMatchObject({ name: "Neu", runCount: 2, lastRunAtMs: 6000, createdAtMs: 1000, updatedAtMs: 7000 });
  });

  it("meldet ehrlich, wenn die Aktion nicht existiert", async () => {
    await expect(actionsRepo.update("gibt-es-nicht", draft())).rejects.toThrow(/does not exist/);
    await expect(actionsRepo.setEnabled("gibt-es-nicht", false)).rejects.toThrow(/does not exist/);
    expect(await actionsRepo.remove("gibt-es-nicht")).toBe(false);
    expect(await actionsRepo.get("gibt-es-nicht")).toBeNull();
  });

  it("schaltet an/aus und löscht", async () => {
    const created = await actionsRepo.create(draft());
    await actionsRepo.setEnabled(created.id, false);
    expect((await actionsRepo.get(created.id))?.enabled).toBe(false);
    expect(await actionsRepo.remove(created.id)).toBe(true);
    expect(await actionsRepo.list()).toHaveLength(0);
  });

  it("begrenzt die Zahl der Aktionen", async () => {
    for (let i = 0; i < ACTION_LIMITS.maxActions; i += 1) await actionsRepo.create(draft({ name: `A${i}` }));
    await expect(actionsRepo.create(draft({ name: "zu viel" }))).rejects.toThrow(/limit reached/);
  });

  it("wirft beim Lesen eines defekten Eintrags statt ihn als leer zu behandeln", async () => {
    const db = holder.db as { execute: (sql: string, binds?: unknown[]) => Promise<unknown> };
    await db.execute(
      "INSERT INTO actions (id, name, enabled, trigger_json, conditions_json, steps_json, created_at_ms, updated_at_ms) VALUES ('x','kaputt',1,'{','{}','[]',1,1)",
    );
    await expect(actionsRepo.list()).rejects.toThrow(/invalid JSON/);
  });
});
