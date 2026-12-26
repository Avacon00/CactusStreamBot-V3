/**
 * Release-Bau für Linux (lokal, ohne GitHub Actions): .deb und .AppImage bauen, signieren, Prüfsummen und
 * `latest.json` schreiben und den Befehl zum Veröffentlichen AUSGEBEN. Veröffentlicht wird nie von hier aus.
 *
 *   npm run release:linux                 echter Release-Bau (Schlüssel aus deiner Umgebung)
 *   npm run release:linux -- --test-key   Probelauf mit Wegwerf-Schlüssel nach release-test/ (nichts davon ist gültig)
 *
 * Der private Schlüssel kommt nur aus `TAURI_SIGNING_PRIVATE_KEY` (+ `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) in deiner
 * Umgebung, nie aus dem Repo. Der öffentliche Schlüssel steht in `src-tauri/tauri.conf.json` (plugins.updater.pubkey).
 *
 * Optionen: --skip-verify (verify:all überspringen), --allow-dirty (nur zusammen mit --test-key erlaubt).
 */

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { buildLatestJson, isReleaseVersion, publishCommand, releaseArtifacts, sha256Sums, versionProblems } from "./lib/release.mjs";
import { replaceDirectory } from "./lib/replace-dir.mjs";
import { withRemappedPaths } from "./lib/rust-paths.mjs";

const root = path.resolve(import.meta.dirname, "..");
const args = new Set(process.argv.slice(2));
const testKey = args.has("--test-key");
const skipVerify = args.has("--skip-verify");
const allowDirty = args.has("--allow-dirty");

function fail(message) {
  console.error(`\nRelease abgebrochen: ${message}`);
  process.exit(1);
}

function run(cmd, cmdArgs, options = {}) {
  const result = spawnSync(cmd, cmdArgs, { cwd: root, stdio: "inherit", ...options });
  if (result.status !== 0) fail(`${cmd} ${cmdArgs.join(" ")} ist fehlgeschlagen`);
}

const readJson = (rel) => JSON.parse(readFileSync(path.join(root, rel), "utf8"));
const confPath = "src-tauri/tauri.conf.json";
const conf = readJson(confPath);
const cargoVersion = /^version\s*=\s*"([^"]+)"/m.exec(readFileSync(path.join(root, "src-tauri/Cargo.toml"), "utf8"))?.[1];
const version = readJson("package.json").version;

const problems = versionProblems({ "package.json": version, "Cargo.toml": cargoVersion, "tauri.conf.json": conf.version });
if (problems.length > 0) fail(problems.join("; "));
if (!isReleaseVersion(version)) fail(`"${version}" ist keine Release-Version`);
if (allowDirty && !testKey) fail("--allow-dirty gilt nur zusammen mit --test-key");

if (!allowDirty) {
  const status = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
  if (status.stdout.trim() !== "") fail("der Arbeitsbaum ist nicht sauber (erst committen)");
}

const configuredKey = conf.plugins?.updater?.pubkey;
const work = mkdtempSync(path.join(tmpdir(), "cactus-release-"));
// Pfade der Bauumgebung (Benutzername, Ordner) gehören nicht in die Programmdatei.
const env = withRemappedPaths(root);
const override = { bundle: { createUpdaterArtifacts: true, targets: ["deb", "appimage"] } };
let outDir = path.join(root, "release", version);

