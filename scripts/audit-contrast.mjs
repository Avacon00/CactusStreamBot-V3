#!/usr/bin/env node
/**
 * Kontrastaudit (§09/§20): bewertet Token-Paare aus src/index.css.
 *
 * - Parst #rrggbb und oklch(L C H [/ alpha]) Deklarationen je Selektor-Block.
 * - Konvertiert OKLCH → lineares sRGB → relative Luminanz → WCAG-Kontrast.
 * - Prüft Textpaare je Theme (light/dark), inkl. primary/primary-foreground.
 * - Dokumentierte Hairline-/Chart-Ausnahmen sind konfigurierbar — sie sind KEINE
 *   allgemeine WCAG-Zertifizierung (§09).
 *
 * Drei geprüfte Klassen:
 *  1. TEXT_PAIRS   — klassische Vordergrund-/Hintergrund-Tokenpaare (4.5:1).
 *  2. UI_PAIRS     — Buttons/Badges mit eigener Foreground (4.5:1 Text, 3.0:1 UI).
 *  3. TEXT_ROLE_PAIRS (Befund 11.11.) — Akzent-Token, die ALS SCHRIFTFARBE auf
 *     neutralen Flächen UND auf ihrer eigenen Tint-Fläche (bg-warning/10 …)
 *     verwendet werden. Diese Klasse fehlte vorher vollständig: --warning lag
 *     als 12px-Text auf bg-warning/10 bei 2.96:1, --chart-4 als Badge-Text bei
 *     3.69:1 — beides unter 4.5:1, aber von keinem Paar erfasst, weil die
 *     Flächen-Token nur gegen ihre *-foreground geprüft wurden.
 *     Dazu scannt scanTextUsage() den Quelltext: wer ein Basis-Akzent-Token
 *     erneut als Textklasse schreibt, bekommt einen harten Fehler.
 *
 * Exit-Code 1 bei Verletzungen unterhalb der Schwellwerte.
 *
 * Historie: Erstlauf am 10.11.2026 deckte zwei Bugs auf (Gamma-Encoding statt
 * linearer Luminanz; CSS-Kommentare im Selektor-Schlüssel) — beide behoben.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const CSS_PATH = resolve(ROOT, "src", "index.css");
const SRC_DIR = resolve(ROOT, "src");

/** Schwellwerte: normaler Text 4.5, große Texte/UI-Komponenten 3.0. */
const THRESHOLD_TEXT = 4.5;
const THRESHOLD_UI = 3.0;

/**
 * Dokumentierte Ausnahmen (§09): Hairlines/Glass/Chart sind keine Textpaare.
 * Einträge hier werden mit Hinweis geloggt, nicht als Fehler gewertet.
 * (Befund 11.11.: unverändert übernommen — chart-* bleiben als CHART-FLÄCHEN
 * ausgenommen; für chart-4 als Schriftfarbe existiert jetzt --chart-4-text.)
 */
const EXCEPTIONS = new Set(["glass", "glass-border", "chart-1", "chart-2", "chart-3", "chart-4", "chart-5"]);

