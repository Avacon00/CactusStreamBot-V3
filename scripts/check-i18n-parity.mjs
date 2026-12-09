/**
 * i18n-Parität (§4.1): de.json und en.json müssen denselben Schlüssel-Baum
 * und in zusammengehörigen Texten dieselben {Platzhalter} enthalten.
 * bricht mit Exit 1 ab, wenn eine Sprache keys verliert — die UI würde
 * sonst den Key-String zeigen (§06: kein stiller Fallback).
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "..");
const FILES = {
  de: path.join(root, "src", "languages", "de.json"),
  en: path.join(root, "src", "languages", "en.json"),
};

/** Rekursiver Blatt-Pfad-Flachschuss: "a.b.c" → Terminalwert. */
function flatten(obj, prefix = "", out = new Map()) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    out.set(prefix, obj);
    return out;
  }
  for (const [key, value] of Object.entries(obj)) {
    flatten(value, prefix === "" ? key : `${prefix}.${key}`, out);
  }
  return out;
}

/** {platzhalter}-Mengen aus einem Text. */
function placeholders(text) {
  if (typeof text !== "string") return new Set();
  return new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
}

function loadLang(lang) {
  const raw = readFileSync(FILES[lang], "utf8");
  return flatten(JSON.parse(raw));
}

const problems = [];
const de = loadLang("de");
const en = loadLang("en");

for (const key of de.keys()) {
  if (!en.has(key)) problems.push(`en.json fehlt: ${key}`);
}
for (const key of en.keys()) {
  if (!de.has(key)) problems.push(`de.json fehlt: ${key}`);
}
for (const [key, deValue] of de) {
  if (!en.has(key)) continue;
  const dePh = placeholders(deValue);
  const enPh = placeholders(en.get(key));
  const missing = [...dePh].filter((p) => !enPh.has(p));
  const extra = [...enPh].filter((p) => !dePh.has(p));
  if (missing.length > 0 || extra.length > 0) {
    problems.push(
      `Platzhalter-Abweichung bei ${key}: de=[${[...dePh].join(", ")}] en=[${[...enPh].join(", ")}]`,
    );
  }
  // Nur ASYMMETRIE melden: Array-/null-Blätter sind legale Blattwerte
  // (flatten behandelt sie so). Der alte typeof-Check war eine Falle:
  // beidseitig identische Arrays/null hätten „Objekt vs. Blatt" geschrien.
  if (Array.isArray(deValue) !== Array.isArray(en.get(key))) {
    problems.push(`Typ-Abweichung (Array vs. Blatt) bei ${key}`);
  }
}

if (problems.length > 0) {
  console.error(`i18n-Parität: ${problems.length} Abweichung(en) zwischen de.json und en.json:`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`i18n-Parität OK (${de.size} Schlüssel in beiden Sprachen).`);
