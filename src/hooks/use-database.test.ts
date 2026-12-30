// @vitest-environment jsdom
import { StrictMode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useDatabaseBootstrap } from "./use-database";

const listeners = new Set<() => void>();
const create = vi.fn(async () => ({ path: "/weekly", createdAt: new Date().toISOString() }));
const report = vi.fn();
const verify = vi.fn(async () => ({ ok: true }));
vi.mock("@/services/database", () => ({
  getDb: async () => ({ select: async () => [{ name: "settings" }] }),
  readHistoryRetentionDays: async () => 30,
  pruneExpiredDatabaseRows: async () => {},
}));
vi.mock("@/services/database/storage-health", () => ({ reportStorageFailure: (...args: unknown[]) => report(...args) }));
vi.mock("@/services/security", () => ({ securityService: {
  status: async () => ({ enabled: true, locked: true }),
  onAvailable: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
} }));
vi.mock("@/services/database/repositories/settings", () => ({
  settingsRepo: { getAll: async () => ({ "backup.autoWeekly": true }), set: async () => {} },
}));
vi.mock("@/services/backup", () => ({ backupService: {
  list: async () => Promise.all(create.mock.results.map((r) => r.value)),
  verify: () => verify(),
  create: () => create(),
} }));

it("boots while locked, catches up once on unlock and recognizes the backup after restart", async () => {
  for (const restart of [false, true]) {
    const boot = restart ? await asyncBoot() : useDatabaseBootstrap;
    const { result, unmount } = renderHook(boot, { wrapper: StrictMode });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(listeners.size).toBe(1);
    expect(create).toHaveBeenCalledTimes(restart ? 1 : 0);
    const [unlock] = listeners;
    unlock!();
    unlock!();
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    if (restart) await waitFor(() => expect(verify).toHaveBeenCalledOnce());
    expect(listeners.size).toBe(0);
    expect(report).not.toHaveBeenCalled();
    unmount();
  }
});

async function asyncBoot() {
  vi.resetModules();
  return (await import("./use-database")).useDatabaseBootstrap;
}
