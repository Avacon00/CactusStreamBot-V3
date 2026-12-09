/**
 * Ungenutzte Übersetzungsschlüssel finden.
 *
 * Ein Schlüssel gilt als benutzt, wenn sein voller Name irgendwo im Quellcode steht (src/, packages/,
 * ohne die Sprachdateien) oder wenn ein dynamischer Schlüssel mit passendem Anfang gebaut wird
 * (`t(`a.b.${x}`)` benutzt alles unter `a.b.`). Ausgabe: Liste; Exit 1 nur mit `--strict`.
 *
 *   node scripts/check-i18n-unused.mjs            # Liste anzeigen
 *   node scripts/check-i18n-unused.mjs --strict   # mit Exit 1, wenn etwas ungenutzt ist
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "..");
const SOURCE_DIRS = ["src", "packages"];
const SKIP_DIRS = new Set(["node_modules", "languages", "dist"]);

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = path.join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) yield* walk(full);
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) yield full;
  }
}

function flatten(obj, prefix = "", out = []) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    out.push(prefix);
    return out;
  }
  for (const [key, value] of Object.entries(obj)) flatten(value, prefix === "" ? key : `${prefix}.${key}`, out);
  return out;
}

export function findUnusedKeys() {
  const keys = flatten(JSON.parse(readFileSync(path.join(root, "src", "languages", "de.json"), "utf8")));
  let corpus = "";
  for (const dir of SOURCE_DIRS) {
    for (const file of walk(path.join(root, dir))) corpus += `${readFileSync(file, "utf8")}\n`;
  }
  // Dynamische Schlüssel: statischer Anfang vor `${` in einer Zeichenkette, die wie ein Schlüssel beginnt.
  const prefixes = new Set();
  for (const match of corpus.matchAll(/[`"']([a-zA-Z][\w.-]*\.)\$\{/g)) prefixes.add(match[1]);
  // Zusammengesetzt mit Plus: t("a.b." + x)
  for (const match of corpus.matchAll(/["']([a-zA-Z][\w.-]*\.)["']\s*\+/g)) prefixes.add(match[1]);
  return keys.filter((key) => !corpus.includes(key) && ![...prefixes].some((prefix) => key.startsWith(prefix)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const unused = findUnusedKeys();
  for (const key of unused) console.log(key);
  console.log(`\n${unused.length} ungenutzte Schlüssel`);
  if (process.argv.includes("--strict") && unused.length > 0) process.exit(1);
}
