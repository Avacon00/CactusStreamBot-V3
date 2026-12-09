/**
 * backupService-DTO-Validierung (Befund 13.11.): der Herkunftsstatus muss
 * strikt geprüft werden — ein unbekannter Wert ist ein Fehler, kein stiller
 * Default. Die drei Listen des RestoreReport bleiben unverändert ehrlich.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

const { ipcMock } = vi.hoisted(() => ({ ipcMock: vi.fn() }));
vi.mock("@/services/ipc", () => ({ ipc: ipcMock }));
vi.mock("@/services/app", () => ({ appService: { openPath: vi.fn() } }));
vi.mock("@/services/database", () => ({
  settingsRepo: { getAll: async () => ({}), set: vi.fn(), setMany: vi.fn() },
}));
vi.mock("@/services/database/storage-health", () => ({ reportStorageFailure: vi.fn() }));

import { backupService } from "./index";

beforeEach(() => {
  ipcMock.mockReset();
});

describe("backupService.verify — Herkunftsstatus", () => {
  it("übernimmt einen gültigen Herkunftsstatus", async () => {
    ipcMock.mockResolvedValue({ ok: true, sha256: "abc", errors: [], origin: "verified" });
    const result = await backupService.verify("/backup/x.json");
    expect(result.origin).toBe("verified");
    expect(result.ok).toBe(true);
  });

  it("wirft bei unbekanntem Herkunftsstatus (kein stiller Default)", async () => {
    ipcMock.mockResolvedValue({ ok: true, sha256: "abc", errors: [], origin: "maybe" });
    await expect(backupService.verify("/backup/x.json")).rejects.toThrow(/origin/);
  });

  it("wirft, wenn das Herkunftsfeld fehlt", async () => {
    ipcMock.mockResolvedValue({ ok: true, sha256: "abc", errors: [] });
    await expect(backupService.verify("/backup/x.json")).rejects.toThrow(/origin/);
  });
});

describe("backupService.restore — Herkunftsstatus", () => {
  it("übernimmt 'absent' für Altbackups ehrlich", async () => {
    ipcMock.mockResolvedValue({ restored: [], skipped: [], failed: [], origin: "absent" });
    const report = await backupService.restore("/backup/x.json", { policy: "preserve" });
    expect(report.origin).toBe("absent");
  });

  it("übernimmt 'legacy' für Sicherungen mit abgelöstem Herkunftsschlüssel", async () => {
    ipcMock.mockResolvedValue({ restored: [], skipped: [], failed: [], origin: "legacy" });
    const report = await backupService.restore("/backup/x.json", { policy: "replace" });
    expect(report.origin).toBe("legacy");
  });

  it("wirft bei unbekanntem Herkunftsstatus im Report", async () => {
    ipcMock.mockResolvedValue({ restored: [], skipped: [], failed: [], origin: "trusted" });
    await expect(
      backupService.restore("/backup/x.json", { policy: "preserve" }),
    ).rejects.toThrow(/origin/);
  });
});