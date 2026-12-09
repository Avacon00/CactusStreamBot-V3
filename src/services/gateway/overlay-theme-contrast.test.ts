// @vitest-environment jsdom
/**
 * Kontrast der Overlay-Themes (§09, BigPrompt §3.1 Akzeptanz 2).
 *
 * `npm run audit:contrast` prüft src/index.css (App-Tokens in OKLCH). Die
 * Overlay-Themes liegen in einer ANDEREN Datei und in Hex/RGBA — sie würden
 * dort durchfallen, ohne je geprüft worden zu sein. Dieser Test schließt die
 * Lücke am echten Artefakt: er liest shared/cactus-overlay.css, löst die
 * Kaskade je Theme/Saison/Akzent auf und rechnet WCAG-Kontrast.
 *
 * Geprüft wird die TEXT-Rolle gegen die tatsächliche Kartenfläche:
 *
 * - Die drei WAHL-Themes (soft/retro/seasonal) haben eine OPAKE Karte. Sie
 *   müssen ≥ 4.5:1 liefern — unabhängig vom OBS-Bild, also auch über Weiß.
 *   Das ist der Grund für die Opazität: eine transparente Karte mischt helles
 *   Spielgeschehen hinein und unterschreitet jede Zusage (gemessen 1.8:1).
 * - Der DEFAULT (:root und cactus-neon) bleibt halbtransparent bei alpha 0.72,
 *   damit bestehende OBS-Quellen unverändert weiterlaufen. Er wird gegen
 *   SCHWARZ komponiert geprüft und ist NUR für dunklen Untergrund zugesichert.
 *   Diese Grenze steht im CSS-Kommentar und wird unten mitgeprüft, damit sie
 *   nicht heimlich verschwindet.
 *
 * Umgebung: die Vitest-jsdom-Umgebung des Projekts (kein eigener JSDOM-Import,
 * dafür gibt es hier keine Typdeklaration). Das Stylesheet wird EINMAL in den
 * Kopf gehängt; jede Variante setzt ihre Attribute frisch am Wurzelelement und
 * räumt sie danach ab. So rechnet jsdom die echte Kaskade — inklusive :root für
 * den Default — und keine Variante erbt Attribute der vorherigen.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  OVERLAY_ACCENTS,
  OVERLAY_ACCENT_HEX,
  OVERLAY_SEASONS,
  OVERLAY_THEMES,
  resolveAccentHex,
  type OverlayTheme,
} from "@cactus/contracts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const CSS_PATH = path.join(ROOT, "src-tauri/assets/overlays/shared/cactus-overlay.css");
const CSS_SOURCE = readFileSync(CSS_PATH, "utf8");

const THRESHOLD_TEXT = 4.5;
const THRESHOLD_UI = 3.0;

/** Textrollen der Overlays (Klassen .cactus-muted, .cactus-badge-accent, …). */
const TEXT_ROLES = ["--cactus-fg", "--cactus-muted", "--cactus-accent-text", "--cactus-danger"] as const;
const READ_VARS = [...TEXT_ROLES, "--cactus-surface", "--cactus-accent", "--cactus-border"] as const;

interface Rgb { r: number; g: number; b: number; a: number }

function parseColor(value: string): Rgb | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (hex) {
    const body = hex[1] as string;
    const full = body.length === 3 ? body.split("").map((c) => c + c).join("") : body;
    return {
      r: Number.parseInt(full.slice(0, 2), 16),
      g: Number.parseInt(full.slice(2, 4), 16),
      b: Number.parseInt(full.slice(4, 6), 16),
      a: 1,
    };
  }
  const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(value.trim());
  if (rgba) {
    return {
      r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]),
      a: rgba[4] === undefined ? 1 : Number(rgba[4]),
    };
  }
  return null;
}

/** Gamma-kodierter sRGB-Kanal (0…1) → linear. */
const fromGamma = (u: number): number => (u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4);

function luminance(c: Rgb): number {
  return 0.2126 * fromGamma(c.r / 255) + 0.7152 * fromGamma(c.g / 255) + 0.0722 * fromGamma(c.b / 255);
}

