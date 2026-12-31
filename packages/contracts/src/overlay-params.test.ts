/**
 * Overlay-Parameter-Vertrag (§15, BigPrompt §3.1): Wertebereiche, Defaults und
 * die SICHTBARE Verwerfung ungültiger Eingaben.
 *
 * Der Prüfgegenstand ist nicht "der Parser läuft", sondern der Vertrag:
 * - gültige Werte werden kanonisch übernommen,
 * - fehlende Werte ergeben exakt den Default (bestehende OBS-Quellen dürfen
 *   sich ohne Parameter nicht verändern),
 * - ungültige Werte stehen mit Grund UND Ersatzwert in `issues` — ein stiller
 *   Rückfall wäre genau der Fehler, den §06 verbietet.
 */

import { describe, expect, it } from "vitest";
import {
  DEFAULT_OVERLAY_DURATION_MS,
  DEFAULT_OVERLAY_POSITION,
  DEFAULT_OVERLAY_SCALE,
  DEFAULT_OVERLAY_THEME,
  OVERLAY_ACCENTS,
  OVERLAY_ACCENT_HEX,
  OVERLAY_ACCENT_MIN_LUMINANCE,
  OVERLAY_DURATION_MAX_MS,
  OVERLAY_DURATION_MIN_MS,
  OVERLAY_POSITIONS,
  OVERLAY_ROUTE_PARAMS,
  OVERLAY_SCALE_MAX,
  OVERLAY_SCALE_MIN,
  OVERLAY_THEMES,
  effectiveOverlayParams,
  hexLuminance,
  overlayParamKeys,
  resolveAccentHex,
  validateOverlayParams,
} from "./overlay-params";

describe("Routen-Spec — alle visuellen Overlays akzeptieren Parameter", () => {
  it("alle 17 visuellen Routen haben den Kern + season (plus mode bei 3 Listen/Grids)", () => {
    const standardRoutes = [
      "channel-points", "shoutout", "raid-outgoing", "commercial-break",
      "stream-info", "clip-replay", "subathon", "goals", "poll-prediction",
      "fusion-chat", "audio-visualizer", "emote-gigantify", "kofi",
    ] as const;
    for (const route of standardRoutes) {
      expect(overlayParamKeys(route), route).toEqual(["theme", "duration", "scale", "position", "accent", "season"]);
    }
    // Alerts: Standard + Ton an/aus (Redesign v3, Etappe 4)
    expect(overlayParamKeys("alerts")).toEqual(["theme", "duration", "scale", "position", "accent", "season", "sound"]);
    expect(overlayParamKeys("song-queue")).toEqual([
      "theme", "duration", "scale", "position", "accent", "season", "mode",
    ]);
    expect(overlayParamKeys("community")).toContain("mode");
    expect(overlayParamKeys("session-recap")).toContain("mode");
  });

  it("die reine Audio-Ausgabe bleibt ohne Layout-Spec", () => {
    expect(OVERLAY_ROUTE_PARAMS.audio).toBeUndefined();
    expect(overlayParamKeys("audio")).toEqual([]);
  });

  it("mode-Werte sind je Route verschieden — kein Einheits-Enum", () => {
    const modes = (route: "song-queue" | "community" | "session-recap"): readonly string[] =>
      OVERLAY_ROUTE_PARAMS[route]?.mode?.values ?? [];
    expect(modes("song-queue")).toEqual(["full", "current-only"]);
    expect(modes("community")).toEqual(["feed", "compact"]);
    expect(modes("session-recap")).toEqual(["grid", "list"]);
  });
});

