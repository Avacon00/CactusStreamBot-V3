import { seedSessionEvents, seedStatistics } from "./seed.mjs";

/** Seiten, die fotografiert werden: Route plus optionale Vorbereitung (Klicks, Scrollen). */
export const PAGES = {
  dashboard: {
    route: "/",
    settleMs: 3500,
    // Die App eröffnet beim Live-Erkennen eine Sitzung; erst danach kommen Beispiel-Ereignisse hinein.
    async prepare(page, { db }) {
      seedSessionEvents(db);
      await page.evaluate(() => { location.hash = "#/commands"; });
      await page.waitForTimeout(400);
      await page.evaluate(() => { location.hash = "#/"; });
      await page.waitForTimeout(1500);
    },
  },
  palette: {
    route: "/commands",
    settleMs: 3000,
    element: "[role=dialog]",
    async prepare(page) {
      await page.keyboard.press("Control+k");
      await page.waitForTimeout(600);
      await page.keyboard.type("e");
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(400);
    },
  },
  stats: {
    route: "/commands",
    settleMs: 3000,
    viewport: { width: 1600, height: 1500 },
    async prepare(page, { db }) {
      seedStatistics(db);
      await page.evaluate(() => { location.hash = "#/stats"; });
      await page.waitForTimeout(2500);
      // Der neueste Eintrag ist die von der App selbst eröffnete Sitzung (ohne Zuschauerdaten): einen Beispiel-Stream wählen.
      await page.locator("#stats-streams ul button").nth(1).click();
      await page.waitForTimeout(800);
    },
  },
  commands: { route: "/commands" },
  actions: { route: "/actions", settleMs: 3000 },
  community: { route: "/community" },
  soundboard: { route: "/soundboard" },
  overlays: { route: "/overlays", settleMs: 3500 },
  "overlays-gallery": {
    route: "/overlays",
    settleMs: 3500,
    element: "[role=dialog]",
    viewport: { width: 1600, height: 1400 }, // hoch genug, damit der ganze Dialog (alle Kacheln) im Bild ist
    async prepare(page) {
      await page.getByRole("button").filter({ hasText: /Ändern|Change/ }).first().click();
      await page.waitForTimeout(2500);
    },
  },
  moderation: {
    route: "/moderation",
    viewport: { width: 1600, height: 1320 },
    async prepare(page) {
      // Filter-Module einklappen, Eskalation aufklappen: so stehen Eskalation und Regelliste nebeneinander im Bild.
      await page.locator("#mod-modules button").first().click().catch(() => {});
      await page.locator("#mod-escalation button").first().click().catch(() => {});
      await page.waitForTimeout(700);
    },
  },
  settings: { route: "/settings/obs" },
  // Erster Start: nur mit `--fresh true` sinnvoll (leere Datenbank, der Assistent erscheint von selbst).
  wizard: { route: "/", settleMs: 3500, viewport: { width: 1280, height: 480 } },
  "wizard-platforms": {
    route: "/",
    settleMs: 3500,
    viewport: { width: 1280, height: 760 },
    async prepare(page) {
      // Willkommen -> Sicherheit (ohne App-Passwort fortfahren) -> Plattformen
      await page.getByRole("button", { name: /Jetzt starten|Let's start/i }).first().click();
      await page.waitForTimeout(900);
      await page.getByRole("checkbox").first().click().catch(() => {});
      await page.getByRole("button", { name: /Ohne App-Sicherheit|Continue without app security|without app/i }).first().click();
      await page.waitForTimeout(1500);
    },
  },
};