/**
 * Compositing im GAMMA-kodierten sRGB — wie der Browser es zeichnet.
 *
 * Die Kanäle liegen hier bereits gamma-kodiert vor (0…255 aus Hex/RGBA) und
 * werden direkt gemischt. Eine zusätzliche Gamma-Konversion wäre falsch und
 * hellte eine opake Karte auf: aus #16141e würde rechnerisch #534F60 und der
 * Kontrast sänke von 10.13 auf 4.39 — ein Messfehler, kein Designfehler.
 * Dekodiert wird erst DANACH, in `luminance`.
 */
function composite(fg: Rgb, bg: Rgb): Rgb {
  const mix = (f: number, b: number): number => f * fg.a + b * (1 - fg.a);
  return { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b), a: 1 };
}

function contrast(fg: Rgb, bg: Rgb): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

const BLACK: Rgb = { r: 0, g: 0, b: 0, a: 1 };
const WHITE: Rgb = { r: 255, g: 255, b: 255, a: 1 };

/** Attribute/Variablen, die eine Variante setzt — vor jeder Messung leeren. */
const THEME_ATTRS = ["data-theme", "data-season", "data-accent"] as const;
const ACCENT_VARS = ["--cactus-accent", "--cactus-accent-text"] as const;

let styleEl: HTMLStyleElement | null = null;

beforeEach(() => {
  if (styleEl === null) {
    styleEl = document.createElement("style");
    styleEl.textContent = CSS_SOURCE;
    document.head.appendChild(styleEl);
  }
});

afterEach(() => {
  const root = document.documentElement;
  for (const name of THEME_ATTRS) root.removeAttribute(name);
  for (const name of ACCENT_VARS) root.style.removeProperty(name);
});

afterAll(() => {
  styleEl?.remove();
  styleEl = null;
});

/**
 * Löst die CSS-Variablen für eine Kombination aus Theme/Saison/Akzent auf.
 * Die Kaskade macht jsdom (echter Selektor-Match), nicht ein nachgebauter
 * Regex — sonst prüft der Test etwas anderes als der Browser zeichnet.
 *
 * Ohne `theme` bleibt das Wurzelelement attributfrei: dann gilt :root, also
 * genau der Zustand einer OBS-URL ohne Parameter.
 */
function resolveVars(theme?: OverlayTheme, season?: string, accent?: string): Record<string, string> {
  const root = document.documentElement;
  for (const name of THEME_ATTRS) root.removeAttribute(name);
  for (const name of ACCENT_VARS) root.style.removeProperty(name);

  if (theme !== undefined) root.setAttribute("data-theme", theme);
  if (season !== undefined) root.setAttribute("data-season", season);
  if (accent !== undefined) {
    if ((OVERLAY_ACCENTS as readonly string[]).includes(accent)) {
      root.setAttribute("data-accent", accent);
    } else {
      const hex = resolveAccentHex(accent);
      if (hex !== null) {
        root.style.setProperty("--cactus-accent", hex);
        root.style.setProperty("--cactus-accent-text", hex);
      }
    }
  }
  const computed = getComputedStyle(root);
  const out: Record<string, string> = {};
  for (const name of READ_VARS) out[name] = computed.getPropertyValue(name).trim();
  return out;
}

interface Variant {
  label: string;
  vars: Record<string, string>;
  /** Opake Karte ⇒ Zusage gilt über JEDEM Untergrund, nicht nur über schwarz. */
  opaque: boolean;
}

const isOpaque = (vars: Record<string, string>): boolean =>
  (parseColor(vars["--cactus-surface"] ?? "")?.a ?? 0) === 1;

/** Alle tatsächlich erreichbaren Theme-Zustände inkl. Default (ohne Attribut). */
function variants(): Variant[] {
  const list: Variant[] = [];
  const bare = resolveVars();
  list.push({ label: ":root (ohne Parameter)", vars: bare, opaque: isOpaque(bare) });

  for (const theme of OVERLAY_THEMES) {
    const base = resolveVars(theme);
    list.push({ label: theme, vars: base, opaque: isOpaque(base) });
    if (theme === "cactus-seasonal") {
      for (const season of OVERLAY_SEASONS) {
        const vars = resolveVars(theme, season);
        list.push({ label: `${theme}/${season}`, vars, opaque: isOpaque(vars) });
      }
    }
    for (const accent of OVERLAY_ACCENTS) {
      const vars = resolveVars(theme, undefined, accent);
      list.push({ label: `${theme}/accent=${accent}`, vars, opaque: isOpaque(vars) });
    }
  }
  return list;
}

