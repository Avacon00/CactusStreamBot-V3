import { describe, expect, it } from "vitest";
import { splitFollowDuration } from "./followage";

const at = (iso: string): number => Date.parse(iso);

describe("splitFollowDuration", () => {
  it("rechnet in volle Jahre, Monate und Tage", () => {
    expect(splitFollowDuration(at("2024-01-15T10:00:00Z"), at("2026-04-20T12:00:00Z"))).toEqual({
      years: 2,
      months: 3,
      days: 5,
    });
  });

  it("zählt den angefangenen Monat nicht mit", () => {
    expect(splitFollowDuration(at("2026-01-31T10:00:00Z"), at("2026-02-28T09:00:00Z"))).toEqual({
      years: 0,
      months: 0,
      days: 27,
    });
  });

  it("liefert 0 Tage am selben Tag und null bei Zukunft oder ungültigen Werten", () => {
    expect(splitFollowDuration(at("2026-05-01T00:00:00Z"), at("2026-05-01T05:00:00Z"))).toEqual({
      years: 0,
      months: 0,
      days: 0,
    });
    expect(splitFollowDuration(at("2026-05-02T00:00:00Z"), at("2026-05-01T00:00:00Z"))).toBeNull();
    expect(splitFollowDuration(Number.NaN, 1)).toBeNull();
  });
});
