/**
 * Fotografiert die echte Oberfläche (vite-Dev-Server) mit erfundenen Beispieldaten.
 *
 *   node capture.mjs --out ../../docs/media --lang de,en --theme dark,light --pages dashboard,overlays
 *
 * Mit `--fresh true` bleibt die Datenbank leer (kein Beispielinhalt, Einrichtungsassistent beim ersten Start):
 *
 *   node capture.mjs --out /tmp/erststart --lang de,en --theme dark --pages wizard --fresh true
 *
 * Voraussetzung: `npm run dev` läuft im Projektwurzelverzeichnis (Standard: http://localhost:1420).
 */

import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./browser.mjs";
import { createBridge, openSeededDatabase, tauriInitScript } from "./lib/mock.mjs";
import { installNetwork, installObs } from "./lib/network.mjs";
import { seedDatabase } from "./lib/seed.mjs";
import { PAGES } from "./lib/pages.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const outDir = path.resolve(here, args.out ?? "../../docs/media");
const langs = (args.lang ?? "de,en").split(",");
const themes = (args.theme ?? "dark,light").split(",");
const pageNames = (args.pages ?? Object.keys(PAGES).filter((n) => !n.startsWith("wizard")).join(",")).split(",");
const devOrigin = args.origin ?? "http://localhost:1420";
const fresh = args.fresh === "true"; // leere Datenbank: so sieht die App beim allerersten Start aus
const size = { width: Number(args.width ?? 1600), height: Number(args.height ?? 1000) };

const browser = await launchBrowser();
for (const lang of langs) {
  for (const theme of themes) {
    const db = openSeededDatabase(path.join(root, "src-tauri", "migrations"));
    if (!fresh) seedDatabase(db, lang);
    const bridge = createBridge({ db });
    const context = await browser.newContext({ viewport: size, deviceScaleFactor: Number(args.scale ?? 1), colorScheme: theme, locale: lang === "de" ? "de-DE" : "en-US" });
    await context.exposeFunction("__bridge", (cmd, a) => bridge.handle(cmd, a));
    await context.addInitScript(tauriInitScript);
    await context.addInitScript(
      ({ theme, lang, now }) => {
        try {
          localStorage.setItem("cactus.theme.v3", theme);
          localStorage.setItem("cactus.lang.v3", lang);
          localStorage.setItem("cactus.ui.v3", JSON.stringify({ sidebarCollapsed: false, streamerMode: false }));
          if (fresh) return;
          const routes = ["alerts", "song-queue", "community", "channel-points", "session-recap", "shoutout", "raid-outgoing", "commercial-break", "stream-info", "clip-replay", "subathon", "goals", "poll-prediction", "fusion-chat", "emote-gigantify", "kofi", "music", "audio", "audio-visualizer"];
          localStorage.setItem("cactus.overlay.pairings.v3", JSON.stringify(routes.map((route) => ({
            instanceId: "demo-instance", overlayId: `demo-${route}`, route, token: `demo-token-${route}`,
            url: `http://127.0.0.1:18455/overlay/${route}?token=demo-token-${route}`, storedAtMs: now,
          }))));
        } catch { /* ignore */ }
      },
      { theme, lang, now: Date.now() },
    );
    await installObs(context);
    await installNetwork(context, { lang, overlaysDir: path.join(root, "src-tauri", "assets", "overlays"), devOrigin });

    for (const name of pageNames) {
      const spec = PAGES[name];
      if (!spec) throw new Error(`unbekannte Seite: ${name}`);
      const page = await context.newPage();
      if (spec.viewport) await page.setViewportSize(spec.viewport);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));
      await page.goto(`${devOrigin}/#${spec.route}`, { waitUntil: "load" });
      await page.waitForTimeout(spec.settleMs ?? 2500);
      if (spec.prepare) await spec.prepare(page, { lang, theme, db });
      const dir = path.join(outDir, lang, theme);
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${name}.png`);
      if (spec.element) await page.locator(spec.element).first().screenshot({ path: file });
      else await page.screenshot({ path: file, fullPage: spec.fullPage ?? false });
      console.log(`${lang}/${theme}/${name}.png${errors.length ? "  pageerrors: " + [...new Set(errors)].join(" | ") : ""}`);
      await page.close();
    }
    if (bridge.unknown.size) console.log("  unbekannte IPC-Befehle:", [...bridge.unknown].map(([k, v]) => `${k}×${v}`).join(", "));
    await context.close();
    db.close();
  }
}
await browser.close();
