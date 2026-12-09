import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preloadPages } from "./preload-pages";

describe("preloadPages", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("waits for the start delay, then loads one page after the other", async () => {
    const order: string[] = [];
    const loaders = ["a", "b", "c"].map((name) => vi.fn(async () => { order.push(name); }));
    preloadPages(loaders, 1000);
    await vi.advanceTimersByTimeAsync(999);
    expect(order).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(60);
    expect(order).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(500);
    expect(order).toEqual(["a", "b", "c"]);
  });

  it("keeps going after a failed load and can be cancelled", async () => {
    const ok = vi.fn(async () => undefined);
    const stop = preloadPages([async () => { throw new Error("chunk missing"); }, ok, ok], 10);
    await vi.advanceTimersByTimeAsync(200);
    expect(ok).toHaveBeenCalledTimes(2);
    const later = vi.fn(async () => undefined);
    const cancel = preloadPages([later], 100);
    cancel();
    stop();
    await vi.advanceTimersByTimeAsync(500);
    expect(later).not.toHaveBeenCalled();
  });
});
