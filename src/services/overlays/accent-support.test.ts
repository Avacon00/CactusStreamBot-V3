import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OVERLAY_ROUTES, OVERLAY_ROUTE_PARAMS, OVERLAY_THEMES, type OverlayRoute } from "@cactus/contracts";
import { ACCENT_ROUTES, SEASON_ACCENT_HEX, THEME_ACCENT_HEX, accentSupport } from "./accent-support";

const assets = new URL("../../../src-tauri/assets/overlays/", import.meta.url);

/** Elemente/Variablen der Overlay-Seiten, die den Akzent tatsächlich zeichnen. */
const ACCENT_CONSUMERS = /cactus-alert|cactus-progress|cactus-badge-accent|cactus-stat-value|--cactus-accent/;

describe("Akzentfarbe: wo sie wirkt", () => {
  it("die Liste der Overlays entspricht den Overlay-Seiten, die den Akzent nutzen", () => {
    const using = OVERLAY_ROUTES.filter((route) => {
      if (!OVERLAY_ROUTE_PARAMS[route]?.accent) return false;
      return ACCENT_CONSUMERS.test(readFileSync(new URL(`${route}.html`, assets), "utf8"));
    }).sort();
    expect([...ACCENT_ROUTES].sort()).toEqual(using);
  });

  it("alle 7 Cactus-Studio-Themes unterstützen die Akzentfarbe", () => {
    expect(accentSupport("alerts", undefined)).toBe("applies");
    for (const theme of OVERLAY_THEMES) {
      expect(accentSupport("alerts", theme), theme).toBe("applies");
    }
    expect(accentSupport("alerts", "legacy-fixed")).toBe("own-palette");
  });

  it("Overlays ohne Akzent-Element bieten die Auswahl nicht an", () => {
    for (const route of ["shoutout", "stream-info", "raid-outgoing", "clip-replay", "channel-points"] as OverlayRoute[]) {
      expect(accentSupport(route, "cactus-neon"), route).toBe("unused");
    }
  });
});

describe("Eigenfarbe der Themes", () => {
  const css = readFileSync(new URL("shared/cactus-overlay.css", assets), "utf8");

  /** Wert von --cactus-accent im ersten Block mit genau diesem Selektor. */
  function accentOf(selector: string): string | null {
    const block = css.indexOf(`${selector} {`);
    if (block < 0) return null;
    const end = css.indexOf("}", block);
    return /--cactus-accent:\s*(#[0-9a-f]{6})/i.exec(css.slice(block, end))?.[1]?.toLowerCase() ?? null;
  }

  it("stimmt mit den Themes im CSS überein", () => {
    for (const [theme, hex] of Object.entries(THEME_ACCENT_HEX)) {
      expect(accentOf(`[data-theme="${theme}"]`), theme).toBe(hex);
    }
    for (const [season, hex] of Object.entries(SEASON_ACCENT_HEX)) {
      expect(accentOf(`[data-theme="cactus-seasonal"][data-season="${season}"]`), season).toBe(hex);
    }
  });
});
