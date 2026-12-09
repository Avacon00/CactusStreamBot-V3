import { describe, expect, it } from "vitest";
import { obsLoadLevel } from "./obs-load";

describe("obsLoadLevel", () => {
  it("ohne gelieferte Anteile keine Ampel", () => {
    expect(obsLoadLevel([])).toBeNull();
    expect(obsLoadLevel([null, null])).toBeNull();
    expect(obsLoadLevel([Number.NaN])).toBeNull();
  });

  it("grün unter 1 %, gelb ab 1 %, rot ab 5 %", () => {
    expect(obsLoadLevel([0])).toBe("ok");
    expect(obsLoadLevel([0.0099])).toBe("ok");
    expect(obsLoadLevel([0.01])).toBe("high");
    expect(obsLoadLevel([0.0499])).toBe("high");
    expect(obsLoadLevel([0.05])).toBe("critical");
  });

  it("der schlechteste Anteil entscheidet; ein fehlender zählt nicht als grün", () => {
    expect(obsLoadLevel([0, 0.06])).toBe("critical");
    expect(obsLoadLevel([null, 0.02])).toBe("high");
    expect(obsLoadLevel([null, 0])).toBe("ok");
  });
});
