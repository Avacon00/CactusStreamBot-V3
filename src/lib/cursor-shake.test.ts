import { describe, expect, it } from "vitest";
import { CursorShake } from "./cursor-shake";

describe("CursorShake", () => {
  it("erkennt schnelle Richtungswechsel und zählt fortgesetztes Schütteln weiter", () => {
    const detector = new CursorShake();
    const turns = [100, 160, 100, 160, 100, 160, 100].map((x, index) =>
      detector.move(x, index * 53),
    );
    expect(turns).toEqual([0, 0, 1, 2, 3, 4, 5]);
  });

  it("erkennt weder normales Zeigen noch kleine oder langsame Pendelbewegungen", () => {
    const detector = new CursorShake();
    expect([40, 80, 120, 160, 200, 240].map((x, index) => detector.move(x, index * 24))).toEqual([0, 0, 0, 0, 0, 0]);
    detector.reset();
    expect([40, 50, 40, 50, 40, 50].map((x, index) => detector.move(x, index * 22))).toEqual([0, 0, 0, 0, 0, 0]);
    detector.reset();
    expect([40, 70, 40, 70, 40, 70].map((x, index) => detector.move(x, index * 100))).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("verwirft eine angebrochene Serie nach einer Pause", () => {
    const detector = new CursorShake();
    [100, 160, 100, 160, 100].forEach((x, index) => detector.move(x, index * 55));
    expect(detector.move(160, 700)).toBe(0);
    expect(detector.move(100, 730)).toBe(0);
    expect(detector.move(160, 760)).toBe(1);
  });
});
