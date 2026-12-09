import { describe, expect, it } from "vitest";
import de from "@/languages/de.json";

// Die Paritätsprüfung vergleicht nur die Sprachen, die Knip-Prüfung nur ungenutzte Schlüssel. Ein am falschen
// Ort angelegter Text fiele sonst erst in der Oberfläche auf: als roher Schlüsselname.
const sources = import.meta.glob(["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const exists = (key: string): boolean =>
  typeof key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], de) === "string";

describe("feste Textschlüssel", () => {
  it("gibt es alle in den Sprachdateien", () => {
    const missing = Object.entries(sources).flatMap(([file, text]) =>
      [...text.matchAll(/(?<![\w.])t\(\s*"([a-zA-Z][\w-]*(?:\.[\w-]+)+)"/g)]
        .map((match) => match[1] ?? "")
        .filter((key) => !exists(key))
        .map((key) => `${file}: ${key}`),
    );
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(missing).toEqual([]);
  });
});
