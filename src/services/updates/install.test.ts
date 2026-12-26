import { beforeEach, expect, it, vi } from "vitest";
import { updatesService } from "./index";

const mocks = vi.hoisted(() => ({ ipc: vi.fn(), request: vi.fn(), dirty: false, live: false }));
vi.mock("@/services/ipc", () => ({ ipc: mocks.ipc }));
vi.mock("@/services/obs/client", () => ({ obsClient: { isConnected: () => true, request: mocks.request } }));
vi.mock("@/stores/useUnsavedStore", () => ({ isAnyUnsavedDirty: () => mocks.dirty }));
vi.mock("@/stores/useLiveStreamStore", () => ({ useLiveStreamStore: { getState: () => ({ live: mocks.live }) } }));
beforeEach(() => {
  mocks.ipc.mockReset();
  mocks.request.mockReset().mockResolvedValue({ outputActive: false });
  mocks.live = mocks.dirty = false;
});
it("prüft OBS vor Download und Installation und verwirft bei Streamstart", async () => {
  mocks.request.mockResolvedValueOnce({ outputActive: false }).mockResolvedValueOnce({ outputActive: true });
  await expect(updatesService.install("v")).rejects.toThrow("update-busy");
  expect(mocks.ipc.mock.calls).toEqual([
    ["update_install", { version: "v", apply: false }],
    ["update_install", { version: "v", apply: true, discard: true }],
  ]);
});
it.each(["live", "dirty"] as const)("sperrt bei %s", async (flag) => {
  mocks[flag] = true;
  await expect(updatesService.install("v")).rejects.toThrow("update-busy");
  expect(mocks.ipc).not.toHaveBeenCalled();
});
it("installiert nur die bestätigte Version", async () => {
  await updatesService.install("v");
  expect(mocks.ipc).toHaveBeenLastCalledWith("update_install", { version: "v", apply: true });
});
