// @vitest-environment jsdom
/**
 * OverlaysPage — Darstellungs-Optionen je Route (§3.1).
 *
 * Prüfgegenstand ist der Weg vom Nutzereingriff zur URL (Klasse E vermeiden):
 * die Auswahl muss tatsächlich in der erzeugten Browserquellen-URL landen,
 * ungültige Eingaben müssen sichtbar benannt werden statt still zu kippen,
 * und der Token darf dabei nie verändert oder maskiert kopiert werden.
 *
 * Echte Kette UI → buildOverlayUrl → @cactus/contracts; nur `invoke` ist eine
 * Attrappe. Die Toasts werden abgefangen, weil ihre Meldung der Prüfpunkt ist.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import userEvent from "@testing-library/user-event";
import type { GatewayInfo, OverlayPairing } from "@cactus/contracts";
import de from "@/languages/de.json";
import en from "@/languages/en.json";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { invokeMock, toastMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  toastMock: {
    success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(),
    loading: vi.fn(), message: vi.fn(), dismiss: vi.fn(),
  },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@/components/ui/toast", () => ({ toast: toastMock }));
vi.mock("@/services/obs/audio-source", () => ({
  obsAudioService: { ensureCactusAudioSource: vi.fn() },
}));

import OverlaysPage from "./OverlaysPage";
import { useOverlayStore, type StoredPairing } from "@/stores/useOverlayStore";

const PAIRINGS_KEY = "cactus.overlay.pairings.v3";
const BASE = "http://127.0.0.1:18455";
const GATEWAY_INFO: GatewayInfo = { running: true, port: 18455, baseUrl: BASE };

function pairing(route: string, options = ""): StoredPairing {
  const token = `tok-${route}`;
  const base: OverlayPairing = {
    overlayId: `ov-${route}`,
    route: route as OverlayPairing["route"],
    token,
    url: `${BASE}/overlay/${route}?token=${token}${options}`,
  };
  return { ...base, storedAtMs: 1 };
}

function seed(...entries: StoredPairing[]): void {
  useOverlayStore.setState({ pairings: entries, gateway: GATEWAY_INFO, saveError: null, error: null, loading: false });
  localStorage.setItem(PAIRINGS_KEY, JSON.stringify(entries));
}

function renderPage(): void {
  render(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(LanguageProvider, null, React.createElement(OverlaysPage, null)),
    ),
  );
}

/** Route in der Master-Detail-Liste auswählen; liefert den Detailbereich. */
async function routeCard(route: string): Promise<HTMLElement> {
  await userEvent.click(screen.getByTestId(`route-item-${route}`));
  return screen.getByTestId("route-detail");
}

/** Detailbereich einer Route (das Optionen-Panel ist dort immer sichtbar). */
async function openParams(route: string): Promise<HTMLElement> {
  return routeCard(route);
}

/** Theme über die Galerie wählen: Dialog öffnen, Kachel anklicken (schließt den Dialog). */
async function pickTheme(card: HTMLElement, theme: keyof typeof de.overlays.params.themes): Promise<void> {
  await userEvent.click(within(card).getByLabelText(de.overlays.params.theme));
  await userEvent.click(await screen.findByRole("radio", { name: new RegExp(`^${de.overlays.params.themes[theme].replace(/[()]/g, "\\$&")}`) }));
}

/**
 * jsdom bringt PointerEvent/ResizeObserver/Capture-APIs nicht mit — Radix
 * Select erwartet sie. Nur Test-Infrastruktur, kein Produktverhalten
 * (Muster aus close-app-dialog.test / confirm-dialog.test).
 */
beforeAll(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");

  const w = window as unknown as Record<string, unknown>;
  if (!w.ResizeObserver) {
    w.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  }
  if (!w.PointerEvent) {
    w.PointerEvent = class PointerEvent extends MouseEvent {};
  }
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
});

beforeEach(() => {
  invokeMock.mockReset();
  Object.values(toastMock).forEach((fn) => fn.mockReset());
  invokeMock.mockImplementation((cmd: string) =>
    cmd === "gateway_info" ? Promise.resolve(GATEWAY_INFO) : Promise.resolve(undefined),
  );
  localStorage.removeItem(PAIRINGS_KEY);
  seed(pairing("alerts"));
});

