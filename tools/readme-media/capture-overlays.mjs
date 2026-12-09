/**
 * Fotografiert die Overlays mit den eingebauten Beispieldaten (`#design-preview`) in allen Themes,
 * mit transparentem Hintergrund. Danach setzt `compose-overlays.sh` die Collagen zusammen.
 *
 *   node capture-overlays.mjs --out /tmp/overlays
 */

import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./browser.mjs";
import { installNetwork } from "./lib/network.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const out = path.resolve(process.argv[process.argv.indexOf("--out") + 1] ?? "/tmp/overlays");

const THEMES = ["cactus-neon", "cactus-soft", "cactus-retro", "cactus-glass", "cactus-minimal", "cactus-broadcast", "cactus-seasonal"];
const ROUTES = {
  alerts: [800, 250],
  "poll-prediction": [520, 360],
  goals: [600, 280],
  "fusion-chat": [420, 650],
  "song-queue": [520, 320],
  subathon: [480, 260],
  shoutout: [640, 260],
  "session-recap": [700, 420],
};

const browser = await launchBrowser();
const context = await browser.newContext({ deviceScaleFactor: 2 });
await installNetwork(context, { lang: "en", overlaysDir: path.join(root, "src-tauri", "assets", "overlays"), devOrigin: "http://localhost:1420" });
mkdirSync(out, { recursive: true });

async function shoot(route, theme, size, extra = "") {
  const page = await context.newPage();
  await page.setViewportSize({ width: size[0], height: size[1] });
  const themeParam = theme ? `&theme=${theme}` : "";
  await page.goto(`http://127.0.0.1:18455/overlay/${route}?token=demo${themeParam}${extra}#design-preview`, { waitUntil: "load" });
  await page.waitForTimeout(1800);
  await page.screenshot({ path: path.join(out, `${route}--${theme ?? "cactus-neon"}.png`), omitBackground: true });
  await page.close();
}

for (const theme of THEMES) await shoot("alerts", theme, ROUTES.alerts);
for (const [route, size] of Object.entries(ROUTES)) if (route !== "alerts") await shoot(route, null, size);
console.log("fertig:", out);
await browser.close();
