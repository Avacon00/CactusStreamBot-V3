// @vitest-environment jsdom
/**
 * Button (§08): busy = Label sichtbar + Spinner + aria-busy + deaktiviert
 * (Doppelausführungssperre), ohne busy kein aria-busy.
 */

import { afterEach, describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Button } from "./button";

afterEach(cleanup);

describe("Button busy-Zustand (§08)", () => {
  it("busy deaktiviert, setzt aria-busy und behält das Label", () => {
    render(<Button busy>Speichern</Button>);
    const button = screen.getByRole("button", { name: /Speichern/ });
    expect(button).toBeDisabled();
    expect(button.getAttribute("aria-busy")).toBe("true");
    // Spinner ist ein aria-hidden-SVG — das Label bleibt lesbar (§08).
    expect(button.querySelector("svg[aria-hidden='true']")).not.toBeNull();
  });

  it("ohne busy: kein aria-busy, nicht deaktiviert", () => {
    render(<Button>Speichern</Button>);
    const button = screen.getByRole("button", { name: "Speichern" });
    expect(button).not.toBeDisabled();
    expect(button.getAttribute("aria-busy")).toBeNull();
  });

  it("busy + explizit disabled bleiben deaktiviert (kein Freigabe-Overlay)", () => {
    render(
      <Button busy disabled onClick={() => undefined}>
        Senden
      </Button>,
    );
    expect(screen.getByRole("button", { name: /Senden/ })).toBeDisabled();
  });
});

describe("Button asChild (Befund 16.11.2026)", () => {
  it("rendert einen Link als einziges Kind, ohne Slot-Absturz", () => {
    render(
      <Button asChild variant="outline" size="sm">
        <a href="/overlays">
          <svg aria-hidden="true" />
          Zur Seite
        </a>
      </Button>,
    );
    const link = screen.getByRole("link", { name: /Zur Seite/ });
    expect(link.getAttribute("href")).toBe("/overlays");
    expect(link.className).toContain("inline-flex");
  });
});

describe("Einstellungsseite Song-Wünsche rendert (Regression 16.11.2026)", () => {
  it("stürzt nicht mehr ab", async () => {
    const { vi } = await import("vitest");
    vi.doMock("@/services/database/repositories/settings", () => ({
      settingsRepo: { getAll: vi.fn(async () => ({})), set: vi.fn(), setMany: vi.fn() },
    }));
    const { MemoryRouter } = await import("react-router");
    const { LanguageProvider } = await import("@/i18n/i18n-provider");
    const { SongRequestsSection } = await import("@/pages/settings/sections/song-requests-section");
    expect(() =>
      render(
        <MemoryRouter>
          <LanguageProvider>
            <SongRequestsSection />
          </LanguageProvider>
        </MemoryRouter>,
      ),
    ).not.toThrow();
    vi.doUnmock("@/services/database/repositories/settings");
  });
});
