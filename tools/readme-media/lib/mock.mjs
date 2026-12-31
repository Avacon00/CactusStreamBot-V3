/**
 * Ersatz für die Tauri-Schicht, damit die ECHTE Oberfläche im Browser läuft.
 *
 * - `plugin:sql|*` laufen gegen eine echte SQLite-Datei (node:sqlite) mit den echten Migrationen.
 * - Alle übrigen Befehle (Gateway, Sicherheit, Systemwerte …) liefern feste, erfundene Beispielwerte.
 * - Unbekannte Befehle werden gezählt und mit `null` beantwortet (siehe `unknown`).
 *
 * Nichts davon gehört zur App; die Daten kommen nur beim Fotografieren von außen dazu.
 */

import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export function openSeededDatabase(migrationsDir) {
  const dir = mkdtempSync(path.join(tmpdir(), "cactus-readme-"));
  const db = new DatabaseSync(path.join(dir, "cactus.db"));
  db.exec("PRAGMA foreign_keys = ON;");
  for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(path.join(migrationsDir, file), "utf8"));
  }
  return db;
}

const NOW = () => Date.now();

export function createBridge({ db, extra = {} }) {
  const unknown = new Map();
  const log = [];

  const handlers = {
    "plugin:sql|load": (a) => a.db,
    "plugin:sql|close": () => true,
    "plugin:sql|select": (a) => db.prepare(a.query).all(...(a.values ?? [])),
    "plugin:sql|execute": (a) => {
      const r = db.prepare(a.query).run(...(a.values ?? []));
      return [Number(r.changes), Number(r.lastInsertRowid)];
    },
    db_transaction: (a) => {
      const results = [];
      db.exec("BEGIN");
      try {
        for (const s of a.statements ?? a.stmts ?? []) {
          const stmt = db.prepare(s.sql);
          const binds = (s.binds ?? []).map((b) => (typeof b === "boolean" ? (b ? 1 : 0) : b));
          if (/^\s*(SELECT|PRAGMA|VALUES|WITH)/i.test(s.sql)) {
            results.push({ rowsAffected: 0, lastInsertId: 0, rows: stmt.all(...binds) });
          } else {
            const r = stmt.run(...binds);
            if (s.expectRowsAffected !== undefined && Number(r.changes) !== s.expectRowsAffected) {
              throw new Error("expectRowsAffected mismatch");
            }
            results.push({ rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) });
          }
        }
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      return results;
    },
    "plugin:event|listen": () => 1,
    "plugin:event|unlisten": () => null,
    "plugin:log|log": () => null,
    app_version: () => ({ version: JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")).version, tauri: "2.x" }),
    app_paths: (a) => ({ config: "~/.config/cactus", media: "~/.local/share/cactus/media", backup: "~/.local/share/cactus/backups", log: "~/.local/share/cactus/logs" })[a?.kind] ?? "~/.local/share/cactus",
    app_hide: () => null,
    deck_status: () => ({ paired: true, connected: true, lastSeenSecs: 2 }),
    gateway_info: () => ({
      instanceId: "demo-instance",
      running: true,
      port: 18455,
      baseUrl: "http://127.0.0.1:18455",
      startedAt: new Date(NOW() - 3 * 3_600_000).toISOString(),
    }),
    security_status: () => ({ enabled: false, locked: false }),
    security_list_secret_keys: () => [],
    security_decrypt_secret: () => "demo-token",
    security_encrypt_secret: (a) => ({ key: a?.key ?? "demo", ciphertext: "", nonce: "", salt: "", version: 1 }),
    system_stats: () => ({
      cpuName: "AMD Ryzen 7 9800X3D",
      cpuPercent: 23,
      memoryUsedBytes: 9.4 * 2 ** 30,
      memoryTotalBytes: 32 * 2 ** 30,
      gpu: { name: "AMD Radeon RX 9070 XT", percent: 41, vramUsedBytes: 3.1 * 2 ** 30, vramTotalBytes: 12 * 2 ** 30 },
      disk: { mountPoint: "/", kind: "SSD", totalBytes: 1e12, freeBytes: 6.2e11 },
    }),
    "plugin:fs|exists": () => true,
    "plugin:autostart|is_enabled": () => false,
    tts_list_engines: () => [],
    tts_list_voices: () => [],
    backup_list: () => [],
    launcher_config: () => ({
      defaultBrowser: { kind: "system" },
      entries: [
        { id: "sc-twitch", name: "Stream-Manager", icon: "twitch", target: { kind: "twitch" } },
        { id: "sc-discord", name: "Community Discord", icon: "discord", target: { kind: "web", url: "https://discord.com/app" } },
        { id: "sc-youtube", name: "YouTube Studio", icon: "youtube", target: { kind: "web", url: "https://studio.youtube.com" } },
      ],
    }),
    launcher_choices: () => [
      { id: "firefox", name: "Firefox", kind: "browser", available: true },
      { id: "discord", name: "Discord", kind: "program", available: true },
    ],
    remote_status: () => ({
      running: false,
      port: 18460,
      bindHost: "0.0.0.0",
      permissions: { soundboard: true, clips: true, markers: true, scenes: false, chatMod: false },
    }),
    device_keylight_request: (a) => {
      if (a?.method === "PUT" && a?.body?.lights) {
        return { numberOfLights: 1, lights: a.body.lights };
      }
      return {
        numberOfLights: 1,
        lights: [{ on: 1, brightness: 10, temperature: 308 }],
      };
    },
    ...extra,
  };

  return {
    unknown,
    log,
    async handle(cmd, args) {
      const handler = handlers[cmd];
      if (!handler) {
        unknown.set(cmd, (unknown.get(cmd) ?? 0) + 1);
        return null;
      }
      try {
        return await handler(args ?? {});
      } catch (e) {
        log.push(`${cmd}: ${e.message}`);
        throw { kind: "internal", message: String(e.message), retryable: false };
      }
    },
  };
}

/** Wird vor jeder Seite im Browser ausgeführt: simuliert nur die Tauri-Brücke. */
export function tauriInitScript() {
  let cb = 1;
  window.isTauri = true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    invoke: (cmd, args) => window.__bridge(cmd, args),
    transformCallback: () => cb++,
    unregisterCallback() {},
    convertFileSrc: (p) => p,
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
  };
}
