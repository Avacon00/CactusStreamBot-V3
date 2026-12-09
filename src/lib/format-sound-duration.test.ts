import { describe, expect, it } from "vitest";
import de from "@/languages/de.json";
import { formatSoundDuration } from "./format-sound-duration";

function t(key: string, params: Record<string, string | number> = {}): string {
  const value = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], de);
  if (typeof value !== "string") throw new Error(`missing i18n key ${key}`);
  return value.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name] ?? `{${name}}`));
}

describe("formatSoundDuration", () => {
  it("zeigt Sekunden unter einer Minute", () => {
    expect(formatSoundDuration(4_200, t)).toBe("4 Sek.");
    expect(formatSoundDuration(59_400, t)).toBe("59 Sek.");
  });
  it("zeigt Minuten ab 60 Sekunden mit zweistelligen Sekunden", () => {
    expect(formatSoundDuration(72_000, t)).toBe("1:12 Min.");
    expect(formatSoundDuration(125_000, t)).toBe("2:05 Min.");
  });
  it("kennt Töne unter einer Sekunde", () => {
    expect(formatSoundDuration(300, t)).toBe("< 1 Sek.");
  });
});
