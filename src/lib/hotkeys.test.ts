// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { HOTKEYS, isTypingTarget, matchHotkey, pageIndexOf } from "./hotkeys";

const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe("matchHotkey", () => {
  it("Strg und Cmd gelten gleich", () => {
    expect(matchHotkey(key("k", { ctrlKey: true }), false)?.id).toBe("palette");
    expect(matchHotkey(key("k", { metaKey: true }), false)?.id).toBe("palette");
    expect(matchHotkey(key("K", { ctrlKey: true }), false)?.id).toBe("palette");
  });

  it("Umschalt muss genau stimmen", () => {
    expect(matchHotkey(key("t", { ctrlKey: true }), false)).toBeNull();
    expect(matchHotkey(key("T", { ctrlKey: true, shiftKey: true }), false)?.id).toBe("theme");
    expect(matchHotkey(key("l", { ctrlKey: true, shiftKey: true }), false)?.id).toBe("streamerMode");
    expect(matchHotkey(key("k", { ctrlKey: true, shiftKey: true }), false)).toBeNull();
  });

  it("Alt-Kombinationen und unbekannte Tasten ergeben nichts", () => {
    expect(matchHotkey(key("k", { ctrlKey: true, altKey: true }), false)).toBeNull();
    expect(matchHotkey(key("x", { ctrlKey: true }), false)).toBeNull();
    expect(matchHotkey(key("k"), false)).toBeNull();
  });

  it("Einzel-Taste ? gilt nicht in Eingabefeldern, Strg+K schon", () => {
    expect(matchHotkey(key("?", { shiftKey: true }), false)?.id).toBe("help");
    expect(matchHotkey(key("?"), false)?.id).toBe("help");
    expect(matchHotkey(key("?", { shiftKey: true }), true)).toBeNull();
    expect(matchHotkey(key("k", { ctrlKey: true }), true)?.id).toBe("palette");
  });

  it("Strg+1 bis 9 öffnen die Seiten, 0 nicht", () => {
    expect(matchHotkey(key("1", { ctrlKey: true }), false)?.id).toBe("page1");
    expect(matchHotkey(key("9", { ctrlKey: true }), false)?.id).toBe("page9");
    expect(matchHotkey(key("0", { ctrlKey: true }), false)).toBeNull();
    expect(pageIndexOf("page3")).toBe(2);
    expect(pageIndexOf("palette")).toBeNull();
  });

  it("jedes Kürzel kommt nur einmal vor", () => {
    const seen = HOTKEYS.map((h) => `${h.mod}|${h.shift}|${h.key}`);
    expect(new Set(seen).size).toBe(seen.length);
  });
});

describe("isTypingTarget", () => {
  it("erkennt Eingabefelder, aber nicht Knöpfe und Kästchen", () => {
    const input = document.createElement("input");
    input.type = "text";
    const box = document.createElement("input");
    box.type = "checkbox";
    expect(isTypingTarget(input)).toBe(true);
    expect(isTypingTarget(document.createElement("textarea"))).toBe(true);
    expect(isTypingTarget(box)).toBe(false);
    expect(isTypingTarget(document.createElement("button"))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});
