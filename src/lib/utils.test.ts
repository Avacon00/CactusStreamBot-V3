import { describe, expect, it } from "vitest";
import { cn } from "./utils";

describe("cn", () => {
  it("behält flex-col zusammen mit flex-1", () => {
    expect(cn("flex flex-col gap-1.5", "min-w-[220px] flex-1")).toBe("flex flex-col gap-1.5 min-w-[220px] flex-1");
  });

  it("löst Richtungs-Konflikte zwischen flex-row und flex-col per last-wins", () => {
    expect(cn("flex-row", "flex-col")).toBe("flex-col");
  });

  it("behält border-Seite zusammen mit border-Farbe", () => {
    expect(cn("border-r border-sidebar-border")).toBe("border-r border-sidebar-border");
  });

  it("behält border-Breite beim Überschreiben der border-Farbe", () => {
    expect(cn("border-2 border-border", "border-primary")).toBe("border-2 border-primary");
  });

  it("behält Schriftfamilie zusammen mit Schriftgewicht", () => {
    expect(cn("font-mono font-semibold")).toBe("font-mono font-semibold");
  });

  it("behält text-primary-foreground zusammen mit text-label", () => {
    expect(cn("bg-primary text-primary-foreground", "h-8 px-3 text-label")).toBe(
      "bg-primary text-primary-foreground h-8 px-3 text-label",
    );
  });
});

describe("cn – Abstände je Achse", () => {
  it("behält gap-x und gap-y nebeneinander, gap-x überschreibt nur gap-x", () => {
    expect(cn("flex gap-x-6 gap-y-4")).toBe("flex gap-x-6 gap-y-4");
    expect(cn("gap-x-6 gap-y-4", "gap-x-2")).toBe("gap-x-2 gap-y-4");
  });
});

describe("cn – Schriftgrößen vs. Farben", () => {
  it("behält Farbe und beliebige Größe nebeneinander", () => {
    expect(cn("bg-primary text-primary-foreground", "text-[length:0.9375rem]")).toBe("bg-primary text-primary-foreground text-[length:0.9375rem]");
    expect(cn("text-muted-foreground text-[13px] text-meta")).toBe("text-muted-foreground text-meta");
  });
});
