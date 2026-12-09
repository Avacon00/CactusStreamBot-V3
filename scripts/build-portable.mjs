/**
 * Portable Version bauen (Ordner ohne Installer) nach dist-portable/CactusStreamBot.
 *
 *   npm run portable:build
 *   npm run portable:build -- --target x86_64-pc-windows-msvc --runner cargo-xwin    (Windows-Version unter Linux)
 *
 * Gebaut wird in einem eigenen Ordner (src-tauri/target/portable): Die normale Release-Datei bleibt unberührt.
 * Läge dort eine portable Datei, begänne die bisherige Installation beim nächsten Start wie neu.
 */

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { isUserData, userDataIn } from "./lib/portable.mjs";
import { withRemappedPaths } from "./lib/rust-paths.mjs";

const root = path.resolve(import.meta.dirname, "..");
const target = path.join(root, "src-tauri", "target", "portable");
const output = path.join(root, "dist-portable", "CactusStreamBot");
const { values } = parseArgs({ options: { target: { type: "string" }, runner: { type: "string" } } });
const forWindows = values.target ? values.target.includes("windows") : process.platform === "win32";
const extension = forWindows ? ".exe" : "";
const cross = Object.entries(values).flatMap(([name, value]) => [`--${name}`, value]);

function fail(message) {
  console.error(`\nPortabler Bau abgebrochen: ${message}`);
  process.exit(1);
}

if (existsSync(path.join(output, "data"))) {
  fail(`in ${output} liegt ein Ordner „data“ mit Nutzungsdaten. Verschiebe ihn zuerst.`);
}

const build = spawnSync(
  process.execPath,
  [path.join(root, "node_modules/@tauri-apps/cli/tauri.js"), "build", "--no-bundle", "--no-sign", "--config", "src-tauri/tauri.portable.conf.json", ...cross, "--", "--locked"],
  { cwd: root, stdio: "inherit", env: { ...withRemappedPaths(root), CARGO_TARGET_DIR: target } },
);
if (build.status !== 0) fail("der Tauri-Bau ist fehlgeschlagen");

rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
const release = path.join(target, values.target ?? "", "release");
cpSync(path.join(release, `cactus-stream-bot${extension}`), path.join(output, `CactusStreamBot${extension}`));
for (const folder of ["streamdeck", "licenses"]) {
  cpSync(path.join(release, folder), path.join(output, folder), { recursive: true, filter: (source) => !isUserData(path.basename(source)) });
}
cpSync(path.join(root, "packaging", "portable"), output, { recursive: true });

const found = userDataIn(readdirSync(output, { recursive: true }));
if (found.length > 0) fail(`Nutzungsdaten im Paket: ${found.join(", ")}`);
console.log(`\nFertig: ${output}`);