afterEach(() => {
  cleanup();
});

describe("Options-Panel erscheint nur bei umgestellten Routen", () => {
  it("visuelle Routen (alerts/shoutout) haben ein Panel, audio nicht", async () => {
    seed(pairing("alerts"), pairing("shoutout"), pairing("audio"));
    renderPage();
    expect(within(await routeCard("alerts")).queryByText(de.overlays.params.appearance)).not.toBeNull();
    expect(within(await routeCard("shoutout")).queryByText(de.overlays.params.appearance)).not.toBeNull();
    expect(within(await routeCard("audio")).queryByText(de.overlays.params.appearance)).toBeNull();
  });

  it("ohne Pairing gibt es kein Panel (erst koppeln, dann einstellen)", () => {
    seed();
    renderPage();
    expect(screen.queryByText(de.overlays.params.appearance)).toBeNull();
  });

  it("alle vier Tagesrouten bekommen ein Panel", async () => {
    seed(pairing("alerts"), pairing("song-queue"), pairing("community"), pairing("session-recap"));
    renderPage();
    for (const route of ["alerts", "song-queue", "community", "session-recap"]) {
      expect(within(await routeCard(route)).queryByText(de.overlays.params.appearance), route).not.toBeNull();
    }
  });
});

describe("Auswahl landet in der URL", () => {
  it("Theme wählen zeigt sofort die URL mit ?theme= (kein Übernehmen nötig)", async () => {
    renderPage();
    const card = await openParams("alerts");

    await pickTheme(card, "cactus-retro");

    const shown = within(card).getAllByText(/theme=cactus-retro/);
    expect(shown.length).toBeGreaterThan(0);
    // Token bleibt unverändert Teil der URL.
    expect(shown[0]?.textContent).toContain("token=tok-alerts");
  });

  it("Skalierung als Zahl wird übernommen", async () => {
    renderPage();
    const card = await openParams("alerts");
    const scale = within(card).getByLabelText(de.overlays.params.scale);
    await userEvent.clear(scale);
    await userEvent.type(scale, "1.5");

    expect(within(card).getAllByText(/scale=1\.5/).length).toBeGreaterThan(0);
  });

  it("nur Nicht-Default-Werte landen in der URL", async () => {
    renderPage();
    const card = await openParams("alerts");
    // Default-Theme ausdrücklich wählen ⇒ kein Parameter.
    await pickTheme(card, "cactus-neon");

    const code = within(card).getAllByText(/127\.0\.0\.1:18455\/overlay\/alerts\?token=/);
    expect(code.some((el) => el.textContent === `${BASE}/overlay/alerts?token=tok-alerts`)).toBe(true);
  });

  it("Zurücksetzen entfernt alle Optionen aus dem Entwurf", async () => {
    renderPage();
    const card = await openParams("alerts");
    const scale = within(card).getByLabelText(de.overlays.params.scale);
    await userEvent.clear(scale);
    await userEvent.type(scale, "2");
    await userEvent.click(within(card).getByRole("button", { name: de.overlays.params.reset }));
    expect(scale).toHaveValue(1);
  });

  it("bestehende Optionen der Pairing-URL sind beim Öffnen vorbelegt", async () => {
    seed(pairing("alerts", "&theme=cactus-soft&scale=1.25"));
    renderPage();
    const card = await openParams("alerts");
    expect(within(card).getByLabelText(de.overlays.params.scale)).toHaveValue(1.25);
  });
});

