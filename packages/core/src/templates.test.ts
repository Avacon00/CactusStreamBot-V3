import { describe, expect, it } from "vitest";
import { renderTemplate, TEMPLATE_VARS } from "./templates";

describe("renderTemplate (§12: nur bekannte Variablen, begrenzte Ausgabe, keine Code-Ausführung)", () => {
  it("ersetzt bekannte Variablen", () => {
    expect(renderTemplate("Hallo {user}!", { user: "Cactus" })).toBe("Hallo Cactus!");
    expect(renderTemplate("{count}× genutzt", { count: 7 })).toBe("7× genutzt");
  });

  it("unbekannte Platzhalter bleiben literal", () => {
    expect(renderTemplate("Hi {unbekannt}", { user: "x" })).toBe("Hi {unbekannt}");
  });

  it("bekannte Variable ohne Wert bleibt literal", () => {
    expect(renderTemplate("Hi {user}", {})).toBe("Hi {user}");
  });

  it("Single-Pass: injizierte Platzhalter im Wert werden NICHT erneut expandiert", () => {
    const out = renderTemplate("{text}", { text: "{count}", count: 99 } as never);
    expect(out).toBe("{count}");
  });

  it("Ausgabegröße wird begrenzt", () => {
    const out = renderTemplate("{text}", { text: "a".repeat(1000) }, { maxOutputChars: 50 });
    expect(out.length).toBeLessThanOrEqual(50);
    expect(out.endsWith("…")).toBe(true);
  });

  it("TEMPLATE_VARS enthält die kanonische Menge", () => {
    expect(TEMPLATE_VARS).toContain("user");
    expect(TEMPLATE_VARS).toContain("channel");
    expect(TEMPLATE_VARS).toContain("count");
  });

  it("Stream-Variablen {game}/{title}/{viewers} sind Teil der kanonischen Menge", () => {
    // Die drei waren bisher deklariert, aber nie gefüllt (§12/V2 rebuild/06:12
    // "!game → aktuelle Stream-Kategorie"). Der Test hält die Deklaration fest.
    expect(TEMPLATE_VARS).toContain("game");
    expect(TEMPLATE_VARS).toContain("title");
    expect(TEMPLATE_VARS).toContain("viewers");
    expect(
      renderTemplate("{game} · {title} · {viewers}", { game: "Splatterhouse", title: "Nachtlauf", viewers: 128 }),
    ).toBe("Splatterhouse · Nachtlauf · 128");
  });

  it('kein renderbarer Wert lässt den Platzhalter stehen — nie "undefined" im Chat', () => {
    // Ein Aufrufer, der eine optionale Zahl durchreicht (viewerCount: null),
    // darf nicht die Zeichenkette "null"/"undefined"/"NaN" in den Chat schreiben.
    expect(renderTemplate("{viewers}", { viewers: null })).toBe("{viewers}");
    expect(renderTemplate("{viewers}", { viewers: undefined })).toBe("{viewers}");
    expect(renderTemplate("{viewers}", { viewers: Number.NaN })).toBe("{viewers}");
    expect(renderTemplate("{viewers}", { viewers: Number.POSITIVE_INFINITY })).toBe("{viewers}");
    expect(renderTemplate("{game}", {})).toBe("{game}");
    const mixed = renderTemplate("{viewers} {game} {title}", { viewers: null, game: undefined, title: Number.NaN });
    expect(mixed).toBe("{viewers} {game} {title}");
    expect(mixed).not.toMatch(/undefined|null|NaN/);
  });

  it("leere Zeichenkette ist ein echtes Ergebnis und wird eingefügt", () => {
    // "kein Titel gesetzt" ist ein Fakt, kein fehlender Wert — sichtbar, aber
    // nicht als Platzhalter-Rest im Chat.
    expect(renderTemplate("Titel: {title}", { title: "" })).toBe("Titel: ");
  });
});
