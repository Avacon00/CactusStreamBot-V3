// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";
import { viewerHistoryRepo } from "./viewer-history";

const now = 1_700_000_000_000;

beforeEach(() => localStorage.clear());

describe("viewerHistoryRepo", () => {
  it("keeps only chronological, in-window samples for the requested Twitch stream", () => {
    viewerHistoryRepo.record({ streamId: "a", observedAtMs: now - 3_600_001, viewerCount: 30 });
    viewerHistoryRepo.record({ streamId: "a", observedAtMs: now - 15_000, viewerCount: 0 });
    viewerHistoryRepo.record({ streamId: "b", observedAtMs: now - 10_000, viewerCount: 99 });
    viewerHistoryRepo.record({ streamId: "a", observedAtMs: now, viewerCount: 30 });

    expect(viewerHistoryRepo.list("a", now)).toEqual([
      { streamId: "a", observedAtMs: now - 15_000, viewerCount: 0 },
      { streamId: "a", observedAtMs: now, viewerCount: 30 },
    ]);
    expect(viewerHistoryRepo.list("a", now - 1).map((sample) => sample.viewerCount)).toEqual([0]);
    expect(viewerHistoryRepo.list("a", now + 3_600_001)).toEqual([]);
  });

  it("bounds the total stored samples even across many changes of stream", () => {
    for (let i = 0; i <= 480; i += 1) {
      viewerHistoryRepo.record({ streamId: String(i), observedAtMs: now + i, viewerCount: i });
    }

    expect(viewerHistoryRepo.list("0", now + 480)).toEqual([]);
    expect(viewerHistoryRepo.list("1", now + 480).map((sample) => sample.viewerCount)).toEqual([1]);
    expect(viewerHistoryRepo.list("480", now + 480).map((sample) => sample.viewerCount)).toEqual([480]);
  });

  it("reports invalid persisted history and replaces it with the next real sample", () => {
    const sample = { streamId: "a", observedAtMs: now, viewerCount: 13 };
    viewerHistoryRepo.record(sample);
    localStorage.setItem(localStorage.key(0)!, "{truncated");
    expect(() => viewerHistoryRepo.list("a", now)).toThrow();

    const fresh = { ...sample, observedAtMs: now + 15_000, viewerCount: 16 };
    expect(viewerHistoryRepo.record(fresh)).toEqual([fresh]);
    expect(viewerHistoryRepo.list("a", now + 15_000)).toEqual([fresh]);
  });
});