describe("Eine URL, immer aktuell: Kopieren, Hinweis und Vorschau", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: {} }), { status: 200 })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("die Vorschau lädt die URL mit den gewählten Einstellungen", async () => {
    renderPage();
    const card = await openParams("alerts");
    await pickTheme(card, "cactus-retro");
    const frame = within(card).getByTestId("overlay-preview").querySelector("iframe");
    expect(frame?.getAttribute("src")).toContain("theme=cactus-retro");
  });

  it("URL kopieren kopiert genau die angezeigte URL und merkt sie als zuletzt in OBS verwendet", async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderPage();
    const card = await openParams("alerts");
    await pickTheme(card, "cactus-retro");
    expect(within(card).getByTestId("overlay-url-changed")).toBeInTheDocument();

    await userEvent.click(within(card).getByRole("button", { name: de.overlays.routes.copyUrl }));

    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(writeText.mock.calls[0]?.[0]).toBe(`${BASE}/overlay/alerts?token=tok-alerts&theme=cactus-retro`);
    expect(useOverlayStore.getState().pairings.find((p) => p.route === "alerts")?.url).toBe(
      `${BASE}/overlay/alerts?token=tok-alerts&theme=cactus-retro`,
    );
    await waitFor(() => expect(within(card).queryByTestId("overlay-url-changed")).toBeNull());
  });

  it("zeigt keinen Änderungshinweis, solange die Einstellungen der zuletzt kopierten URL entsprechen", async () => {
    seed(pairing("alerts", "&theme=cactus-soft"));
    renderPage();
    const card = await openParams("alerts");
    expect(within(card).queryByTestId("overlay-url-changed")).toBeNull();
  });

  it("Quelle trennen fragt zuerst nach und ruft den Command erst nach der Bestätigung", async () => {
    renderPage();
    const card = await openParams("alerts");
    await userEvent.click(within(card).getByRole("button", { name: de.overlays.routes.unpairSource }));
    expect(invokeMock).not.toHaveBeenCalledWith("gateway_unpair", expect.anything());
    await userEvent.click(await screen.findByRole("button", { name: de.overlays.detail.unpairConfirm }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("gateway_unpair", { overlayId: "ov-alerts" }));
  });
});

describe("Akzentfarbe: nur dort anbieten, wo sie wirkt", () => {
  it("bietet die Farben als eine Auswahl an (kein zusätzliches Auswahlfeld)", async () => {
    renderPage();
    const card = await openParams("alerts");
    const group = within(card).getByRole("radiogroup", { name: de.overlays.params.accent });
    expect(within(group).getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["Standard", "Mint", "Rosa", "Blau", "Gelb", "Lila"]);
    expect(within(card).queryByRole("combobox", { name: de.overlays.params.accent })).toBeNull();
  });

  it("„Standard“ lässt den Akzent aus der URL (Theme-Farbe), ein gewähltes Mint bleibt drin", async () => {
    renderPage();
    const card = await openParams("alerts");
    await pickTheme(card, "cactus-soft");
    expect(within(card).getByRole("radio", { name: "Standard" })).toBeChecked();
    expect(within(card).getAllByText(/theme=cactus-soft/)[0]?.textContent).not.toContain("accent=");

    await userEvent.click(within(card).getByRole("radio", { name: "Mint" }));
    expect(within(card).getAllByText(/theme=cactus-soft/)[0]?.textContent).toContain("accent=mint");

    await userEvent.click(within(card).getByRole("radio", { name: "Standard" }));
    expect(within(card).getAllByText(/theme=cactus-soft/)[0]?.textContent).not.toContain("accent=");
  });

  it("wählt je Quelle das passende Studio-Standard-Theme vor", async () => {
    seed(
      pairing("alerts"),
      pairing("song-queue"),
      pairing("goals"),
      pairing("shoutout"),
      pairing("fusion-chat"),
    );
    renderPage();

    const expectations: Array<[string, string]> = [
      ["alerts", de.overlays.params.themes["cactus-neon"]],
      ["song-queue", de.overlays.params.themes["cactus-glass"]],
      ["goals", de.overlays.params.themes["cactus-broadcast"]],
      ["shoutout", de.overlays.params.themes["cactus-soft"]],
      ["fusion-chat", de.overlays.params.themes["cactus-minimal"]],
    ];

    for (const [route, expectedLabel] of expectations) {
      const card = await openParams(route);
      expect(within(card).getByLabelText(de.overlays.params.theme)).toHaveTextContent(expectedLabel);
    }
  });

  it("blendet die Auswahl bei Overlays ohne Akzent-Element aus", async () => {
    seed(pairing("shoutout"));
    renderPage();
    const card = await openParams("shoutout");
    expect(within(card).getByLabelText(de.overlays.params.theme)).toBeInTheDocument();
    expect(within(card).queryByRole("radiogroup", { name: de.overlays.params.accent })).toBeNull();
  });
});