if (testKey) {
  // Wegwerf-Schlüssel nur für diesen Probelauf; nichts davon wird je als echtes Update akzeptiert.
  const keyFile = path.join(work, "test.key");
  run("npx", ["tauri", "signer", "generate", "--ci", "-w", keyFile, "-p", "test"], { stdio: "ignore" });
  env.TAURI_SIGNING_PRIVATE_KEY = readFileSync(keyFile, "utf8");
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "test";
  override.plugins = { updater: { pubkey: readFileSync(`${keyFile}.pub`, "utf8").trim(), endpoints: ["https://example.invalid/latest.json"] } };
  outDir = path.join(root, "release-test", version);
} else {
  if (!configuredKey) fail("in tauri.conf.json fehlt plugins.updater.pubkey (dein öffentlicher Schlüssel, siehe docs/DEVELOPMENT.md)");
  if (!env.TAURI_SIGNING_PRIVATE_KEY && !env.TAURI_SIGNING_PRIVATE_KEY_PATH) fail("TAURI_SIGNING_PRIVATE_KEY (oder _PATH) ist nicht gesetzt");
}

if (!skipVerify) run("npm", ["run", "verify:all"]);

// Build the archive from a fresh portable output, never from a user data folder.
const windows = [];
if (args.has("--windows-portable")) {
  const name = `CactusStreamBot_${version}_windows-x64-portable.zip`;
  const archive = path.join(work, name);
  run("npm", ["run", "portable:build", "--", "--target", "x86_64-pc-windows-msvc", "--runner", "cargo-xwin"]);
  run("zip", ["-qr", archive, "CactusStreamBot"], { cwd: path.join(root, "dist-portable") });
  run("npx", ["tauri", "signer", "sign", "--app-version", version, archive], { env });
  windows.push(archive, archive + ".sig");
}

const overridePath = path.join(work, "override.conf.json");
writeFileSync(overridePath, JSON.stringify(override));
run("npx", ["tauri", "build", "--bundles", "deb,appimage", "--config", overridePath], { env });

const bundle = path.join(root, "src-tauri", "target", "release", "bundle");
const pick = (dir, suffix) => releaseArtifacts(readdirSync(path.join(bundle, dir)), version, suffix).map((f) => path.join(bundle, dir, f));
const deb = pick("deb", ".deb");
const appImage = pick("appimage", ".AppImage");
const sig = pick("appimage", ".AppImage.sig");
if (deb.length !== 1 || appImage.length !== 1 || sig.length !== 1) fail(`erwartet je ein .deb, .AppImage und .AppImage.sig, gefunden: ${deb.length}/${appImage.length}/${sig.length}`);

// Der bisherige Satz dieser Version wird erst ersetzt, wenn der neue vollständig geschrieben ist.
replaceDirectory(outDir, (staging) => {
  const files = [...deb, ...appImage, ...sig, ...windows].map((src) => {
    const name = path.basename(src);
    const bytes = readFileSync(src);
    copyFileSync(src, path.join(staging, name));
    if (!readFileSync(path.join(staging, name)).equals(bytes)) throw new Error(`${name} wurde unvollständig kopiert`);
    return { name, bytes };
  });
  writeFileSync(path.join(staging, "SHA256SUMS"), sha256Sums(files));
  const latest = buildLatestJson({
    version,
    notes: `CactusStreamBot ${version}`,
    pubDate: new Date().toISOString(),
    platforms: {
      "linux-x86_64": { signature: readFileSync(sig[0], "utf8"), file: path.basename(appImage[0]) },
      ...(windows.length ? { "windows-x86_64-portable": {
        signature: readFileSync(windows[1], "utf8"), file: path.basename(windows[0]),
      } } : {}),
    },
  });
  writeFileSync(path.join(staging, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`);
});
rmSync(work, { recursive: true, force: true });

console.log(`\nFertig: ${path.relative(root, outDir)}`);
for (const f of readdirSync(outDir)) console.log(`  ${f}`);
if (testKey) {
  console.log("\nProbelauf mit Wegwerf-Schlüssel: diese Dateien dürfen NICHT veröffentlicht werden.");
} else {
  console.log("\nZum Veröffentlichen (führst du selbst aus, nachdem du die Dateien geprüft hast):\n");
  console.log(`  ${publishCommand(version, path.relative(root, outDir))}\n`);
  console.log("Ab alpha.8 wählt die App das Manifest direkt aus dem passenden GitHub-Release.");
}