/** Textpaare je Theme (foreground auf background-Farbe). */
const TEXT_PAIRS = [
  ["foreground", "background"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["muted-foreground", "card"],
  ["muted-foreground", "background"],
  ["secondary-foreground", "secondary"],
  ["sidebar-foreground", "sidebar"],
];

/** UI-Paare (Schwellwert 3.0): Buttons/Badges mit eigener Foreground. */
const UI_PAIRS = [
  ["primary-foreground", "primary"],
  ["destructive-foreground", "destructive"],
  ["success-foreground", "success"],
  ["warning-foreground", "warning"],
];

/**
 * Flächen, auf denen Akzent-Texte real vorkommen (Befund 11.11.).
 * `field`/`popover`/`sidebar-accent` sind heller bzw. dunkler als `card` —
 * mitgeprüft, damit ein Token-Wechsel nicht nur auf card auffällt.
 */
const TEXT_SURFACES = ["background", "card", "popover", "field", "muted", "secondary", "sidebar", "sidebar-accent"];

/**
 * Klasse 3: Token, die ALS TEXTFARBE verwendet werden.
 * `tints` nennt die typische eigene Fläche aus dem Quelltext — Tailwinds
 * `/10`- bzw. `/15`-Modifier erzeugen eine lasierte Fläche ÜBER der Card,
 * der Hintergrund des Textes ist also dunkler/heller als --card allein.
 */
const TEXT_ROLE_PAIRS = [
  { fg: "warning-text", tints: [{ tint: "warning", alpha: 0.1 }] },
  { fg: "success-text", tints: [{ tint: "success", alpha: 0.15 }] },
  { fg: "destructive-text", tints: [{ tint: "destructive", alpha: 0.1 }] },
  { fg: "chart-4-text", tints: [{ tint: "chart-4", alpha: 0.15 }] },
];

/**
 * Basis-Akzent-Token, für die eine *-text-Variante existiert. Der Quelltext-Scan
 * meldet jede Tailwind-Textklasse darauf als Verstoß — die Variante ist Pflicht.
 */
const TEXT_ROLE_BASE_TOKENS = ["warning", "success", "destructive", "chart-4"];

/**
 * Dokumentierte Altlasten: Dateien, die ein Basis-Akzent-Token noch ALS
 * TEXTFARBE nutzen. Die Liste ist leer — alle 24 Treffer in src/App.tsx und
 * src/pages/** sind am 11.11.2026 auf die *-text-Varianten migriert
 * (`text-destructive` war im Dark-Mode 3.66:1 auf --card, unter WCAG 1.4.3).
 *
 * Der Mechanismus bleibt als Guard: Jede Datei, die erneut ein Basis-Token als
 * Textfarbe einführt, macht `npm run audit:contrast` rot. Eintrag nur aufnehmen,
 * wenn ein Befund nachweislich nicht sofort behoben werden kann — die Liste
 * darf ausschließlich SCHRUMPFEN.
 */
const TEXT_USAGE_PENDING = new Set([]);

// ------------------------------------------------------------------ Parsing

function parseBlocks(css) {
  const blocks = new Map(); // selector → {vars: Map<name, string>}
  // Grober Block-Parser ausreichend für unsere flache Token-Struktur.
  const blockRe = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = blockRe.exec(css)) !== null) {
    // Kommentartext vor dem Selektor gehört NICHT zum Selektor-Schlüssel
    // (sonst schlägt blocks.get(":root"/".dark") fehl).
    const selector = m[1].replace(/\/\*[\s\S]*?\*\//g, "").trim();
    const body = m[2];
    if (!selector || selector.startsWith("@")) continue;
    const vars = new Map();
    const declRe = /--([\w-]+)\s*:\s*([^;]+);/g;
    let d;
    while ((d = declRe.exec(body)) !== null) {
      vars.set(d[1], d[2].trim());
    }
    if (vars.size > 0) {
      // Mehrere :root/.dark-Blöcke (Tokens + Illustrationsfarben) werden zusammengeführt.
      const existing = blocks.get(selector);
      if (existing) for (const [k, v] of vars) existing.set(k, v);
      else blocks.set(selector, vars);
    }
  }
  return blocks;
}

const OKLCH_RE = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+%?)\s*)?\)$/;

const HEX_RE = /^#([0-9a-fA-F]{6})$/;

/** #rrggbb (Redesign v3) → Farbe mit bereits linearen sRGB-Kanälen; sonst oklch(). */
function parseOklch(value) {
  const hex = HEX_RE.exec(value);
  if (hex) {
    const n = parseInt(hex[1], 16);
    const lin = (u) => fromGamma(u / 255);
    return { lin: { r: lin((n >> 16) & 255), g: lin((n >> 8) & 255), b: lin(n & 255) } };
  }
  const m = OKLCH_RE.exec(value);
  if (!m) return null;
  return { L: Number(m[1]), C: Number(m[2]), H: Number(m[3]) };
}

