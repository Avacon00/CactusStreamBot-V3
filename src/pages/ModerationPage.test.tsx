// @vitest-environment jsdom
/**
 * Moderationsregeln speichern/löschen müssen den Regel-Cache der Chat-Laufzeit
 * entwerten (Befund 13.11.: invalidateRulesCache hatte keinen Produktiv-Aufrufer
 * — jede Regeländerung wirkte bis zu 10 Sekunden nicht, und ein vorheriger
 * Lesefehler blieb als Negativ-Cache stehen).
 *
 * Die Seite ist der einzige Schreibpfad für settings["moderation.rules"]
 * (moderationService.saveRules; der Cloud-Pull ignoriert Regeln bewusst).
 * Geprüft wird: Cache-Invalidierung genau dann, wenn die DB bestätigt hat —
 * und NICHT im Ablehnungsfall (§06: nichts behaupten, was nicht geschah).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { ModRule } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { moderationService, invalidateRulesCache } = vi.hoisted(() => ({
  moderationService: {
    loadRules: vi.fn(),
    listLog: vi.fn(),
    saveRules: vi.fn(),
    testRules: vi.fn(),
    recordAction: vi.fn(),
    loadEscalation: vi.fn(),
    saveEscalation: vi.fn(),
    loadLinkPermitSeconds: vi.fn(),
    saveLinkPermitSeconds: vi.fn(),
  },
  invalidateRulesCache: vi.fn(),
}));

vi.mock("@/services/moderation", () => ({ moderationService }));
vi.mock("@/services/moderation/gate", () => ({ invalidateRulesCache }));

import ModerationPage from "@/pages/ModerationPage";

const CAPS_RULE: ModRule = {
  id: "rule-1",
  kind: "caps",
  enabled: false,
  params: { maxCapsPercent: 70, maxConsecutiveCaps: 15, minTextLength: 20 },
  action: "delete",
};

function show() {
  return render(
    <LanguageProvider>
      <MemoryRouter>
        <ModerationPage />
      </MemoryRouter>
    </LanguageProvider>,
  );
}

const ruleSwitch = () => screen.getByRole("switch", { name: "Aktiviert: GROSSBUCHSTABEN" });

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  vi.resetAllMocks();
  moderationService.loadRules.mockResolvedValue([{ ...CAPS_RULE }]);
  moderationService.listLog.mockResolvedValue([]);
  moderationService.saveRules.mockResolvedValue(true);
  moderationService.loadEscalation.mockResolvedValue({ enabled: false, resetMinutes: 30, steps: [{ action: "delete" }] });
  moderationService.loadLinkPermitSeconds.mockResolvedValue(60);
});

afterEach(() => {
  cleanup();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("Regeländerungen entwerten den Regel-Cache der Chat-Laufzeit", () => {
  it("Schalter auf EIN: nach bestätigtem Speichern wird der Cache verworfen", async () => {
    show();
    await waitFor(() => expect(ruleSwitch()).toBeInTheDocument());
    expect(invalidateRulesCache).not.toHaveBeenCalled();

    await userEvent.click(ruleSwitch());

    await waitFor(() => expect(moderationService.saveRules).toHaveBeenCalledTimes(1));
    expect(moderationService.saveRules.mock.calls[0]?.[0]).toEqual([{ ...CAPS_RULE, enabled: true }]);
    expect(invalidateRulesCache).toHaveBeenCalledTimes(1);
  });

  it("Löschen: geschrieben wird die Liste ohne die Regel, danach ist der Cache verworfen", async () => {
    show();
    await waitFor(() => expect(ruleSwitch()).toBeInTheDocument());

    // Zeilen-Knopf und Bestätigung im Dialog heißen gleich ("Löschen") — der
    // erste Treffer ist die Zeile, danach wird gezielt im Dialog gesucht.
    await userEvent.click(screen.getAllByRole("button", { name: "Löschen" })[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Löschen" }));

    await waitFor(() => expect(moderationService.saveRules).toHaveBeenCalledTimes(1));
    expect(moderationService.saveRules.mock.calls[0]?.[0]).toEqual([]);
    expect(invalidateRulesCache).toHaveBeenCalledTimes(1);
  });

  it("fehlgeschlagenes Speichern entwertet den Cache NICHT (nichts ist anders)", async () => {
    moderationService.saveRules.mockResolvedValue(false);
    show();
    await waitFor(() => expect(ruleSwitch()).toBeInTheDocument());

    await userEvent.click(ruleSwitch());

    await waitFor(() => expect(moderationService.saveRules).toHaveBeenCalledTimes(1));
    expect(invalidateRulesCache).not.toHaveBeenCalled();
  });

  it("benutzt bei Link-Regeln klare Switch-Beschriftung ohne 'Freigaben gewinnen'", async () => {
    const w = window as unknown as Record<string, unknown>;
    w.ResizeObserver ??= class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
    const proto = Element.prototype as Element & {
      hasPointerCapture?: (id: number) => boolean;
      setPointerCapture?: (id: number) => void;
      releasePointerCapture?: (id: number) => void;
      scrollIntoView?: () => void;
    };
    proto.hasPointerCapture ??= () => false;
    proto.setPointerCapture ??= () => {};
    proto.releasePointerCapture ??= () => {};
    proto.scrollIntoView ??= () => {};

    show();
    await waitFor(() => expect(ruleSwitch()).toBeInTheDocument());

    await userEvent.click(screen.getByRole("button", { name: "Neue Regel" }));
    await screen.findByRole("dialog");
    await userEvent.click(screen.getByRole("combobox", { name: /Regelart/i }));
    await userEvent.click(await screen.findByRole("option", { name: "Links" }));

    expect(screen.getByLabelText("Alle Links pauschal blockieren")).toBeInTheDocument();
    expect(screen.queryByLabelText(/Freigaben gewinnen/i)).not.toBeInTheDocument();
  });
});

describe("Seitenaufbau: zwei unabhängige Spalten ohne Lücken", () => {
  it("Filter-Module und Eigene Regeln stehen in einer Spalte, Entbannungen und Live-Bereiche in der anderen, AutoMod darunter", async () => {
    const w = window as unknown as Record<string, unknown>;
    w.ResizeObserver ??= class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
    show();
    await waitFor(() => expect(ruleSwitch()).toBeInTheDocument());

    const column = (el: HTMLElement): HTMLElement => el.closest("div.space-y-5") as HTMLElement;
    const rules = document.getElementById("mod-rules") as HTMLElement;
    const test = document.getElementById("mod-test") as HTMLElement;
    const filter = screen.getByRole("heading", { name: /Filter Module/ }).closest("section") as HTMLElement;

    expect(column(rules)).toBe(column(filter));
    expect(column(test)).not.toBe(column(rules));
    // Die Spalte rechts enthält die Entbannungsanträge zuerst, dann Live-Bereiche, Test, Verlauf.
    expect(column(test).querySelector("#mod-twitch-queues")).not.toBeNull();
    expect(column(test).querySelector("#mod-log")).not.toBeNull();
    // AutoMod-Schwellenwerte folgen den beiden Spalten, nicht mittendrin.
    const autoMod = screen.getByRole("heading", { name: /AutoMod-Schwellenwerte/ });
    expect(rules.compareDocumentPosition(autoMod) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(test.compareDocumentPosition(autoMod) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
