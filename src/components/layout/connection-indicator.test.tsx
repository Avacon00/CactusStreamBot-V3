// @vitest-environment jsdom
/**
 * ConnectionIndicator (§07/§08): jeder Zustand hat eigenen Text —
 * „nicht konfiguriert“ fällt nie mit „verbunden“ zusammen.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ConnectionState } from "@cactus/contracts";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { ConnectionIndicator } from "./connection-indicator";

afterEach(cleanup);

function renderIndicator(state: ConnectionState): HTMLElement {
  const { container } = render(
    <LanguageProvider>
      <TooltipProvider delayDuration={0}>
        <ConnectionIndicator label="Twitch Chat" state={state} />
      </TooltipProvider>
    </LanguageProvider>,
  );
  return container;
}

const STATES: ConnectionState[] = [
  "not-configured",
  "checking",
  "connected",
  "degraded",
  "reconnecting",
  "error",
  "disconnected",
];

describe("ConnectionIndicator (§07)", () => {
  it("zeigt Label und zustandsabhängigen Text (ohne role=status)", () => {
    const container = renderIndicator("connected");
    // role="status" ist bewusst entfernt (Befund 11.11.): mehrere Indikatoren
    // wären mehrere Live-Regions. Die Textalternative bleibt prüfbar.
    expect(screen.queryByRole("status")).toBeNull();
    expect(container.textContent).toContain("Twitch Chat");
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("jeder Zustand rendert sich — und connected ≠ not-configured im Text", () => {
    const texts = new Map<string, string>();
    for (const state of STATES) {
      const container = renderIndicator(state);
      texts.set(state, container.textContent ?? "");
      cleanup();
    }
    expect(texts.get("connected")).not.toBe(texts.get("not-configured"));
    expect(texts.get("error")).not.toBe(texts.get("checking"));
    // Jede Zustandskombination hat eigene Ausgabe (keine Sammelabstellung).
    const unique = new Set(texts.values());
    expect(unique.size).toBe(STATES.length);
  });
});
