// @vitest-environment jsdom
/**
 * EmptyState (§08): erklärt Ursache + nächste Aktion — Titel, optionale
 * Beschreibung und Action-Node werden gerendert; das Icon ist Dekoration
 * (aria-hidden).
 */

import { afterEach, describe, expect, it } from "vitest";
import { Inbox } from "lucide-react";
import { cleanup, render, screen } from "@testing-library/react";
import { EmptyState } from "./empty-state";

afterEach(cleanup);

describe("EmptyState (§08)", () => {
  it("rendert Titel, Beschreibung und Action", () => {
    render(
      <EmptyState
        icon={Inbox}
        title="Keine Befehle"
        description="Lege deinen ersten Befehl an."
        action={<button type="button">Befehl anlegen</button>}
      />,
    );
    expect(screen.getByText("Keine Befehle")).toBeTruthy();
    expect(screen.getByText("Lege deinen ersten Befehl an.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Befehl anlegen" })).toBeTruthy();
  });

  it("ohne Beschreibung/Action: nur Titel, Icon bleibt aria-hidden", () => {
    const { container } = render(<EmptyState icon={Inbox} title="Leer" compact />);
    expect(screen.getByText("Leer")).toBeTruthy();
    expect(container.querySelectorAll("p").length).toBe(1);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
  });
});