describe("Theme-Galerie", () => {
  it("zeigt alle 7 Studio-Themes mit Vorschau je Kachel und markiert das gewählte", async () => {
    renderPage();
    const card = await openParams("alerts");
    await userEvent.click(within(card).getByLabelText(de.overlays.params.theme));

    const dialog = await screen.findByRole("dialog");
    const group = within(dialog).getByRole("radiogroup", { name: de.overlays.params.theme });
    const tiles = within(group).getAllByRole("radio");
    expect(tiles).toHaveLength(7);
    expect(within(dialog).getByRole("heading", { name: de.overlays.params.themeGallery.universal })).toBeInTheDocument();
    expect(within(dialog).getByTestId("theme-tile-cactus-neon")).toHaveAttribute("aria-checked", "true");
    expect(within(dialog).getByTestId("theme-tile-cactus-glass")).toHaveAttribute("aria-checked", "false");

    const frames = dialog.querySelectorAll("iframe");
    expect(frames).toHaveLength(7);
    expect(frames[1]?.getAttribute("src")).toContain("theme=cactus-soft");
    expect(frames[1]?.getAttribute("src")).toMatch(/#design-preview$/);
  });

  it("die Kachel wählt das Theme und schließt den Dialog", async () => {
    renderPage();
    const card = await openParams("alerts");
    await pickTheme(card, "cactus-glass");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(card).getAllByText(/theme=cactus-glass/).length).toBeGreaterThan(0);
    expect(within(card).getByLabelText(de.overlays.params.theme)).toHaveTextContent(
      de.overlays.params.themes["cactus-glass"],
    );
  });

  it("zeigt im Streamer-Modus nur Namen, keine Vorschau", async () => {
    const { useUiStore } = await import("@/stores/useUiStore");
    useUiStore.setState({ streamerMode: true });
    try {
      renderPage();
      const card = await openParams("alerts");
      await userEvent.click(within(card).getByLabelText(de.overlays.params.theme));
      const dialog = await screen.findByRole("dialog");
      expect(dialog.querySelectorAll("iframe")).toHaveLength(0);
      expect(dialog).toHaveTextContent(de.overlays.params.themeGallery.streamerHidden);
      expect(within(dialog).getAllByRole("radio").length).toBeGreaterThan(0);
    } finally {
      useUiStore.setState({ streamerMode: false });
    }
  });

  it("Pfeiltasten wechseln den Fokus zwischen den Kacheln", async () => {
    renderPage();
    const card = await openParams("alerts");
    await userEvent.click(within(card).getByLabelText(de.overlays.params.theme));
    const dialog = await screen.findByRole("dialog");
    const first = within(dialog).getByTestId("theme-tile-cactus-neon");
    first.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(within(dialog).getByTestId("theme-tile-cactus-soft")).toHaveFocus();
  });
});

describe("Ungültige Eingaben werden sichtbar benannt (§06)", () => {
  it("Bereichsverletzung zeigt Grund UND Ersatzwert schon vor dem Übernehmen", async () => {
    renderPage();
    const card = await openParams("alerts");
    const duration = within(card).getByLabelText(de.overlays.params.duration);
    await userEvent.clear(duration);
    await userEvent.type(duration, "999");

    const warning = await within(card).findByText(/Angabe\(n\) verworfen/);
    expect(warning).toBeInTheDocument();
    expect(within(card).getByText(/liegt außerhalb des Bereichs/)).toBeInTheDocument();
    expect(duration).toHaveAttribute("aria-invalid", "true");
  });

  it("die URL bleibt bei ungültigem Wert brauchbar — der Parameter fehlt schlicht", async () => {
    renderPage();
    const card = await openParams("alerts");
    const duration = within(card).getByLabelText(de.overlays.params.duration);
    await userEvent.clear(duration);
    await userEvent.type(duration, "999");

    const codes = within(card).getAllByText(/overlay\/alerts\?token=/);
    expect(codes.every((el) => !(el.textContent ?? "").includes("duration="))).toBe(true);
  });

  it("gültiger Wert nach Korrektur meldet wieder Erfolg", async () => {
    renderPage();
    const card = await openParams("alerts");
    const duration = within(card).getByLabelText(de.overlays.params.duration);
    await userEvent.clear(duration);
    await userEvent.type(duration, "999");
    await userEvent.clear(duration);
    await userEvent.type(duration, "5000");
    expect(within(card).queryByText(/Angabe\(n\) verworfen/)).toBeNull();
    expect(within(card).getAllByText(/duration=5000/).length).toBeGreaterThan(0);
  });
});

