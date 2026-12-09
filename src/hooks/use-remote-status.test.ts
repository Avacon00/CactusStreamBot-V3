// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

const { status } = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock("@/services/devices/remote", () => ({ remoteService: { status } }));

import { useRemoteStatus } from "./use-remote-status";

beforeEach(() => {
  vi.useFakeTimers();
  status.mockReset();
});
afterEach(() => vi.useRealTimers());

it("fragt beim Einhängen ab und danach alle 3 Sekunden, mit genau einem Poller für alle Nutzer", async () => {
  status.mockResolvedValue({ running: true, sessions: 1 });
  const a = renderHook(() => useRemoteStatus());
  const b = renderHook(() => useRemoteStatus());
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(status).toHaveBeenCalledTimes(1);
  expect(a.result.current.status).toEqual({ running: true, sessions: 1 });
  expect(b.result.current.status).toEqual({ running: true, sessions: 1 });
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(status).toHaveBeenCalledTimes(2);
  a.unmount();
  b.unmount();
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(status).toHaveBeenCalledTimes(2);
});

it("ein Fehler heißt unbekannt, nie ein erfundenes „läuft“", async () => {
  status.mockRejectedValue(new Error("kein Tauri"));
  const view = renderHook(() => useRemoteStatus());
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(view.result.current).toEqual({ status: null, error: "kein Tauri" });
  view.unmount();
});