describe("gültige Werte", () => {
  it("übernimmt alle Kernparameter unverändert und ohne Beanstandung", () => {
    const result = validateOverlayParams("alerts", {
      theme: "cactus-retro",
      duration: 12000,
      scale: 1.25,
      position: "bottom-left",
      accent: "gelb",
      season: "winter",
    });
    expect(result.issues).toEqual([]);
    expect(result.accepted).toEqual({
      theme: "cactus-retro",
      duration: "12000",
      scale: "1.25",
      position: "bottom-left",
      accent: "gelb",
      season: "winter",
    });
  });

  it("akzeptiert jedes Theme, jede Position und jedes Akzent-Preset", () => {
    for (const theme of OVERLAY_THEMES) {
      expect(validateOverlayParams("alerts", { theme }).issues).toEqual([]);
    }
    for (const position of OVERLAY_POSITIONS) {
      expect(validateOverlayParams("alerts", { position }).issues).toEqual([]);
    }
    for (const accent of OVERLAY_ACCENTS) {
      expect(validateOverlayParams("alerts", { accent }).issues).toEqual([]);
    }
  });

  it("Grenzwerte sind eingeschlossen (min/max gehören dazu)", () => {
    for (const duration of [OVERLAY_DURATION_MIN_MS, OVERLAY_DURATION_MAX_MS]) {
      expect(validateOverlayParams("alerts", { duration }).accepted.duration).toBe(String(duration));
    }
    for (const scale of [OVERLAY_SCALE_MIN, OVERLAY_SCALE_MAX]) {
      expect(validateOverlayParams("alerts", { scale }).accepted.scale).toBe(String(scale));
    }
  });

  it("kanonisiert Zahlen und Randweißraum", () => {
    expect(validateOverlayParams("alerts", { scale: " 1.50 " }).accepted.scale).toBe("1.5");
    expect(validateOverlayParams("alerts", { duration: "+8000" }).accepted.duration).toBe("8000");
  });

  it("freie Hexfarbe wird akzeptiert, wenn sie lesbar ist", () => {
    expect(validateOverlayParams("alerts", { accent: "#ABCDEF" }).accepted.accent).toBe("#abcdef");
    expect(validateOverlayParams("alerts", { accent: "#fff" }).accepted.accent).toBe("#fff");
  });
});

describe("fehlende Werte → Default, keine Beanstandung", () => {
  it("leere Optionen ergeben exakt die Defaults", () => {
    expect(effectiveOverlayParams("alerts", {})).toEqual({
      theme: DEFAULT_OVERLAY_THEME,
      duration: String(DEFAULT_OVERLAY_DURATION_MS),
      scale: String(DEFAULT_OVERLAY_SCALE),
      position: DEFAULT_OVERLAY_POSITION,
      accent: "mint",
      season: "spring",
      sound: "on",
    });
  });

  it("undefined zählt als nicht gesetzt (kein Issue)", () => {
    const result = validateOverlayParams("alerts", { theme: undefined, scale: undefined });
    expect(result.issues).toEqual([]);
    expect(result.accepted).toEqual({});
  });

  it("Defaults bleiben auch bei teilweise gesetzten Optionen erhalten", () => {
    const effective = effectiveOverlayParams("song-queue", { theme: "cactus-soft" });
    expect(effective.theme).toBe("cactus-soft");
    expect(effective.mode).toBe("full");
    expect(effective.duration).toBe("8000");
  });
});