describe("Overlay-Themes: Textrollen bleiben lesbar (§09)", () => {
  it("die Prüfliste deckt Default, sieben Themes, vier Saisons und fünf Akzente ab", () => {
    // 1 Default + 7 Themes + 4 Saisons + 7×5 Akzentkombinationen = 47
    expect(variants()).toHaveLength(47);
  });

  it("jede Textrolle erreicht ≥ 4.5:1 — opake Themes zusätzlich über Weiß", () => {
    const failures: string[] = [];
    for (const { label, vars, opaque } of variants()) {
      const surface = parseColor(vars["--cactus-surface"] ?? "");
      expect(surface, `${label}: --cactus-surface nicht auflösbar`).not.toBeNull();
      // Opak ⇒ der Untergrund ist egal, wir prüfen den schlechteren (Weiß).
      // Transparent ⇒ Zusage nur für dunklen Untergrund (dokumentierte Grenze).
      for (const backdrop of opaque ? [BLACK, WHITE] : [BLACK]) {
        const bg = composite(surface as Rgb, backdrop);
        for (const role of TEXT_ROLES) {
          const fg = parseColor(vars[role] ?? "");
          expect(fg, `${label}: ${role} nicht auflösbar`).not.toBeNull();
          const ratio = contrast(fg as Rgb, bg);
          if (ratio < THRESHOLD_TEXT) {
            failures.push(`${label}: ${role} = ${ratio.toFixed(2)}:1 über ${backdrop === BLACK ? "schwarz" : "weiß"}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("Soft, Retro, Broadcast und Seasonal sind opak; Default, Glass und Minimal bleiben durchsichtig", () => {
    const byLabel = new Map(variants().map((v) => [v.label, v]));
    expect(byLabel.get(":root (ohne Parameter)")?.opaque).toBe(false);
    for (const theme of ["cactus-neon", "cactus-glass", "cactus-minimal"]) {
      expect(byLabel.get(theme)?.opaque, theme).toBe(false);
    }
    for (const theme of ["cactus-soft", "cactus-retro", "cactus-broadcast", "cactus-seasonal"]) {
      expect(byLabel.get(theme)?.opaque, theme).toBe(true);
    }
    // Die Grenze muss im Artefakt benannt sein, nicht nur in diesem Test.
    expect(CSS_SOURCE).toContain("nur gegen dunklen Untergrund zugesichert");
  });

  it("die AkzentFLÄCHE (Rahmen/Fortschritt) erreicht ≥ 3.0:1", () => {
    const failures: string[] = [];
    for (const { label, vars } of variants()) {
      const surface = parseColor(vars["--cactus-surface"] ?? "") as Rgb;
      const accent = parseColor(vars["--cactus-accent"] ?? "") as Rgb;
      const ratio = contrast(accent, composite(surface, BLACK));
      if (ratio < THRESHOLD_UI) failures.push(`${label}: --cactus-accent = ${ratio.toFixed(2)}:1`);
    }
    expect(failures).toEqual([]);
  });

  it("der Default ist unverändert zum Stand vor dem Theme-System", () => {
    const bare = resolveVars();
    expect(bare["--cactus-fg"]).toBe("#f2f5f4");
    expect(bare["--cactus-muted"]).toBe("#b7c0bd");
    expect(bare["--cactus-surface"]).toBe("rgba(12, 16, 15, 0.72)");
    expect(bare["--cactus-accent"]).toBe("#5eead4");
    expect(bare["--cactus-danger"]).toBe("#f87171");
    // cactus-neon ist der Default mit Namen — gleiche Werte.
    const neon = resolveVars("cactus-neon");
    for (const role of TEXT_ROLES) expect(neon[role], role).toBe(bare[role]);
    expect(neon["--cactus-surface"]).toBe(bare["--cactus-surface"]);
  });

  it("alle Themes bleiben dunkel (CONVENTIONS §4.8: keine hellen Varianten)", () => {
    for (const { label, vars } of variants()) {
      const surface = parseColor(vars["--cactus-surface"] ?? "") as Rgb;
      expect(luminance(composite(surface, BLACK)), label).toBeLessThan(0.1);
      const fg = parseColor(vars["--cactus-fg"] ?? "") as Rgb;
      expect(luminance(fg), label).toBeGreaterThan(0.7);
    }
  });

  it("Akzent-Presets überschreiben Theme UND Saison", () => {
    for (const accent of OVERLAY_ACCENTS) {
      const hex = OVERLAY_ACCENT_HEX[accent];
      expect(resolveVars("cactus-retro", undefined, accent)["--cactus-accent-text"], accent).toBe(hex);
      expect(resolveVars("cactus-seasonal", "winter", accent)["--cactus-accent-text"], accent).toBe(hex);
    }
  });

  it("eine freie Akzentfarbe knapp über der Grenze bleibt in JEDEM Theme lesbar", () => {
    // Die Grenze in @cactus/contracts muss gegen die HELLESTE Kartenfläche
    // tragen, nicht nur gegen Schwarz. Ein Wert knapp darunter wird abgelehnt,
    // einer knapp darüber muss in jedem Theme ≥ 4.5:1 erreichen.
    const border = "#767676"; // L ≈ 0.1845, unter der Grenze → muss abgelehnt sein
    expect(resolveAccentHex(border)).toBeNull();
    const accepted = "#8a8a8a"; // L ≈ 0.2582, über der Grenze
    expect(resolveAccentHex(accepted)).toBe(accepted);
    for (const theme of OVERLAY_THEMES) {
      const vars = resolveVars(theme, undefined, accepted);
      const surface = parseColor(vars["--cactus-surface"] ?? "") as Rgb;
      const fg = parseColor(vars["--cactus-accent-text"] ?? "") as Rgb;
      const ratio = contrast(fg, composite(surface, BLACK));
      expect(ratio, `${theme} mit freiem Akzent ${accepted}`).toBeGreaterThanOrEqual(THRESHOLD_TEXT);
    }
  });

  it("Saison ändert den Akzent nur im Saison-Theme", () => {
    const winter = resolveVars("cactus-seasonal", "winter");
    const summer = resolveVars("cactus-seasonal", "summer");
    expect(winter["--cactus-accent-text"]).not.toBe(summer["--cactus-accent-text"]);
    // Auf einem anderen Theme darf data-season nichts bewirken.
    expect(resolveVars("cactus-soft", "winter")["--cactus-accent-text"])
      .toBe(resolveVars("cactus-soft")["--cactus-accent-text"]);
  });
});

describe("CSS-Struktur des Theme-Systems", () => {
  it("für jedes Theme existiert ein [data-theme]-Block", () => {
    for (const theme of OVERLAY_THEMES) {
      expect(CSS_SOURCE, theme).toContain(`[data-theme="${theme}"]`);
    }
  });

  it("jedes Theme außer dem Default hat eigene Formregeln (nicht nur Farben)", () => {
    for (const theme of OVERLAY_THEMES) {
      if (theme === "cactus-neon") continue;
      expect(CSS_SOURCE, theme).toMatch(new RegExp(`html\\[data-theme="${theme}"\\][^{]*\\.cactus-(card|title|badge|progress)`));
    }
    // Der Default bekommt bewusst keine Zusatzregeln.
    expect(CSS_SOURCE).not.toMatch(/html\[data-theme="cactus-neon"\]/);
  });

  it("für jede Saison existiert ein Block unter dem Saison-Theme", () => {
    for (const season of OVERLAY_SEASONS) {
      expect(CSS_SOURCE, season).toContain(`[data-theme="cactus-seasonal"][data-season="${season}"]`);
    }
  });

  it("Position und Skalierung sind als Selektoren vorhanden", () => {
    expect(CSS_SOURCE).toContain('html[data-position="bottom-left"]');
    expect(CSS_SOURCE).toContain("html[data-scale] .cactus-card");
    expect(CSS_SOURCE).toContain("calc(16px * var(--cactus-scale))");
  });

  it("die Textrolle des Akzents wird nie durch die Flächenfarbe ersetzt", () => {
    // Wer --cactus-accent direkt als `color:` schreibt, umgeht den Kontrast-
    // nachweis (Flächenfarbe hat nur 3:1 zugesichert). `border-color:` ist
    // erlaubt und wird durch das negative Lookbehind ausgenommen.
    const withoutComments = CSS_SOURCE.replace(/\/\*[\s\S]*?\*\//g, "");
    const colorUses = [...withoutComments.matchAll(/(?<![-\w])color:\s*var\(--cactus-accent\)/g)];
    expect(colorUses).toHaveLength(0);
  });
});