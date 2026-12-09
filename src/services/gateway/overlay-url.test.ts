// @vitest-environment jsdom
/**
 * Overlay-URL-Bau (§15, BigPrompt §3.1).
 *
 * Prüfgegenstand ist die ZUSAMMENSETZUNG, nicht der Parser (der hat eigene
 * Tests in @cactus/contracts):
 * - Nur erlaubte, gültige Parameter landen in der URL; alles andere wird
 *   verworfen und als Issue benannt.
 * - Defaults werden NICHT angehängt: eine URL ohne Optionen ist byte-identisch
 *   zur bisherigen Pairing-URL aus Rust (`…/overlay/<route>?token=<token>`).
 *   Sonst würde jede bestehende OBS-Quelle als "abgelaufen" gelten.
 * - Das Token kommt ausschließlich aus dem Pairing; ein `token` in den
 *   Optionen kann es weder ersetzen noch ein zweites anhängen.
 */

import { describe, expect, it } from "vitest";
import { REMOTE_ROUTE } from "@cactus/contracts";
import { buildOverlayQuery, buildOverlayUrl, overlayPath, readOverlayOptions, withSourceHost } from "./overlay-url";

const BASE = "http://127.0.0.1:18455";
const TOKEN = "tok-abc123";

describe("buildOverlayUrl — Grundform", () => {
  it("ohne Optionen exakt die bisherige Pairing-URL (kein Default-Anhang)", () => {
    const result = buildOverlayUrl(BASE, "alerts", TOKEN);
    expect(result.url).toBe(`${BASE}/overlay/alerts?token=${TOKEN}`);
    expect(result.applied).toEqual({});
    expect(result.issues).toEqual([]);
  });

  it("explizit gesetzte Defaults erzeugen keine Parameter — außer dem Akzent", () => {
    const result = buildOverlayUrl(BASE, "alerts", TOKEN, {
      theme: "cactus-neon", duration: 8000, scale: 1, position: "center", season: "spring",
    });
    expect(result.url).toBe(`${BASE}/overlay/alerts?token=${TOKEN}`);
  });

  it("ein ausdrücklich gewählter Akzent bleibt auch als Standardwert in der URL (sonst gilt die Theme-Farbe)", () => {
    const chosen = buildOverlayUrl(BASE, "alerts", TOKEN, { theme: "cactus-soft", accent: "mint" });
    expect(chosen.url).toBe(`${BASE}/overlay/alerts?token=${TOKEN}&theme=cactus-soft&accent=mint`);
    const none = buildOverlayUrl(BASE, "alerts", TOKEN, { theme: "cactus-soft" });
    expect(none.url).toBe(`${BASE}/overlay/alerts?token=${TOKEN}&theme=cactus-soft`);
  });

  it("remote nutzt /remote statt /overlay/remote", () => {
    expect(overlayPath(REMOTE_ROUTE)).toBe("/remote");
    expect(buildOverlayUrl(BASE, REMOTE_ROUTE, TOKEN).url).toBe(`${BASE}/remote?token=${TOKEN}`);
  });

  it(" trailing slash der Basis-URL erzeugt keinen Doppel-Slash", () => {
    expect(buildOverlayUrl(`${BASE}/`, "alerts", TOKEN).url).toBe(`${BASE}/overlay/alerts?token=${TOKEN}`);
  });

  it("ohne Basis-URL oder ohne Token wird geworfen statt halb gebaut", () => {
    expect(() => buildOverlayUrl("", "alerts", TOKEN)).toThrow(/base URL/);
    expect(() => buildOverlayUrl(BASE, "alerts", "")).toThrow(/pairing token/);
  });
});

