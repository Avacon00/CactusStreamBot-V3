import { chromium } from "playwright";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** Chromium starten: `CHROMIUM_PATH` hat Vorrang, sonst der neueste Chromium aus dem Playwright-Cache. */
export async function launchBrowser() {
  const explicit = process.env.CHROMIUM_PATH;
  if (explicit) return chromium.launch({ executablePath: explicit });
  try {
    return await chromium.launch();
  } catch {
    const cache = path.join(homedir(), ".cache", "ms-playwright");
    const dirs = existsSync(cache) ? readdirSync(cache).filter((d) => d.startsWith("chromium-")).sort().reverse() : [];
    for (const dir of dirs) {
      const exe = path.join(cache, dir, "chrome-linux64", "chrome");
      if (existsSync(exe)) return chromium.launch({ executablePath: exe });
    }
    throw new Error("Kein Chromium gefunden. `npx playwright install chromium` oder CHROMIUM_PATH setzen.");
  }
}
