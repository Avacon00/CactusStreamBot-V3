import { describe, expect, it } from "vitest";
import {
  ALERT_KINDS,
  alertTier,
  alertTierLabel,
  DEFAULT_ALERT_TYPE_CONFIG,
  resolveAlertTypeConfig,
  mediaFileName,
  parseAlertsConfig,
  parseAlertAccent,
  parseAlertTypeConfig,
  renderAlertTemplate,
} from "./alerts";

describe("Alert-Einstellungen", () => {
  it("fehlende Arten bekommen den Standard, Werte werden begrenzt", () => {
    const config = parseAlertsConfig({ follow: { enabled: false, volume: 250, durationMs: 100, template: "x" } });
    expect(Object.keys(config)).toEqual([...ALERT_KINDS]);
    expect(config.follow).toMatchObject({ enabled: false, volume: 100, durationMs: 2000, template: "x" });
    expect(config.raid).toEqual(DEFAULT_ALERT_TYPE_CONFIG);
    expect(parseAlertTypeConfig("kaputt")).toEqual(DEFAULT_ALERT_TYPE_CONFIG);
  });

  it("Akzentfarbe: Voreinstellung oder lesbares Hex, sonst Theme-Farbe", () => {
    expect(DEFAULT_ALERT_TYPE_CONFIG.accent).toBe("");
    expect(parseAlertAccent("lila")).toBe("lila");
    expect(parseAlertAccent(" #FCD34D ")).toBe("#fcd34d");
    expect(parseAlertAccent("#fff")).toBe("#fff");
    expect(parseAlertAccent("#101010")).toBe(""); // zu dunkel
    expect(parseAlertAccent("rot")).toBe("");
    expect(parseAlertAccent("url(javascript:alert(1))")).toBe("");
    expect(parseAlertAccent(42)).toBe("");
    expect(parseAlertTypeConfig({ accent: "blau" }).accent).toBe("blau");
    expect(parseAlertTypeConfig({ accent: "#000000" }).accent).toBe("");
  });

  it("Vorlagen ersetzen nur gelieferte Werte und erfinden nichts", () => {
    expect(renderAlertTemplate("{user} ist seit {months} Monaten dabei", { user: "Kaktus", months: 7 }))
      .toBe("Kaktus ist seit 7 Monaten dabei");
    expect(renderAlertTemplate("{user} {unbekannt}!", { user: "Kaktus" })).toBe("Kaktus !");
  });

  it("nur Import-Dateinamen <uuid>.<endung> gehen an den Gateway", () => {
    const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(mediaFileName(`/home/x/.local/share/app/media/${id}.mp3`)).toBe(`${id}.mp3`);
    expect(mediaFileName(`C:\\Users\\x\\media\\${id}.gif`)).toBe(`${id}.gif`);
    expect(mediaFileName("/home/x/Musik/alert.mp3")).toBeNull();
    expect(mediaFileName("")).toBeNull();
  });
});

describe("Darstellung und Abo-Stufen", () => {
  it("alte Einstellungen bleiben gültig: „videoOnly“ wird zu „Nur Datei“", () => {
    expect(parseAlertTypeConfig({ videoOnly: true, videoPath: "/m/a.webm" }).layout).toBe("media-only");
    expect(parseAlertTypeConfig({ videoOnly: true }).layout).toBe("card");
    expect(parseAlertTypeConfig({ layout: "media-text", videoOnly: true, videoPath: "/m/a.webm" }).layout).toBe("media-text");
    expect(parseAlertTypeConfig({ layout: "quatsch" }).layout).toBe("card");
    expect(parseAlertTypeConfig({ template: "x" })).not.toHaveProperty("tiers");
  });

  it("liest nur bekannte Stufen und begrenzt ihre Werte", () => {
    const config = parseAlertTypeConfig({ tiers: { "2000": { volume: 500, layout: "media-only" }, "9000": {}, "3000": "kaputt" } });
    expect(Object.keys(config.tiers ?? {})).toEqual(["2000"]);
    expect(config.tiers?.["2000"]).toMatchObject({ volume: 100, layout: "media-only" });
    expect(config.tiers?.["2000"]).not.toHaveProperty("enabled");
  });

  it("wählt die Stufe des Ereignisses, sonst die Einstellung der Art", () => {
    const config = parseAlertTypeConfig({ enabled: false, template: "alle", tiers: { "1000": { template: "eins" } } });
    expect(resolveAlertTypeConfig(config, "1000")).toMatchObject({ template: "eins", enabled: false });
    expect(resolveAlertTypeConfig(config, "Prime").template).toBe("eins");
    expect(resolveAlertTypeConfig(config, "2000").template).toBe("alle");
    expect(resolveAlertTypeConfig(config, undefined).template).toBe("alle");
  });

  it("zeigt Stufen als 1 bis 3, Prime zählt als 1", () => {
    expect(["1000", "2000", "3000", "Prime"].map(alertTierLabel)).toEqual(["1", "2", "3", "1"]);
    expect(alertTierLabel("4000")).toBe("4000");
    expect(alertTier(3000)).toBeNull();
  });
});