describe("buildOverlayUrl — nur erlaubte Parameter", () => {
  it("hängt gültige Nicht-Default-Werte in Spec-Reihenfolge an", () => {
    const result = buildOverlayUrl(BASE, "song-queue", TOKEN, {
      mode: "current-only", accent: "rosa", theme: "cactus-soft", scale: 1.5,
    });
    const url = new URL(result.url);
    expect([...url.searchParams.keys()]).toEqual(["token", "theme", "scale", "accent", "mode"]);
    expect(url.searchParams.get("theme")).toBe("cactus-soft");
    expect(url.searchParams.get("mode")).toBe("current-only");
    expect(result.issues).toEqual([]);
  });

  it("Reihenfolge der Eingabe ändert die URL nicht (deterministisch)", () => {
    const a = buildOverlayUrl(BASE, "alerts", TOKEN, { theme: "cactus-retro", scale: 2 }).url;
    const b = buildOverlayUrl(BASE, "alerts", TOKEN, { scale: 2, theme: "cactus-retro" }).url;
    expect(a).toBe(b);
  });

  it("wirft Ungültiges ab und benennt es — die URL bleibt brauchbar", () => {
    const result = buildOverlayUrl(BASE, "alerts", TOKEN, { theme: "macos", scale: 99, speed: "60" });
    expect(result.url).toBe(`${BASE}/overlay/alerts?token=${TOKEN}`);
    expect(result.issues.map((i) => [i.key, i.reason])).toEqual([
      ["theme", "not-in-list"],
      ["scale", "out-of-range"],
      ["speed", "unknown-param"],
    ]);
  });

  it("routenfremde Parameter landen nicht in der URL", () => {
    // `mode` existiert auf alerts nicht, `compact` nicht auf song-queue.
    const alerts = buildOverlayUrl(BASE, "alerts", TOKEN, { mode: "compact" });
    expect(alerts.url).not.toContain("mode=");
    expect(alerts.issues[0]?.reason).toBe("unknown-param");
    const queue = buildOverlayUrl(BASE, "song-queue", TOKEN, { mode: "compact" });
    expect(queue.url).not.toContain("mode=");
    expect(queue.issues[0]?.reason).toBe("not-in-list");
  });

  it("nicht-visuelle Headless-Routen (audio) bekommen gar keine Parameter", () => {
    const result = buildOverlayUrl(BASE, "audio", TOKEN, { theme: "cactus-soft" });
    expect(result.url).toBe(`${BASE}/overlay/audio?token=${TOKEN}`);
    expect(result.issues[0]).toMatchObject({ key: "theme", reason: "unknown-param" });
  });

  it("remote akzeptiert keine Darstellungsparameter", () => {
    const result = buildOverlayUrl(BASE, REMOTE_ROUTE, TOKEN, { theme: "cactus-soft" });
    expect(result.url).toBe(`${BASE}/remote?token=${TOKEN}`);
    expect(result.issues[0]?.reason).toBe("unknown-param");
  });
});

describe("Token-Hoheit", () => {
  it("ein token in den Optionen ersetzt den Pairing-Token NICHT", () => {
    const result = buildOverlayUrl(BASE, "alerts", TOKEN, { token: "angreifer", theme: "cactus-soft" });
    const url = new URL(result.url);
    expect(url.searchParams.getAll("token")).toEqual([TOKEN]);
    expect(result.issues.some((i) => i.key === "token" && i.reason === "unknown-param")).toBe(true);
  });

  it("Sonderzeichen im Token werden kodiert, nicht roh eingesetzt", () => {
    const url = new URL(buildOverlayUrl(BASE, "alerts", "a b&c=d").url);
    expect(url.searchParams.get("token")).toBe("a b&c=d");
  });
});

describe("buildOverlayQuery / readOverlayOptions", () => {
  it("buildOverlayQuery liefert nur die Abweichungen vom Default", () => {
    expect(buildOverlayQuery("alerts", { theme: "cactus-neon", scale: 1.25 })).toEqual({ scale: "1.25" });
  });

  it("readOverlayOptions gibt die Optionen zurück — aber NIE den Token", () => {
    const { url } = buildOverlayUrl(BASE, "community", TOKEN, { mode: "compact", accent: "blau" });
    const options = readOverlayOptions(url);
    expect(options).toEqual({ mode: "compact", accent: "blau" });
    expect(options.token).toBeUndefined();
  });

  it("unlesbare URL ergibt leere Optionen statt eines Wurfs", () => {
    expect(readOverlayOptions("kein url")).toEqual({});
  });

  it("Roundtrip: gebaute URL → gelesene Optionen → gleiche URL", () => {
    const first = buildOverlayUrl(BASE, "session-recap", TOKEN, { mode: "list", theme: "cactus-seasonal", season: "autumn" });
    const second = buildOverlayUrl(BASE, "session-recap", TOKEN, readOverlayOptions(first.url));
    expect(second.url).toBe(first.url);
    expect(second.issues).toEqual([]);
  });
});
describe("Musikquelle über localhost (YouTube-Fehler 150 bei 127.0.0.1)", () => {
  it("nutzt für music localhost, für alle anderen Routen weiter 127.0.0.1", () => {
    expect(buildOverlayUrl(BASE, "music", TOKEN).url).toBe(`http://localhost:18455/overlay/music?token=${TOKEN}`);
    expect(buildOverlayUrl(BASE, "audio", TOKEN).url).toBe(`${BASE}/overlay/audio?token=${TOKEN}`);
  });

  it("schreibt nur den Hostnamen um und ist wiederholbar", () => {
    const url = withSourceHost("music", `${BASE}/overlay/music?token=a`);
    expect(url).toBe("http://localhost:18455/overlay/music?token=a");
    expect(withSourceHost("music", url)).toBe(url);
  });
});
