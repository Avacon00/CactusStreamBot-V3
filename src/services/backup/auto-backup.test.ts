import { beforeEach, describe, expect, it, vi } from "vitest";

const { list, create, del, verify, getAll, set, report } = vi.hoisted(() => ({
  list: vi.fn(), create: vi.fn(), del: vi.fn(), verify: vi.fn(), getAll: vi.fn(), set: vi.fn(), report: vi.fn(),
}));
vi.mock("./index", () => ({ backupService: { list, create, delete: del, verify } }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll, set } }));
vi.mock("@/services/database/storage-health", () => ({ reportStorageFailure: report }));

import { AUTO_BACKUP_INTERVAL_MS, AUTO_BACKUP_KEEP, runAutoBackupIfDue } from "./auto-backup";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-11-19T12:00:00Z");
const info = (name: string, daysAgo: number) => ({
  path: `/b/${name}`, createdAt: new Date(NOW - daysAgo * DAY).toISOString(), sha256: "x", sizeBytes: 1, version: "3", includeSecrets: false,
});

describe("runAutoBackupIfDue", () => {
  beforeEach(() => {
    list.mockReset().mockResolvedValue([]);
    create.mockReset().mockResolvedValue(info("new.json", 0));
    del.mockReset().mockResolvedValue(undefined);
    verify.mockReset().mockResolvedValue({ ok: true });
    getAll.mockReset().mockResolvedValue({ "backup.autoWeekly": true });
    set.mockReset().mockResolvedValue(undefined);
    report.mockReset();
  });

  it("does nothing while the switch is off", async () => {
    getAll.mockResolvedValue({});
    expect(await runAutoBackupIfDue(NOW)).toBe("off");
    expect(list).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("skips when the newest backup, automatic or manual, is younger than a week", async () => {
    list.mockResolvedValue([info("manual.json", 3)]);
    expect(await runAutoBackupIfDue(NOW)).toBe("not-due");
    expect(create).not.toHaveBeenCalled();
  });

  it("does not count a damaged backup, and keeps it", async () => {
    list.mockResolvedValue([info("damaged.json", 1), info("good-but-old.json", 8)]);
    verify.mockResolvedValue({ ok: false });
    expect(await runAutoBackupIfDue(NOW)).toBe("created");
    expect(verify).toHaveBeenCalledExactlyOnceWith("/b/damaged.json");
    expect(del).not.toHaveBeenCalled();
  });

  it("is satisfied by an older intact backup of this week behind a damaged one", async () => {
    list.mockResolvedValue([info("damaged.json", 1), info("good.json", 4)]);
    verify.mockImplementation(async (path: string) => ({ ok: path.endsWith("good.json") }));
    expect(await runAutoBackupIfDue(NOW)).toBe("not-due");
    expect(create).not.toHaveBeenCalled();
  });

  it("ignores a backup dated in the future, so a wrong clock cannot block the weekly backup", async () => {
    list.mockResolvedValue([info("future.json", -30), info("old.json", 10)]);
    expect(await runAutoBackupIfDue(NOW)).toBe("created");
    list.mockResolvedValue([info("future.json", -30), info("recent.json", 2)]);
    create.mockClear();
    expect(await runAutoBackupIfDue(NOW)).toBe("not-due");
    expect(create).not.toHaveBeenCalled();
  });

  it("creates a backup without secrets when none exists or the newest is a week old", async () => {
    expect(await runAutoBackupIfDue(NOW)).toBe("created");
    expect(create).toHaveBeenCalledExactlyOnceWith({ includeSecrets: false });
    list.mockResolvedValue([info("old.json", AUTO_BACKUP_INTERVAL_MS / DAY)]);
    create.mockClear();
    expect(await runAutoBackupIfDue(NOW)).toBe("created");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("keeps the five newest automatic backups and deletes only older automatic ones, never manual ones", async () => {
    const autos = Array.from({ length: 6 }, (_, i) => info(`auto-${i}.json`, 8 + i * 7));
    const manual = info("manual-oldest.json", 200);
    list.mockResolvedValue([...autos, manual]);
    getAll.mockResolvedValue({ "backup.autoWeekly": true, "backup.autoPaths": autos.map((a) => a.path) });
    await runAutoBackupIfDue(NOW);
    // 6 alte automatische + 1 neue = 7, davon bleiben fünf: die beiden ältesten gehen.
    expect(del.mock.calls.map((call) => call[0]).sort()).toEqual(["/b/auto-4.json", "/b/auto-5.json"]);
    expect(del).not.toHaveBeenCalledWith("/b/manual-oldest.json");
    const saved = set.mock.calls.at(-1)!;
    expect(saved[0]).toBe("backup.autoPaths");
    expect(saved[1]).toHaveLength(AUTO_BACKUP_KEEP);
    expect(saved[1]).toContain("/b/new.json");
  });

  it("forgets recorded paths whose files are gone and does not try to delete them", async () => {
    getAll.mockResolvedValue({ "backup.autoWeekly": true, "backup.autoPaths": ["/b/vanished.json"] });
    await runAutoBackupIfDue(NOW);
    expect(del).not.toHaveBeenCalled();
    expect(set).toHaveBeenLastCalledWith("backup.autoPaths", ["/b/new.json"]);
  });

  it("keeps the fresh backup, reports the failure and still records it when a deletion fails", async () => {
    const autos = Array.from({ length: 6 }, (_, i) => info(`auto-${i}.json`, 8 + i * 7));
    list.mockResolvedValue(autos);
    getAll.mockResolvedValue({ "backup.autoWeekly": true, "backup.autoPaths": autos.map((a) => a.path) });
    del.mockRejectedValue(new Error("permission denied"));
    expect(await runAutoBackupIfDue(NOW)).toBe("created");
    expect(report).toHaveBeenCalledWith("backup.autoRotation", expect.any(Error));
    expect(set.mock.calls.at(-1)![1]).toContain("/b/new.json");
  });

  it("zählt beschädigte Dateien nicht zu den fünf gültigen Sicherungen", async () => {
    const files = [info("damaged", 1), info("a", 8), info("b", 15), info("c", 22), info("d", 29)];
    getAll.mockResolvedValue({ "backup.autoWeekly": true, "backup.autoPaths": files.map(f => f.path) });
    list.mockResolvedValue(files);
    verify.mockImplementation(async (path: string) => ({ ok: path !== "/b/damaged" }));
    await runAutoBackupIfDue(NOW);
    expect(del).not.toHaveBeenCalled();
    expect(set).toHaveBeenCalledWith("backup.autoPaths", ["/b/new.json", ...files.map(f => f.path)]);
    files.push(info("old", 36));
    getAll.mockResolvedValue({ "backup.autoWeekly": true, "backup.autoPaths": files.map(f => f.path) });
    await runAutoBackupIfDue(NOW);
    expect(del).toHaveBeenCalledExactlyOnceWith("/b/old");
  });

  it("behält die neue Sicherung auch hinter einem ungültigen Datum", async () => {
    const files = Array.from({ length: 5 }, (_, i) => info(String(i), 8 + i));
    files.push({ ...info("unknown", 40), createdAt: "invalid" });
    getAll.mockResolvedValue({ "backup.autoWeekly": true, "backup.autoPaths": files.map(f => f.path) });
    list.mockResolvedValue(files);
    await runAutoBackupIfDue(NOW);
    expect(del).toHaveBeenCalledExactlyOnceWith("/b/4");
    expect(set.mock.calls.at(-1)![1]).toContain("/b/unknown");
  });

  it.each(["new-invalid", "read-error"])("löscht nichts bei unklarer Prüfung (%s)", async mode => {
    const files = Array.from({ length: 7 }, (_, i) => info(String(i), 8 + i));
    getAll.mockResolvedValue({ "backup.autoWeekly": true, "backup.autoPaths": files.map(f => f.path) });
    list.mockResolvedValue(files);
    verify.mockImplementation(async (path: string) => {
      if (mode === "read-error" && path === "/b/6") throw new Error("read error");
      return { ok: mode !== "new-invalid" || path !== "/b/new.json" };
    });
    await runAutoBackupIfDue(NOW);
    expect(del).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith("backup.autoRotation", expect.any(Error));
  });

  it("passes a failing backup through to the caller", async () => {
    create.mockRejectedValue(new Error("disk full"));
    await expect(runAutoBackupIfDue(NOW)).rejects.toThrow("disk full");
    expect(set).not.toHaveBeenCalled();
  });
});