describe("ungültige Werte → sichtbarer Rückfall mit Grund", () => {
  it("unbekannter Parameter wird benannt, nicht geschluckt", () => {
    const result = validateOverlayParams("alerts", { speed: "60" });
    expect(result.accepted).toEqual({});
    expect(result.issues).toEqual([{ key: "speed", value: "60", reason: "unknown-param", fallback: "" }]);
  });

  it("token ist kein Darstellungsparameter und wird verworfen", () => {
    const result = validateOverlayParams("alerts", { token: "geheim" });
    expect(result.accepted.token).toBeUndefined();
    expect(result.issues[0]?.reason).toBe("unknown-param");
  });

  it("Enum außerhalb der Liste meldet not-in-list mit Ersatzwert", () => {
    expect(validateOverlayParams("alerts", { theme: "macos" }).issues).toEqual([
      { key: "theme", value: "macos", reason: "not-in-list", fallback: "cactus-neon" },
    ]);
    // Routenspezifisch: "compact" gilt nur auf community, nicht auf song-queue.
    expect(validateOverlayParams("song-queue", { mode: "compact" }).issues[0]?.reason).toBe("not-in-list");
  });

  it("Zahlen außerhalb der Grenzen melden out-of-range", () => {
    expect(validateOverlayParams("alerts", { duration: 999 }).issues[0]).toMatchObject({
      reason: "out-of-range", fallback: "8000",
    });
    expect(validateOverlayParams("alerts", { duration: 60001 }).issues[0]?.reason).toBe("out-of-range");
    expect(validateOverlayParams("alerts", { scale: 0.49 }).issues[0]?.reason).toBe("out-of-range");
    expect(validateOverlayParams("alerts", { scale: 2.51 }).issues[0]?.reason).toBe("out-of-range");
  });

  it("keine Zahl meldet not-a-number — auch Schreibweisen, die Number() schluckt", () => {
    for (const bad of ["8s", "abc", "1e4", "0x10", "Infinity", "", "1,5"]) {
      const issue = validateOverlayParams("alerts", { duration: bad }).issues[0];
      expect(issue?.reason, `duration=${JSON.stringify(bad)}`).toBe("not-a-number");
    }
    // Dezimalbruch ist für eine int-Dauer keine ganze Zahl.
    expect(validateOverlayParams("alerts", { duration: "8000.5" }).issues[0]?.reason).toBe("not-a-number");
    // Für scale (float) ist ein Dezimalbruch dagegen gültig.
    expect(validateOverlayParams("alerts", { scale: "1.5" }).issues).toEqual([]);
  });

  it("negative Dauer und Skalierung fallen zurück", () => {
    expect(validateOverlayParams("alerts", { duration: -1 }).issues[0]?.reason).toBe("out-of-range");
    expect(validateOverlayParams("alerts", { scale: -1 }).issues[0]?.reason).toBe("out-of-range");
  });

  it("Formfehler bei Farbe meldet bad-color, zu dunkle Farbe too-dark", () => {
    expect(validateOverlayParams("alerts", { accent: "rot" }).issues[0]?.reason).toBe("bad-color");
    expect(validateOverlayParams("alerts", { accent: "#12345" }).issues[0]?.reason).toBe("bad-color");
    expect(validateOverlayParams("alerts", { accent: "red; background:url(x)" }).issues[0]?.reason).toBe("bad-color");
    expect(validateOverlayParams("alerts", { accent: "#000000" }).issues[0]).toMatchObject({
      reason: "too-dark", fallback: "mint",
    });
    expect(validateOverlayParams("alerts", { accent: "#101010" }).issues[0]?.reason).toBe("too-dark");
  });

  it("ein ungültiger Wert reißt die gültigen nicht mit", () => {
    const result = validateOverlayParams("alerts", { theme: "cactus-soft", scale: 99 });
    expect(result.accepted).toEqual({ theme: "cactus-soft" });
    expect(result.issues).toHaveLength(1);
    expect(effectiveOverlayParams("alerts", { theme: "cactus-soft", scale: 99 }).scale).toBe("1");
  });
});

describe("Lesbarkeit des Akzents (§09)", () => {
  it("jedes Preset liegt über der Leuchtdichte-Grenze", () => {
    for (const accent of OVERLAY_ACCENTS) {
      const luminance = hexLuminance(OVERLAY_ACCENT_HEX[accent]);
      expect(luminance, accent).not.toBeNull();
      expect(luminance as number, accent).toBeGreaterThanOrEqual(OVERLAY_ACCENT_MIN_LUMINANCE);
    }
  });

  it("die Grenze sichert 4.5:1 auf der hellsten Kartenfläche aller Themes", () => {
    // Hellste Fläche ist das opake cactus-soft #16141e mit L = 0.00765
    // (der transparente Default liegt über dunklem Bild bei L = 0.00331).
    const brightestSurface = hexLuminance("#16141e") as number;
    const ratio = (OVERLAY_ACCENT_MIN_LUMINANCE + 0.05) / (brightestSurface + 0.05);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  it("resolveAccentHex löst Presets auf und lehnt Unlesbares ab", () => {
    expect(resolveAccentHex("mint")).toBe("#5eead4");
    expect(resolveAccentHex("#ffffff")).toBe("#ffffff");
    expect(resolveAccentHex("#000")).toBeNull();
    expect(resolveAccentHex("kein-wert")).toBeNull();
  });

  it("hexLuminance kennt die Referenzwerte Weiß/Schwarz und Kurzschreibweise", () => {
    expect(hexLuminance("#ffffff")).toBeCloseTo(1, 6);
    expect(hexLuminance("#000000")).toBeCloseTo(0, 6);
    expect(hexLuminance("#fff")).toBeCloseTo(1, 6);
    expect(hexLuminance("ffffff")).toBeNull();
  });
});
it("rejects long malformed decimals without changing valid scale syntax", () => {
  const bad = "1".repeat(50000) + "x";
  expect(validateOverlayParams("alerts", { scale: bad }).issues[0]?.reason).toBe("not-a-number");
  expect(validateOverlayParams("alerts", { scale: "1." }).accepted.scale).toBe("1");
});
