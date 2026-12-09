// @vitest-environment jsdom
/**
 * Reine Entscheidungslogik des Navigations-Guards (Welle 13, Briefing md:176).
 *
 * Hier sitzt, was ohne Router und ohne Store prüfbar ist — inklusive der
 * Briefing-Zeile, die ein fehlgeschlagenes Speichern den Guard NICHT lösen lässt.
 * Der Ablauf im echten Router steht in
 * `src/components/layout/unsaved-changes-guard.test.tsx`.
 */

import { describe, expect, it } from "vitest";
import {
  resolveGuardIntent,
  shouldBlockUnsavedNavigation,
} from "@/hooks/use-navigation-guard";

const PATH_A = "/settings/audio";
const PATH_B = "/commands";

function input(dirty: boolean, current = PATH_A, next = PATH_B): { isDirty: boolean; currentPath: string; nextPath: string } {
  return { isDirty: dirty, currentPath: current, nextPath: next };
}

describe("shouldBlockUnsavedNavigation (§06 Navigation)", () => {
  it("blockiert eine Navigation, die von der aktuellen Route wegführt", () => {
    expect(shouldBlockUnsavedNavigation(input(true))).toBe(true);
  });

  it("lässt jede Navigation durch, wenn nichts ungespeichert ist", () => {
    expect(shouldBlockUnsavedNavigation(input(false))).toBe(false);
  });

  it("blockt die Navigation auf dieselbe Adresse nicht — die Seite bleibt dabei gemountet", () => {
    // Klick auf das aktive Sidebar-Ziel / Reload derselben Route: nichts geht
    // verloren, eine Frage wäre Rauschen.
    expect(shouldBlockUnsavedNavigation(input(true, PATH_A, PATH_A))).toBe(false);
  });

  it("unterscheidet Query und Hash, nicht nur den Pfad", () => {
    expect(shouldBlockUnsavedNavigation(input(true, "/commands?tab=a", "/commands?tab=b"))).toBe(true);
    expect(shouldBlockUnsavedNavigation(input(true, "/#ganz-oben", "/#ganz-unten"))).toBe(true);
  });

  it("erlaubt gültige Settings-Direktlinks einschließlich Fokusziel, aber keine ungültigen Abschnitte", () => {
    expect(shouldBlockUnsavedNavigation(input(true, PATH_A, "/settings/tts?focus=tts-settings"))).toBe(false);
    expect(shouldBlockUnsavedNavigation(input(true, PATH_A, "/settings/unbekannt"))).toBe(true);
  });
});

describe("resolveGuardIntent (Briefing md:176)", () => {
  it("Speichern mit bestätigter Persistenz gibt die Navigation frei", () => {
    expect(resolveGuardIntent("save", true)).toBe("proceed");
  });

  it("Speichern OHNE Bestätigung löst den Guard nicht", () => {
    expect(resolveGuardIntent("save", false)).toBe("stay");
  });

  it("Verwerfen gibt frei (der Aufrufer hat den Draft vorher zurückgesetzt)", () => {
    expect(resolveGuardIntent("discard", false)).toBe("proceed");
  });

  it("Abbrechen bleibt immer auf der Seite", () => {
    expect(resolveGuardIntent("cancel", false)).toBe("stay");
    expect(resolveGuardIntent("cancel", true)).toBe("stay");
  });
});
