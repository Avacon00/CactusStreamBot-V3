import { describe, expect, it } from "vitest";
import type { ModRule } from "@cactus/contracts";
import { applyModuleDraft } from "./filter-modules";

const draft = { wordsOn: true, words: "spoiler, Werbelink", linksOn: true, domains: "twitch.tv", capsOn: true, capsPercent: 60 };

describe("applyModuleDraft", () => {
  it("legt fehlende Regeln an (Wort-Filter mit 10-Minuten-Timeout)", () => {
    const next = applyModuleDraft([], draft);
    expect(next.map((r) => r.kind).sort()).toEqual(["blacklist", "caps", "links"]);
    const words = next.find((r) => r.kind === "blacklist")!;
    expect(words.params).toEqual({ terms: ["spoiler", "Werbelink"] });
    expect(words.action).toBe("timeout");
    expect(words.timeoutSeconds).toBe(600);
    expect((next.find((r) => r.kind === "caps")!.params as { maxCapsPercent: number }).maxCapsPercent).toBe(60);
  });

  it("ergänzt bestehende Regeln, behält Id, Aktion und übrige Parameter", () => {
    const rules: ModRule[] = [
      { id: "r1", kind: "caps", enabled: false, action: "ban", params: { maxCapsPercent: 90, maxConsecutiveCaps: 7, minTextLength: 5 } },
    ];
    const next = applyModuleDraft(rules, { ...draft, wordsOn: false, words: "", linksOn: false, domains: "" });
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ id: "r1", enabled: true, action: "ban", params: { maxCapsPercent: 60, maxConsecutiveCaps: 7, minTextLength: 5 } });
  });

  it("legt ausgeschaltete Module ohne Inhalt nicht an", () => {
    const next = applyModuleDraft([], { wordsOn: false, words: "", linksOn: false, domains: "", capsOn: false, capsPercent: 70 });
    expect(next).toEqual([]);
  });
});
