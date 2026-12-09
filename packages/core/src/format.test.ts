import { describe, expect, it } from "vitest";
import { formatDuration, formatNumber, truncateText } from "./format";

describe("formatDuration", () => {
  it("Sekundenbereich", () => {
    expect(formatDuration(45_000, "de")).toBe("45s");
  });
  it("Minutenbereich mit gepaddeten Sekunden", () => {
    expect(formatDuration(184_000, "de")).toBe("3m 04s");
  });
  it("Stundenbereich", () => {
    expect(formatDuration(3_720_000, "en")).toBe("1h 02m");
  });
  it("negative/ungültige Werte → Platzhalter, kein Crash", () => {
    expect(formatDuration(-5, "de")).toBe("–");
    expect(formatDuration(Number.NaN, "de")).toBe("–");
  });
});

describe("formatNumber — Locale-Gruppierung", () => {
  it("de mit Punkt, en mit Komma", () => {
    expect(formatNumber(1234, "de")).toContain(".");
    expect(formatNumber(1234, "en")).toContain(",");
  });
});

describe("truncateText — Layout-Schutz für lange IDs/URLs (§08)", () => {
  it("kurzer Text bleibt unverändert", () => {
    expect(truncateText("abc", 10)).toBe("abc");
  });
  it("langer Text wird mit Suffix abgeschnitten und hält das Limit", () => {
    const out = truncateText("abcdefghijklmnopqrstuvwxyz", 10);
    expect(out.length).toBe(10);
    expect(out.endsWith("…")).toBe(true);
  });
});
