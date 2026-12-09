import { describe, expect, it } from "vitest";
import { ACTION_LIMITS, parseAction, parseActionDraft } from "./actions";

const draft = (patch: Record<string, unknown> = {}) => ({
  name: "Bits-Dank",
  enabled: true,
  trigger: { kind: "event", event: "bits", minAmount: 100 },
  conditions: {},
  steps: [{ type: "chat", text: "Danke {user}!" }],
  ...patch,
});

describe("parseActionDraft", () => {
  it("liest eine gültige Aktion und füllt Bedingungen mit Standardwerten", () => {
    const out = parseActionDraft(draft());
    expect(out).toMatchObject({
      name: "Bits-Dank",
      enabled: true,
      trigger: { kind: "event", event: "bits", minAmount: 100 },
      conditions: { userLevel: "everyone", onlyWhenLive: false, chancePercent: 100, cooldownUserSeconds: 0, cooldownGlobalSeconds: 0 },
    });
    expect(out.steps).toEqual([{ type: "chat", text: "Danke {user}!" }]);
  });

  it("klemmt Zahlen auf den erlaubten Bereich", () => {
    const out = parseActionDraft(
      draft({
        trigger: { kind: "timer", everyMinutes: 999_999, minChatMessages: -5, onlyWhenLive: true },
        conditions: { chancePercent: 0, cooldownUserSeconds: 9_999_999, cooldownGlobalSeconds: -1 },
        steps: [{ type: "wait", seconds: 500 }, { type: "counter", name: "TODE", op: "add", value: 9e9 }],
      }),
    );
    expect(out.trigger).toEqual({ kind: "timer", everyMinutes: 1440, minChatMessages: 0, onlyWhenLive: true });
    expect(out.conditions).toMatchObject({ chancePercent: 1, cooldownUserSeconds: 86_400, cooldownGlobalSeconds: 0 });
    expect(out.steps).toEqual([
      { type: "wait", seconds: 30 },
      { type: "counter", name: "tode", op: "add", value: 1_000_000 },
    ]);
  });

  it("normalisiert Befehlsnamen und lehnt ungültige ab", () => {
    expect(parseActionDraft(draft({ trigger: { kind: "command", name: "!Tod" } })).trigger).toEqual({ kind: "command", name: "tod" });
    expect(() => parseActionDraft(draft({ trigger: { kind: "command", name: "mit leer" } }))).toThrow(/command name/);
    expect(() => parseActionDraft(draft({ trigger: { kind: "command", name: "" } }))).toThrow();
  });

  it("verwirft Mindestmengen bei Ereignissen, für die sie nichts bedeuten", () => {
    const out = parseActionDraft(draft({ trigger: { kind: "event", event: "follow", minAmount: 50 } }));
    expect(out.trigger).toEqual({ kind: "event", event: "follow" });
  });

  it("lehnt unbekannte Auslöser, Schritte und Zählernamen ab", () => {
    expect(() => parseActionDraft(draft({ trigger: { kind: "magic" } }))).toThrow(/trigger.kind/);
    expect(() => parseActionDraft(draft({ steps: [{ type: "exec", cmd: "rm -rf /" }] }))).toThrow(/steps\[0\].type/);
    expect(() => parseActionDraft(draft({ steps: [{ type: "counter", name: "Böse Name!", op: "add", value: 1 }] }))).toThrow(/counter name/);
    expect(() => parseActionDraft(draft({ steps: [{ type: "alert", alertKind: "nope", title: "x", message: "" }] }))).toThrow(/alertKind/);
  });

  it("verlangt Namen, mindestens einen Schritt und nicht zu viele", () => {
    expect(() => parseActionDraft(draft({ name: "   " }))).toThrow(/name/);
    expect(() => parseActionDraft(draft({ steps: [] }))).toThrow(/at least one/);
    const many = Array.from({ length: ACTION_LIMITS.maxSteps + 1 }, () => ({ type: "chat", text: "x" }));
    expect(() => parseActionDraft(draft({ steps: many }))).toThrow(/more than/);
  });

  it("begrenzt die gesamte Wartezeit", () => {
    const waits = [{ type: "wait", seconds: 30 }, { type: "wait", seconds: 30 }, { type: "wait", seconds: 30 }];
    expect(() => parseActionDraft(draft({ steps: waits }))).toThrow(/waits longer/);
  });

  it("kürzt überlange Texte statt zu scheitern und setzt bei „reset“ den Wert auf 0", () => {
    const out = parseActionDraft(draft({ steps: [{ type: "chat", text: "a".repeat(5000) }, { type: "counter", name: "x", op: "reset", value: 7 }] }));
    expect((out.steps[0] as { text: string }).text).toHaveLength(ACTION_LIMITS.textLength);
    expect(out.steps[1]).toEqual({ type: "counter", name: "x", op: "reset", value: 0 });
  });
});

describe("parseAction", () => {
  it("verlangt eine ID und übernimmt Laufzeit-Felder", () => {
    expect(() => parseAction(draft())).toThrow(/id/);
    const out = parseAction({ ...draft(), id: "a1", runCount: 4, lastRunAtMs: 99, createdAtMs: 1, updatedAtMs: 2 });
    expect(out).toMatchObject({ id: "a1", runCount: 4, lastRunAtMs: 99, createdAtMs: 1, updatedAtMs: 2 });
  });
});
