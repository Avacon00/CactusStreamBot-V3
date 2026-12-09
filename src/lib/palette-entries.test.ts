import { describe, expect, it } from "vitest";
import { DEFAULT_ACTION_CONDITIONS, type ActionDefinition } from "@cactus/contracts";
import de from "@/languages/de.json";
import { lookupKey, interpolate } from "@/i18n/use-i18n";
import { buildPaletteEntries, filterEntries } from "./palette-entries";

const t = (key: string, vars?: Record<string, string | number>): string => interpolate(lookupKey(de, key) ?? key, vars);

function action(id: string, name: string, enabled: boolean): ActionDefinition {
  return {
    id,
    name,
    enabled,
    trigger: { kind: "manual" },
    conditions: { ...DEFAULT_ACTION_CONDITIONS },
    steps: [{ type: "chat", text: "Hallo" }],
    runCount: 0,
    lastRunAtMs: null,
    createdAtMs: 1,
    updatedAtMs: 1,
  };
}

describe("buildPaletteEntries", () => {
  it("enthält Seiten, Einstellungs-Bereiche, Schalter und Hilfe", () => {
    const entries = buildPaletteEntries(t, []);
    expect(entries.filter((e) => e.kind === "page")).toHaveLength(9);
    expect(entries.filter((e) => e.kind === "settings")).toHaveLength(13);
    expect(entries.some((e) => e.target.type === "toggleTheme")).toBe(true);
    expect(entries.some((e) => e.target.type === "showHelp")).toBe(true);
  });

  it("zeigt nur eingeschaltete Aktionen und nennt den Namen", () => {
    const entries = buildPaletteEntries(t, [action("a", "Hydrate", true), action("b", "Aus", false)]);
    const actions = entries.filter((e) => e.kind === "action");
    expect(actions).toHaveLength(1);
    expect(actions[0]?.label).toBe("Aktion ausführen: Hydrate");
    expect(actions[0]?.target).toEqual({ type: "runAction", actionId: "a", name: "Hydrate" });
  });

  it("hat keine leeren Beschriftungen oder doppelten IDs", () => {
    const entries = buildPaletteEntries(t, [action("a", "Hydrate", true)]);
    expect(entries.every((e) => e.label !== "" && !e.label.startsWith("palette.") && !e.label.startsWith("settings."))).toBe(true);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  });
});

describe("filterEntries", () => {
  const entries = buildPaletteEntries(t, [action("a", "Hydrate", true)]);

  it("leere Eingabe zeigt Seiten, Schalter, Hilfe und Aktionen, aber keine Einstellungs-Bereiche", () => {
    const shown = filterEntries(entries, "  ");
    expect(shown.some((e) => e.kind === "page")).toBe(true);
    expect(shown.some((e) => e.kind === "action")).toBe(true);
    expect(shown.some((e) => e.kind === "settings")).toBe(false);
  });

  it("findet Teilwörter ohne Groß-/Kleinschreibung", () => {
    expect(filterEntries(entries, "MODERA").map((e) => e.id)).toContain("page:/moderation");
  });

  it("findet über Synonyme beider Sprachen", () => {
    expect(filterEntries(entries, "elgato").map((e) => e.id)).toContain("settings:localControl");
    expect(filterEntries(entries, "backup").map((e) => e.id)).toContain("settings:backup");
  });

  it("mehrere Wörter müssen alle passen", () => {
    expect(filterEntries(entries, "aktion hydrate").map((e) => e.id)).toEqual(["action:a"]);
    expect(filterEntries(entries, "aktion zzzz")).toEqual([]);
  });
});
