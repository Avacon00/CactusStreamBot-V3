import { beforeEach, describe, expect, it, vi } from "vitest";

const { importCommands, getAll, fetcher } = vi.hoisted(() => ({
  importCommands: vi.fn(), getAll: vi.fn(), fetcher: vi.fn<typeof fetch>(),
}));
vi.mock("@/services/database", () => ({ settingsRepo: { getAll }, commandsRepo: { importCommands } }));
vi.mock("@/services/security", () => ({ securityService: { decryptSecret: async () => "test-token" } }));

import { cloudSyncService } from "./sync";

const OK = { version: 1, tenantId: "studio", pulledAt: "2026-12-07T10:00:00Z" };
const answer = (body: unknown) => fetcher.mockResolvedValue(Response.json(body));

beforeEach(() => {
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockReset();
  importCommands.mockReset().mockResolvedValue({ imported: 0, skipped: 0 });
  getAll.mockResolvedValue({
    "cloud.baseUrl": "http://127.0.0.1:9700", "cloud.allowInsecureLoopback": true,
    "cloud.tenantId": "studio", "cloud.scopes": ["sync:read", "relay:read"],
  });
});

describe("cloudSyncService.pull", () => {
  it.each([
    ["JSON null", null],
    ["a list instead of an object", []],
    ["commands that are not a list", { ...OK, commands: "invalid" }],
    ["a command entry that is not an object", { ...OK, commands: ["!hallo"] }],
    ["another tenant", { ...OK, tenantId: "other" }],
    ["no timestamp", { version: 1, tenantId: "studio" }],
    ["an unknown version", { ...OK, version: 2 }],
  ])("reports %s as an error and imports nothing", async (_label, body) => {
    answer(body);
    await expect(cloudSyncService.pull()).resolves.toMatchObject({ kind: "error", retryable: false });
    expect(importCommands).not.toHaveBeenCalled();
    expect(cloudSyncService.getLastSyncMs()).toBeNull();
  });

  it("accepts an answer without lists as empty, and one with commands as ok", async () => {
    answer(OK);
    await expect(cloudSyncService.pull()).resolves.toMatchObject({ kind: "empty" });
    importCommands.mockResolvedValue({ imported: 1, skipped: 0 });
    answer({ ...OK, commands: [{ name: "!hallo" }] });
    await expect(cloudSyncService.pull()).resolves.toMatchObject({ kind: "ok" });
    expect(importCommands).toHaveBeenLastCalledWith(expect.objectContaining({ commands: [{ name: "!hallo" }], aliases: [] }));
  });
});

describe("cloudSyncService.pollRelay", () => {
  it("tells an answer without an action list apart from an empty one", async () => {
    answer(null);
    await expect(cloudSyncService.pollRelay()).resolves.toMatchObject({ kind: "network-error" });
    answer({ actions: [] });
    await expect(cloudSyncService.pollRelay()).resolves.toMatchObject({ kind: "empty" });
  });
});