describe("Token-Hoheit und Streamer-Modus", () => {
  it("die erzeugte URL enthält genau einen Token — den des Pairings", async () => {
    renderPage();
    const card = await openParams("alerts");
    await userEvent.click(within(card).getByRole("radio", { name: "Rosa" }));

    const code = within(card).getAllByText(/accent=rosa/)[0]?.textContent ?? "";
    const url = new URL(code);
    expect(url.searchParams.getAll("token")).toEqual(["tok-alerts"]);
  });

  it("Streamer-Modus maskiert auch die neu gebaute URL", async () => {
    const { useUiStore } = await import("@/stores/useUiStore");
    useUiStore.setState({ streamerMode: true });
    try {
      renderPage();
      const card = await openParams("alerts");
      await pickTheme(card, "cactus-soft");

      // maskUrl verdeckt nur das Token (§07); die Optionen bleiben lesbar.
      const codes = within(card).getAllByText(/overlay\/alerts\?token=/);
      const built = codes[codes.length - 1]?.textContent ?? "";
      expect(built).not.toContain("tok-alerts");
      expect(built).toContain("?token=••••");
      expect(built).toContain("theme=cactus-soft");
    } finally {
      useUiStore.setState({ streamerMode: false });
    }
  });
});

describe("i18n-Parität der neuen Texte (§4.1)", () => {
  it("jede Param-Beschriftung existiert in DE und EN", () => {
    const keys = ["appearance", "behaviour", "theme", "duration", "scale", "position", "accent", "season", "mode", "reset", "hint"] as const;
    for (const key of keys) {
      expect(de.overlays.params[key], `de:${key}`).toBeTruthy();
      expect(en.overlays.params[key], `en:${key}`).toBeTruthy();
    }
  });

  it("für jeden Spec-Wert gibt es eine Beschriftung in beiden Sprachen", async () => {
    const { OVERLAY_ROUTE_PARAMS } = await import("@cactus/contracts");
    const { lookupKey } = await import("@/i18n/use-i18n");
    for (const [route, spec] of Object.entries(OVERLAY_ROUTE_PARAMS)) {
      for (const [key, rule] of Object.entries(spec ?? {})) {
        expect(lookupKey(de, `overlays.params.${key}`), `${route}.${key}`).not.toBeNull();
        for (const option of rule.values ?? []) {
          const group = key === "mode" ? "modes" : `${key}s`;
          expect(lookupKey(de, `overlays.params.${group}.${option}`), `de ${route}.${key}=${option}`).not.toBeNull();
          expect(lookupKey(en, `overlays.params.${group}.${option}`), `en ${route}.${key}=${option}`).not.toBeNull();
        }
      }
    }
  });

  it("für jeden Verwerfungsgrund gibt es einen Text in beiden Sprachen", async () => {
    const { validateOverlayParams } = await import("@cactus/contracts");
    const { lookupKey } = await import("@/i18n/use-i18n");
    const probes: Array<[string, string]> = [
      ["theme", "gibtsnicht"], ["duration", "abc"], ["duration", "999"],
      ["accent", "rot"], ["accent", "#000000"],
    ];
    const reasons = new Set<string>();
    for (const [key, value] of probes) {
      for (const issue of validateOverlayParams("alerts", { [key]: value }).issues) reasons.add(issue.reason);
    }
    reasons.add("unknown-param");
    for (const reason of reasons) {
      expect(lookupKey(de, `overlays.params.reasons.${reason}`), `de ${reason}`).not.toBeNull();
      expect(lookupKey(en, `overlays.params.reasons.${reason}`), `en ${reason}`).not.toBeNull();
    }
  });
});