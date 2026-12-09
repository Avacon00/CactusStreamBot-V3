/**
 * Versions-Kohärenz (§03: „Aktuelle Technologien“ darf keine zwei Major-
 * Linien desselben Frameworks im Baum haben):
 * 1. Workspace-Pakete (@cactus/*) werden IMMER per Workspace aufgelöst —
 *    Version muss "*" (npm workspaces) sein, nie eine feste Range.
 * 2. Erscheint ein Paketname in mehreren package.json (deps+devDeps),
 *    müssen alle Ranges identisch sein — sonst droht Doppelinstallation
 *    (z. B. zwei React-Versionen → Hook-Crash).
 */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "..");

const manifests = [
  { name: ".", json: JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) },
];
const workspaceDir = (pattern) => {
  const base = pattern.replace(/\/\*$/, "");
  const dir = path.join(root, base);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((entry) => path.join(base, entry))
    .filter((rel) => existsSync(path.join(root, rel, "package.json")))
    .map((rel) => ({
      name: rel,
      json: JSON.parse(readFileSync(path.join(root, rel, "package.json"), "utf8")),
    }));
};
const rootJson = manifests[0].json;
for (const pattern of rootJson.workspaces ?? []) manifests.push(...workspaceDir(pattern));

const problems = [];

// 1) Workspace-Referenzen
for (const { name, json } of manifests) {
  for (const section of ["dependencies", "devDependencies"]) {
    for (const [dep, range] of Object.entries(json[section] ?? {})) {
      if (dep.startsWith("@cactus/") && range !== "*" && !range.startsWith("workspace:")) {
        problems.push(`${name}: Workspace-Paket ${dep} mit fester Range "${range}" (erwartet "*" oder "workspace:*")`);
      }
    }
  }
}

// 2) Gleiche Range für gleiche Pakete über alle Manifeste
const seen = new Map(); // dep -> [{manifest, range}]
for (const { name, json } of manifests) {
  for (const section of ["dependencies", "devDependencies"]) {
    for (const [dep, range] of Object.entries(json[section] ?? {})) {
      if (dep.startsWith("@cactus/")) continue; // lokal aufgelöst
      const list = seen.get(dep) ?? [];
      list.push({ manifest: name, range });
      seen.set(dep, list);
    }
  }
}
for (const [dep, list] of seen) {
  if (list.length < 2) continue;
  const distinct = new Set(list.map((e) => e.range));
  if (distinct.size > 1) {
    problems.push(
      `${dep}: abweichende Ranges — ${list.map((e) => `${e.manifest}@${e.range}`).join(", ")}`,
    );
  }
}

if (problems.length > 0) {
  console.error("Versions-Kohärenz:");
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`Versions-Kohärenz OK (${manifests.length} Manifeste geprüft).`);
