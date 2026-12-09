/**
 * Startprobe der portablen Version: zweimal starten, dazwischen den Ordner verschieben, und prüfen, dass alles in
 * `data/` landet und im Benutzerprofil nichts entsteht oder sich ändert.
 *
 *   npm run portable:smoke     prüft eine Kopie von dist-portable/CactusStreamBot, das Paket bleibt unberührt
 *
 * Läuft schon eine CactusStreamBot-Instanz, beendet sich der Start sofort: vorher schließen.
 */

import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

const root = path.resolve(import.meta.dirname, "..");
const windows = process.platform === "win32";
const { identifier } = JSON.parse(readFileSync(path.join(root, "src-tauri/tauri.conf.json"), "utf8"));
const source = path.join(root, "dist-portable", "CactusStreamBot");
// Nicht im Temp-Ordner: Von dort verweigert die portable Version unter Windows den Start.
const work = path.join(root, "dist-portable-smoke");

const home = os.homedir();
const profiles = (
  windows
    ? [process.env.APPDATA, process.env.LOCALAPPDATA]
    : [
        process.env.XDG_CONFIG_HOME ?? path.join(home, ".config"),
        process.env.XDG_DATA_HOME ?? path.join(home, ".local/share"),
        process.env.XDG_CACHE_HOME ?? path.join(home, ".cache"),
      ]
).map((base) => path.join(base, identifier));

const planted = [];
function cleanUp() {
  for (const folder of planted) rmSync(folder, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}

function fail(message) {
  console.error(`\nStartprobe fehlgeschlagen: ${message}`);
  process.exit(1);
}

const snapshot = () =>
  profiles.flatMap((folder) =>
    existsSync(folder)
      ? [folder, ...readdirSync(folder, { recursive: true }).map((entry) => {
          const info = statSync(path.join(folder, entry));
          return `${path.join(folder, entry)} ${info.isFile() ? `${info.size} ${info.mtimeMs}` : ""}`;
        })]
      : [],
  );

async function runOnce(folder) {
  const exe = path.join(folder, windows ? "CactusStreamBot.exe" : "CactusStreamBot");
  const data = path.join(folder, "data");
  const log = path.join(data, "logs", "cactus-stream-bot.log");
  const before = existsSync(log) ? statSync(log).size : 0;
  const child = spawn(exe, [], { cwd: folder, stdio: "ignore", detached: !windows });
  let exited = false;
  child.on("exit", () => (exited = true));
  child.on("error", (error) => fail(error.message));

  const started = () => existsSync(path.join(data, "cactus.db")) && existsSync(log) && statSync(log).size > before;
  for (let i = 0; i < 90 && !exited && !started(); i += 1) await sleep(1000);
  // Dem Fenster Zeit geben, seine Dateien anzulegen.
  await sleep(10_000);
  // Die Tabellen legt erst die Oberfläche an. Fehlen sie, konnte sie die Datenbank nicht öffnen.
  const opened = () => ["cactus.db", "cactus.db-wal"].some((name) => existsSync(path.join(data, name)) && readFileSync(path.join(data, name)).includes("_sqlx_migrations"));
  for (let i = 0; i < 30 && !exited && !opened(); i += 1) await sleep(1000);
  const ok = !exited && started() && opened();

  if (windows) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else if (!exited) process.kill(-child.pid, "SIGKILL");
  await sleep(3000);

  if (!ok) {
    if (existsSync(log)) console.error(readFileSync(log, "utf8").split("\n").slice(-30).join("\n"));
    fail(exited ? "die App hat sich sofort beendet" : started() ? "die Oberfläche hat die Datenbank nicht geöffnet" : "nach 90 Sekunden fehlt Datenbank oder Protokoll in data/");
  }
}

/** Unter Windows halten die WebView-Prozesse nach dem Beenden noch kurz Dateien offen. */
async function move(from, to) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return renameSync(from, to);
    } catch (error) {
      if (attempt === 30) fail(`Ordner lässt sich nicht verschieben: ${error.message}`);
      await sleep(1000);
    }
  }
}

if (!existsSync(source)) fail(`${source} fehlt, erst „npm run portable:build“`);
rmSync(work, { recursive: true, force: true });

// Auf dem CI-Rechner eine „frühere Nutzung“ vortäuschen: Läse die App sie, scheiterte sie an der kaputten Datenbank.
if (process.env.CI) {
  for (const folder of profiles.filter((entry) => !existsSync(entry))) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "cactus.db"), "alte Nutzung, keine Datenbank");
    planted.push(folder);
  }
}
process.on("exit", cleanUp);

const profileBefore = snapshot();
const first = path.join(work, "erster");
const second = path.join(work, "zweiter");
cpSync(source, first, { recursive: true });

await runOnce(first);
if (windows && !existsSync(path.join(first, "data", "EBWebView"))) fail("der WebView-Speicher liegt nicht in data/");
await move(first, second);
await runOnce(second);

// Erste Zeile: der aktuelle Ort, darunter die früheren.
const location = readFileSync(path.join(second, "data", "location.txt"), "utf8").split(/\r?\n/)[0] ?? "";
if (location.startsWith("\\\\?\\")) fail(`der Datenordner ist in der Windows-Sonderschreibweise: ${location}`);
// Nur das Ende vergleichen: Windows schreibt das Laufwerk nicht immer gleich.
if (!location.toLowerCase().endsWith(path.join("zweiter", "data"))) fail(`gemerkter Ort passt nicht zum Ordner: ${location}`);

const profileAfter = snapshot();
const changed = [...profileAfter.filter((entry) => !profileBefore.includes(entry)), ...profileBefore.filter((entry) => !profileAfter.includes(entry))];
if (changed.length > 0) fail(`im Benutzerprofil hat sich etwas geändert:\n${changed.slice(0, 20).join("\n")}`);

console.log("\nStartprobe bestanden: Daten liegen in data/, auch nach dem Verschieben; das Benutzerprofil blieb unberührt.");
