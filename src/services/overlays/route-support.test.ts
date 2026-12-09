import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OVERLAY_ROUTES, OVERLAY_ROUTE_PARAMS } from "@cactus/contracts";
import { DESIGN_PREVIEW_ROUTES, DURATION_ROUTES } from "./route-support";

const assets = new URL("../../../src-tauri/assets/overlays/", import.meta.url);
const runtime = readFileSync(new URL("shared/cactus-overlay.js", assets), "utf8");

/** Schlüssel des `designSamples`-Objekts im Laufzeit-Skript. */
function sampleRoutes(): string[] {
  const start = runtime.indexOf("var designSamples = {");
  const end = runtime.indexOf("var designPreview =", start);
  const block = runtime.slice(start, end);
  return [...block.matchAll(/^ {4}"([a-z-]+)": /gm)].map((m) => m[1]!).sort();
}

describe("Design-Vorschau", () => {
  it("die Liste der App entspricht den Beispieldaten der Overlays", () => {
    expect([...DESIGN_PREVIEW_ROUTES].sort()).toEqual(sampleRoutes());
  });
});

describe("Anzeigedauer", () => {
  it("die Liste entspricht den Seiten, die ?duration auswerten", () => {
    const using = OVERLAY_ROUTES.filter((route) => {
      if (!OVERLAY_ROUTE_PARAMS[route]?.duration) return false;
      return readFileSync(new URL(`${route}.html`, assets), "utf8").includes("params.duration");
    }).sort();
    expect([...DURATION_ROUTES].sort()).toEqual(using);
  });
});
