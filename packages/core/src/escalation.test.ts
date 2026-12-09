import { describe, expect, it } from "vitest";
import { DEFAULT_ESCALATION, type EscalationConfig } from "@cactus/contracts";
import { escalate } from "./escalation";

const on: EscalationConfig = { ...DEFAULT_ESCALATION, enabled: true };

describe("escalate", () => {
  it("lässt die Regel-Maßnahme unverändert, solange die Leiter aus ist", () => {
    expect(escalate({ action: "delete" }, 5, DEFAULT_ESCALATION)).toEqual({ action: "delete" });
  });

  it("steigt mit jedem Verstoß die Leiter hoch und bleibt auf der letzten Stufe", () => {
    expect(escalate({ action: "delete" }, 1, on)).toEqual({ action: "delete" });
    expect(escalate({ action: "delete" }, 2, on)).toEqual({ action: "timeout", timeoutSeconds: 60 });
    expect(escalate({ action: "delete" }, 3, on)).toEqual({ action: "timeout", timeoutSeconds: 600 });
    expect(escalate({ action: "delete" }, 4, on)).toEqual({ action: "timeout", timeoutSeconds: 3600 });
    expect(escalate({ action: "delete" }, 99, on)).toEqual({ action: "timeout", timeoutSeconds: 3600 });
  });

  it("schwächt eine schärfere Regel nie ab", () => {
    expect(escalate({ action: "ban" }, 1, on)).toEqual({ action: "ban" });
    expect(escalate({ action: "timeout", timeoutSeconds: 7200 }, 2, on)).toEqual({ action: "timeout", timeoutSeconds: 7200 });
    expect(escalate({ action: "timeout", timeoutSeconds: 30 }, 2, on)).toEqual({ action: "timeout", timeoutSeconds: 60 });
  });

  it("behandelt ungültige Strike-Zahlen wie den ersten Verstoß", () => {
    expect(escalate({ action: "delete" }, 0, on)).toEqual({ action: "delete" });
    expect(escalate({ action: "delete" }, Number.NaN, on)).toEqual({ action: "delete" });
  });

  it("macht ohne Stufen nichts", () => {
    expect(escalate({ action: "delete" }, 3, { ...on, steps: [] })).toEqual({ action: "delete" });
  });
});
