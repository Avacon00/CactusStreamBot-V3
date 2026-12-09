/**
 * Paket-Grenze (§04 Konventionen): packages/core und packages/contracts sind
 * die ONLY-SOURCE für Desktop- UND Server-Edition — sie dürfen niemals ins
 * App-Verzeichnis (src/**) importieren und auch sonst nichts aus dem App-
 * Alias "@/". Ein Verstoß koppelt die Pakete an Tauri/Webview-Code und macht
 * sie für Stufe F unbrauchbar.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "..");
const PACKAGES = ["packages/core", "packages/contracts"];

function* tsFiles(dir) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      yield* tsFiles(full);
    } else if (/\.tsx?$/.test(entry) && !entry.endsWith(".d.ts")) {
      yield full;
    }
  }
}

const violations = [];

for (const pkg of PACKAGES) {
  const srcDir = path.join(root, pkg, "src");
  const pkgDir = path.join(root, pkg);
  for (const file of tsFiles(srcDir)) {
    const source = readFileSync(file, "utf8");
    // from "…" / import("…") / Seiteneffekt-Importe `import "…"` (Audit-Befund).
    const importRe = /(?:from\s+|import\s*\(|import\s*)["']([^"']+)["']/g;
    for (const match of source.matchAll(importRe)) {
      const spec = match[1];
      if (spec.startsWith("@/")) {
        violations.push(`${path.relative(root, file)}: App-Alias-Import "${spec}"`);
        continue;
      }
      if (spec.startsWith(".")) {
        const resolved = path.resolve(path.dirname(file), spec);
        if (!resolved.startsWith(pkgDir + path.sep) && resolved !== pkgDir) {
          violations.push(
            `${path.relative(root, file)}: Import "${spec}" verlässt das Paket (${path.relative(root, resolved)})`,
          );
        }
      }
    }
  }
}

if (violations.length > 0) {
  console.error("Paket-Grenze verletzt — core/contracts müssen ohne App-Code auskommen:");
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}
console.log("Paket-Grenze OK (core/contracts importieren keinen App-Code).");