/**
 * Token-Wert auflösen und `var(--x)`-Referenzen folgen (Befund 11.11.).
 * Ohne diese Auflösung wäre z. B. `--warning-text: var(--warning)` im Dark-Theme
 * still „nicht auflösbar" übersprungen worden — genau das Schweigen, das den
 * ursprünglichen Befund verdeckt hat.
 */
function resolveToken(vars, name, depth = 0) {
  if (depth > 8) return null; // Zykel-Schutz
  const raw = vars.get(name);
  if (!raw) return null;
  const ref = /^var\(\s*--([\w-]+)\s*\)$/.exec(raw);
  if (ref) return resolveToken(vars, ref[1], depth + 1);
  return parseOklch(raw);
}

// ------------------------------------------------------------------ Color math

function oklchToLinearSrgb(color) {
  if (color.lin) return color.lin;
  const { L, C, H } = color;
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;

  return {
    r: +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

const clamp01 = (u) => Math.max(0, Math.min(1, u));
const toGamma = (u) => (u <= 0.0031308 ? u * 12.92 : 1.055 * u ** (1 / 2.4) - 0.055);
const fromGamma = (u) => (u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4);

/**
 * WCAG-Luminanz aus LINEAREN sRGB-Werten (kein Gamma-Encoding — das war der
 * Erstlauf-Bug). Out-of-gamut-Kanäle (hochgesättigtes OKLCH) werden geklemmt;
 * echtes Gamut-Mapping der Browser ist näherungsweise feiner, für Audit-
 * Zwecke ist Klemmen die konservative Schätzung.
 */
function luminance(color) {
  const lin = oklchToLinearSrgb(color);
  return 0.2126 * clamp01(lin.r) + 0.7152 * clamp01(lin.g) + 0.0722 * clamp01(lin.b);
}

/**
 * Luminanz einer lasierten Fläche: `fg` mit `alpha` über opakem `bg`
 * (Befund 11.11.). Compositing läuft wie im Browser im GAMMA-kodierten sRGB —
 * Tailwinds `/10`-Modifier erzeugt `color-mix(in oklab, X 10%, transparent)`,
 * was auf eine Farbe mit alpha 0.1 hinausläuft, die der WebView dann über der
 * Card mischt. Wer stattdessen im linearen Raum mischt, überschätzt den
 * Kontrast erheblich.
 */
function compositeLuminance(fg, alpha, bg) {
  const f = oklchToLinearSrgb(fg);
  const b = oklchToLinearSrgb(bg);
  let sum = 0;
  for (const [k, w] of [["r", 0.2126], ["g", 0.7152], ["b", 0.0722]]) {
    const mixed = toGamma(clamp01(f[k])) * alpha + toGamma(clamp01(b[k])) * (1 - alpha);
    sum += w * fromGamma(mixed);
  }
  return sum;
}

function contrastFromLuminance(l1, l2) {
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

function contrastRatio(fg, bg) {
  return contrastFromLuminance(luminance(fg), luminance(bg));
}

// ------------------------------------------------------------------ Theme assembly

function resolveTheme(blocks, baseSelector) {
  // Eine Akzentfarbe (Redesign v3): Basisblock allein ergibt das Theme.
  const vars = new Map();
  const block = blocks.get(baseSelector);
  if (block) for (const [k, v] of block) vars.set(k, v);
  return [{ name: baseSelector === ":root" ? "light" : "dark", vars }];
}

function matchesBase(selector, baseSelector) {
  if (baseSelector === ":root") return !selector.includes(".dark");
  return selector.includes(".dark");
}

function presetSelectorsFrom(blocks) {
  const map = new Map();
  for (const selector of blocks.keys()) {
    const m = /\[data-color-preset="(\w+)"\]/.exec(selector);
    if (!m) continue;
    const preset = m[1];
    if (!map.has(preset)) map.set(preset, []);
    map.get(preset).push(selector);
  }
  return map;
}

// ------------------------------------------------------------------ Audit

function auditTheme(theme, violations, notes) {
  const get = (name) => resolveToken(theme.vars, name);

  for (const [fgName, bgName] of TEXT_PAIRS) {
    const fg = get(fgName);
    const bg = get(bgName);
    if (!fg || !bg) {
      notes.push(`${theme.name}: Paar ${fgName}/${bgName} nicht auflösbar (übersprungen)`);
      continue;
    }
    const ratio = contrastRatio(fg, bg);
    if (ratio < THRESHOLD_TEXT) {
      violations.push(`${theme.name}: --${fgName} auf --${bgName} = ${ratio.toFixed(2)}:1 (< ${THRESHOLD_TEXT}:1)`);
    }
  }

  for (const [fgName, bgName] of UI_PAIRS) {
    if (EXCEPTIONS.has(fgName) || EXCEPTIONS.has(bgName)) continue;
    const fg = get(fgName);
    const bg = get(bgName);
    if (!fg || !bg) {
      notes.push(`${theme.name}: Paar ${fgName}/${bgName} nicht auflösbar (übersprungen)`);
      continue;
    }
    const ratio = contrastRatio(fg, bg);
    if (ratio < THRESHOLD_TEXT) {
      violations.push(`${theme.name}: --${fgName} auf --${bgName} = ${ratio.toFixed(2)}:1 (< ${THRESHOLD_TEXT}:1 Text)`);
    } else if (ratio < THRESHOLD_UI) {
      violations.push(`${theme.name}: --${fgName} auf --${bgName} = ${ratio.toFixed(2)}:1 (< ${THRESHOLD_UI}:1 UI)`);
    }
  }

  // Klasse 3 (Befund 11.11.): Text-Rolle auf neutralen Flächen + eigener Tint.
  for (const { fg: fgName, tints } of TEXT_ROLE_PAIRS) {
    const fg = get(fgName);
    if (!fg) {
      notes.push(`${theme.name}: Text-Token --${fgName} nicht auflösbar (übersprungen)`);
      continue;
    }
    const fgLum = luminance(fg);

    for (const surface of TEXT_SURFACES) {
      const bg = get(surface);
      if (!bg) continue; // optionale Fläche (z. B. field) fehlt in diesem Block
      const ratio = contrastFromLuminance(fgLum, luminance(bg));
      if (ratio < THRESHOLD_TEXT) {
        violations.push(
          `${theme.name}: --${fgName} als Text auf --${surface} = ${ratio.toFixed(2)}:1 (< ${THRESHOLD_TEXT}:1)`,
        );
      }
    }

    for (const { tint, alpha } of tints) {
      const tintColor = get(tint);
      const over = get("card");
      if (!tintColor || !over) {
        notes.push(`${theme.name}: Tint-Fläche ${tint}/${alpha} über card nicht auflösbar (übersprungen)`);
        continue;
      }
      const ratio = contrastFromLuminance(fgLum, compositeLuminance(tintColor, alpha, over));
      if (ratio < THRESHOLD_TEXT) {
        violations.push(
          `${theme.name}: --${fgName} als Text auf bg-${tint}/${Math.round(alpha * 100)} über --card = ` +
            `${ratio.toFixed(2)}:1 (< ${THRESHOLD_TEXT}:1)`,
        );
      }
    }
  }
}

// ------------------------------------------------------------------ Usage scan

/**
 * Alle Zeichenketten-Literale einer Quelle (Befund 11.11.).
 *
 * Tailwind-Klassen stehen in Strings — Kommentare werden deshalb übersprungen.
 * Ein-Durchlauf-Scanner statt Regex: Backticks und Apostrophe IN Kommentaren
 * (z. B. `text-destructive/80` in einer Erklärung) ergaben mit einem naiven
 * String-Regular-Ausdruck Scheintreffer und verschoben außerdem alle folgenden
 * String-Grenzen, wodurch echte Treffer unerkannt blieben.
 */
function stringLiterals(source) {
  const out = [];
  const n = source.length;
  let i = 0;
  while (i < n) {
    const c = source[i];
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      while (i < n && source[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      i += 1;
      let buf = "";
      while (i < n) {
        if (source[i] === "\\") {
          buf += source[i] + (source[i + 1] ?? "");
          i += 2;
          continue;
        }
        if (source[i] === c) {
          i += 1;
          break;
        }
        buf += source[i];
        i += 1;
      }
      out.push(buf);
      continue;
    }
    i += 1;
  }
  return out;
}

function* sourceFiles(dir) {
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry);
    if (statSync(full).isDirectory()) {
      yield* sourceFiles(full);
    } else if (/\.tsx?$/.test(entry) && !entry.endsWith(".d.ts")) {
      yield full;
    }
  }
}

/**
 * Klasse-3-Regressionsschutz: findet Tailwind-Textklassen auf Basis-Akzent-Token
 * (`text-warning`, `text-destructive/80`, …). Der Negative-Lookahead lässt
 * `text-warning-text` und `text-destructive-foreground` durch.
 */
function scanTextUsage(violations, notes) {
  const classRe = new RegExp(`\\btext-(?:${TEXT_ROLE_BASE_TOKENS.join("|")})(?![-\\w])`, "g");
  const pendingHits = [];

  for (const file of sourceFiles(SRC_DIR)) {
    const rel = relative(ROOT, file).split(/[/\\]/).join("/");
    const source = readFileSync(file, "utf8");
    const hits = stringLiterals(source).flatMap((literal) => [...literal.matchAll(classRe)].map((m) => m[0]));
    if (hits.length === 0) continue;

    if (TEXT_USAGE_PENDING.has(rel)) {
      pendingHits.push(`${rel} (${[...new Set(hits)].join(", ")})`);
      continue;
    }
    violations.push(
      `${rel}: ${[...new Set(hits)].join(", ")} — Akzent-Basis-Token als Textfarbe; ` +
        `bitte die *-text-Variante nutzen (WCAG 1.4.3, Befund 11.11.)`,
    );
  }

  if (pendingHits.length > 0) {
    notes.push(
      `dokumentierte Altlast — Basis-Akzent-Token noch als Textfarbe in ${pendingHits.length} Datei(en) ` +
        `außerhalb des Fix-Scopes:\n      · ${pendingHits.join("\n      · ")}`,
    );
  }
  if (TEXT_USAGE_PENDING.size !== pendingHits.length) {
    // Eintrag ohne Treffer = bereits migriert → Liste soll schrumpfen.
    const stale = [...TEXT_USAGE_PENDING].filter((f) => !pendingHits.some((h) => h.startsWith(`${f} `)));
    if (stale.length > 0) notes.push(`TEXT_USAGE_PENDING enthält migrierte Dateien (bitte entfernen): ${stale.join(", ")}`);
  }
}

function main() {
  const css = readFileSync(CSS_PATH, "utf8");
  const blocks = parseBlocks(css);

  const themes = [...resolveTheme(blocks, ":root"), ...resolveTheme(blocks, ".dark")];

  const violations = [];
  const notes = [];
  for (const theme of themes) auditTheme(theme, violations, notes);
  scanTextUsage(violations, notes);

  console.log(`Kontrastaudit: ${themes.length} Theme-Varianten geprüft (${CSS_PATH})`);
  for (const note of notes) console.log(`  · ${note}`);
  for (const exc of EXCEPTIONS) console.log(`  · dokumentierte Ausnahme: --${exc}`);

  if (violations.length > 0) {
    console.error(`\n${violations.length} Kontrast-Verletzung(en):`);
    for (const v of violations) console.error(`  ✗ ${v}`);
    console.error("\nHinweis: Dokumentierte Hairline-Ausnahmen sind keine allgemeine WCAG-Zertifizierung (§09).");
    process.exit(1);
  }
  console.log("\n✓ Alle geprüften Token-Paare erfüllen die Schwellwerte (4.5:1 Text / 3.0:1 UI).");
}

main();
