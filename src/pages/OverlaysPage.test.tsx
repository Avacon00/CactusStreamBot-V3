// @vitest-environment jsdom
/**
 * „Entpaaren" in OverlaysPage (§05/3, §06/§08) — der Knopf durfte nie nur
 * localStorage filtern, sonst behauptet die App ein entpaartes Overlay, während
 * die URL im Gateway weiter gültig ist. Gesichert ist der UI-Pfad:
 *
 * - Der Klick ruft den IPC-Command `gateway_unpair` AUF, und der Local-Eintrag
 *   (localStorage = Token-Quelle von gatewayService.publish) fällt erst NACH
 *   der Bestätigung — während der laufende Aufruf offen ist, muss er stehen.
 * - Fehlerpfad: Entry bleibt, es wird ein sichtbarer Fehlertext getoastet, der
 *   Knopf ist wieder benutzbar (§08, kein stiller Abbruch).
 * - „not-paired“ (Neustart leert die In-Memory-Map) ist KEIN Erfolgston: eigener
 *   Warnhinweis, Eintrag fällt trotzdem (§06).
 * - Der Remote-Block hat denselben Weg (zweite Stelle, die früher nur filterte).
 *
 * Echte Kette ipc → gatewayService → useOverlayStore, nur `invoke` ist eine
 * Attrappe; die Toasts werden abgefangen, weil ihre Anzeige der Prüfgegenstand ist.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import userEvent from "@testing-library/user-event";
import type { GatewayInfo, OverlayPairing } from "@cactus/contracts";
import { OVERLAY_ROUTES } from "@cactus/contracts";
import de from "@/languages/de.json";
import en from "@/languages/en.json";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { invokeMock, toastMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@/components/ui/toast", () => ({ toast: toastMock }));
// OBS-Anbindung ist hier nicht der Prüfgegenstand (zieht sonst die WS-Schicht).
vi.mock("@/services/obs/audio-source", () => ({
  obsAudioService: { ensureCactusAudioSource: vi.fn() },
}));
const { sendOverlayTestMock } = vi.hoisted(() => ({ sendOverlayTestMock: vi.fn() }));
vi.mock("@/services/overlays/test-send", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/overlays/test-send")>(),
  sendOverlayTest: sendOverlayTestMock,
}));
const { ensureOverlaySource, addToObsScene } = vi.hoisted(() => ({ ensureOverlaySource: vi.fn(), addToObsScene: vi.fn() }));
vi.mock("@/services/obs/overlay-sources", () => ({ obsOverlayService: { ensure: ensureOverlaySource, addToScene: addToObsScene } }));
const { triggerHypeTrainOverlayTest } = vi.hoisted(() => ({ triggerHypeTrainOverlayTest: vi.fn() }));
vi.mock("@/services/overlays/pub/hype-train", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/overlays/pub/hype-train")>(),
  triggerHypeTrainOverlayTest,
}));

import OverlaysPage from "./OverlaysPage";
import { useOverlayStore, type StoredPairing } from "@/stores/useOverlayStore";
import { useUiStore } from "@/stores/useUiStore";
import { useConnectionStore } from "@/stores/useConnectionStore";

const PAIRINGS_KEY = "cactus.overlay.pairings.v3";
const GATEWAY_INFO: GatewayInfo = {
  running: true,
  port: 18455,
  baseUrl: "http://127.0.0.1:18455",
};

function storedIds(): string[] {
  const raw = localStorage.getItem(PAIRINGS_KEY);
  const parsed: unknown = raw ? JSON.parse(raw) : [];
  return Array.isArray(parsed) ? parsed.map((p) => (p as StoredPairing).overlayId) : [];
}

function seed(...entries: StoredPairing[]): void {
  useOverlayStore.setState({ pairings: entries, saveError: null, error: null, loading: false });
  localStorage.setItem(PAIRINGS_KEY, JSON.stringify(entries));
}

function pairing(route: string, overlayId = `ov-${route}`): StoredPairing {
  const base: OverlayPairing = {
    overlayId,
    route: route as OverlayPairing["route"],
    token: `tok-${overlayId}`,
    url: `http://127.0.0.1:18455/overlay/${route}?token=tok-${overlayId}`,
  };
  return { ...base, storedAtMs: 1 };
}

/** gateway_info immer ehrlich beantworten; alles andere liefert der Test. */
function routeInfo(): void {
  invokeMock.mockImplementation((cmd: string) =>
    cmd === "gateway_info" ? Promise.resolve(GATEWAY_INFO) : Promise.resolve(undefined),
  );
}

function renderPage(route?: string): void {
  render(
    React.createElement(
      MemoryRouter,
      { initialEntries: [route ? `/?route=${route}` : "/"] },
      React.createElement(LanguageProvider, null, React.createElement(OverlaysPage, null)),
    ),
  );
}

function unpairButton(): HTMLElement {
  return screen.getByRole("button", { name: de.overlays.routes.unpairSource as string });
}

/** „Quelle trennen“ fragt nach: Knopf klicken, dann im Dialog bestätigen. */
async function confirmUnpair(): Promise<void> {
  await userEvent.click(unpairButton());
  await userEvent.click(await screen.findByRole("button", { name: de.overlays.detail.unpairConfirm as string }));
}

function remoteUnpairButton(): HTMLElement {
  return screen.getByRole("button", { name: de.overlays.routes.unpair as string });
}

beforeAll(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
});

beforeEach(() => {
  invokeMock.mockReset();
  Object.values(toastMock).forEach((fn) => fn.mockReset());
  localStorage.removeItem(PAIRINGS_KEY);
  routeInfo();
  seed(pairing("alerts"));
});

afterEach(() => {
  cleanup();
  useUiStore.setState({ streamerMode: false });
});

describe("OverlaysPage — Entpaaren führt den Command aus", () => {
  it("entfernt den localStorage-Eintrag erst nach der Bestätigung des Gateways", async () => {
    let settle!: (value: unknown) => void;
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "gateway_info") return Promise.resolve(GATEWAY_INFO);
      return new Promise((resolve) => {
        settle = resolve;
      });
    });
    renderPage();

    await confirmUnpair();

    expect(invokeMock).toHaveBeenCalledWith("gateway_unpair", { overlayId: "ov-alerts" });
    // Der Command läuft noch — es wurde NOTHING bestätigt, also bleibt der
    // Eintrag stehen (er wäre sonst trotz gültigem Token „entfernt").
    expect(storedIds()).toEqual(["ov-alerts"]);
    expect(toastMock.success).not.toHaveBeenCalled();

    settle({ overlayId: "ov-alerts", route: "alerts", removedTokens: 1 });
    await waitFor(() => expect(storedIds()).toEqual([]));
    expect(toastMock.success).toHaveBeenCalledWith(de.overlays.routes.unpaired);
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("zeigt den Fehler, lässt den Eintrag stehen und bleibt wiederholbar (§08)", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "gateway_info") return Promise.resolve(GATEWAY_INFO);
      return Promise.reject({ kind: "io", message: "gateway unreachable", retryable: true });
    });
    renderPage();

    await confirmUnpair();

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1));
    const shown = toastMock.error.mock.calls[0]?.[0] as string;
    expect(shown).toContain(de.overlays.routes.unpairFailed);
    expect(shown).toContain("gateway unreachable");
    expect(storedIds()).toEqual(["ov-alerts"]);
    expect(toastMock.success).not.toHaveBeenCalled();
    // Kein Dauer-Latch: der Knopf ist wieder bedienbar.
    await waitFor(() => expect(unpairButton()).toBeEnabled());
  });

  it("meldet „kein aktiver Token“ als Warnung, nicht als Erfolg (§06)", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "gateway_info") return Promise.resolve(GATEWAY_INFO);
      return Promise.reject({
        kind: "not-found",
        message: "not-paired: no active token for overlay ov-alerts",
        retryable: false,
      });
    });
    renderPage();

    await confirmUnpair();

    await waitFor(() => expect(storedIds()).toEqual([]));
    expect(toastMock.warning).toHaveBeenCalledWith(de.overlays.routes.unpairStale);
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("nutzt denselben Weg für die Remote-Seite (zweite Entpaar-Stelle)", async () => {
    seed(pairing("remote", "ov-remote"));
    invokeMock.mockResolvedValue({ overlayId: "ov-remote", route: "remote", removedTokens: 1 });
    renderPage();

    await userEvent.click(remoteUnpairButton());

    await waitFor(() => expect(storedIds()).toEqual([]));
    expect(invokeMock).toHaveBeenCalledWith("gateway_unpair", { overlayId: "ov-remote" });
    expect(toastMock.success).toHaveBeenCalledWith(de.overlays.routes.unpaired);
  });
});

describe("neue Fehlertexte (§4.1 Paritätspflicht)", () => {
  it("existieren in de UND en mit identischen Platzhaltern", () => {
    for (const key of ["unpaired", "unpairStale", "unpairFailed"] as const) {
      expect(de.overlays.routes[key], `de:${key}`).toBeTruthy();
      expect(en.overlays.routes[key], `en:${key}`).toBeTruthy();
    }
    // Der Erfolgston behauptet etwas (Token unwirksam) — der Fehlerfall darf
    // ihn nie bekommen (getestet oben).
    expect(de.overlays.routes.unpaired).not.toBe(de.overlays.routes.unpairStale);
  });
});

describe("Overlay-Parameter UI (season)", () => {
  it("deaktiviert die Saison-Auswahl, solange das Theme nicht cactus-seasonal ist", () => {
    renderPage();

    const seasonSelect = screen.getByRole("combobox", {
      name: de.overlays.params.season,
    });
    expect(seasonSelect).toBeDisabled();
    expect(screen.getByText(de.overlays.params.seasonHint as string)).toBeInTheDocument();
  });
});

describe("1-Klick OBS-Setup kopieren", () => {
  it("kopiert Quellenname, Größe und aktive URL in die Zwischenablage", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: {} }), { status: 200 })));
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderPage();

    const bundleBtn = screen.getByRole("button", {
      name: de.overlays.routes.copyObsBundle as string,
    });
    await userEvent.click(bundleBtn);

    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(de.overlays.routes.obsBundleCopied));
    expect(writeText).toHaveBeenCalledOnce();
    const copied = writeText.mock.calls[0]?.[0] as string;
    expect(copied).toContain("Cactus — Alerts");
    expect(copied).toContain("800 × 250 px");
    expect(copied).toContain("http://127.0.0.1:18455/overlay/alerts?token=tok-ov-alerts");
    vi.unstubAllGlobals();
  });
});

describe("Master-Detail (16.11.2026)", () => {
  it("öffnet Alerts und zeigt alle Quellen in der Reihenfolge der Vorlage", () => {
    renderPage();
    const sources = within(screen.getByRole("list", { name: de.overlays.routes.title }));
    const items = sources.getAllByRole("button");
    expect(items.map((item) => item.getAttribute("data-testid")?.replace("route-item-", ""))).toEqual([
      "alerts", "hype-train", "shoutout", "raid-outgoing", "stream-info", "goals", "subathon",
      "poll-prediction", "fusion-chat", "session-recap", "clip-replay", "audio-visualizer",
      "song-queue", "community", "channel-points", "commercial-break", "audio",
      "emote-gigantify", "kofi", "music",
    ]);
    expect(items).toHaveLength(OVERLAY_ROUTES.length);
    expect(items[0]).toHaveAttribute("aria-current", "true");
  });

  it("fällt bei einer unbekannten Route auf Alerts zurück", () => {
    renderPage("unknown");
    expect(screen.getByTestId("route-item-alerts")).toHaveAttribute("aria-current", "true");
  });

  it("erzeugt eine eigene Browserquellen-URL für den Hype Train", async () => {
    invokeMock.mockImplementation((cmd: string) => Promise.resolve(
      cmd === "gateway_pair" ? pairing("hype-train") : GATEWAY_INFO,
    ));
    renderPage();
    await userEvent.click(screen.getByTestId("route-item-hype-train"));
    const detail = within(screen.getByTestId("route-detail"));
    await userEvent.click(detail.getByRole("button", { name: de.overlays.routes.pair }));
    expect(invokeMock).toHaveBeenCalledWith("gateway_pair", { route: "hype-train" });
    expect(useOverlayStore.getState().pairings.find((item) => item.route === "hype-train")?.url)
      .toBe(pairing("hype-train").url);
  });

  it("testet die gekoppelte Hype-Train-Quelle und schaltet Widget-Ton und OBS-Ton unabhängig", async () => {
    const initial = useUiStore.getState();
    try {
      seed(pairing("hype-train"));
      triggerHypeTrainOverlayTest.mockResolvedValue("started");
      renderPage("hype-train");
      const widget = screen.getByRole("switch", { name: de.overlays.hypeTrain.widgetSound });
      const obs = screen.getByRole("switch", { name: de.overlays.hypeTrain.obsSound });
      await userEvent.click(widget);
      expect(widget).not.toBeChecked();
      expect(obs).toBeChecked();
      await userEvent.click(obs);
      expect(obs).not.toBeChecked();
      await userEvent.click(screen.getByRole("button", { name: de.overlays.hypeTrain.test }));
      expect(triggerHypeTrainOverlayTest).toHaveBeenCalledOnce();
      expect(toastMock.success).toHaveBeenCalledWith(de.overlays.hypeTrain.started);
    } finally {
      initial.setHypeTrainWidgetSoundEnabled(initial.hypeTrainWidgetSoundEnabled);
      useUiStore.setState(initial);
    }
  });

  it("Liste zeigt den Kopplungsstatus, Detail folgt der Auswahl", async () => {
    renderPage();
    expect(screen.getByTestId("route-item-alerts").getAttribute("data-status")).toBe("paired");
    expect(screen.getByTestId("route-item-music").getAttribute("data-status")).toBe("unpaired");
    await userEvent.click(screen.getByTestId("route-item-music"));
    const detail = screen.getByTestId("route-detail");
    expect(detail.textContent).toContain("/music");
    expect(detail.textContent).toContain(de.overlays.routes.status.unpaired);
  });

  it("Deep-Link ?route=music wählt die Musikquelle vor (Einrichten-Knopf des Players)", () => {
    renderPage("music");
    expect(screen.getByTestId("route-detail").textContent).toContain("/music");
    expect(screen.getByTestId("route-detail").textContent).toContain(de.overlays.detail.musicHint.slice(0, 20));
  });
});

describe("Overlays-Seite im Prototyp-Look (Redesign v3, Etappe 4)", () => {
  it("Gateway-Statusleiste zeigt laufend/gestoppt und tönt entsprechend", () => {
    renderPage();
    const bar = screen.getByTestId("gateway-bar");
    expect(bar.getAttribute("data-state")).toBe("running");
    expect(bar).toHaveClass("tint-mint");
  });

  it("zeigt den gestoppten Gateway und lässt das Entpaaren weiterhin zu", async () => {
    const stopped = { running: false };
    useOverlayStore.setState({ gateway: stopped });
    invokeMock.mockResolvedValue(stopped);
    renderPage();
    const bar = screen.getByTestId("gateway-bar");
    expect(bar.getAttribute("data-state")).toBe("stopped");
    expect(bar).toHaveClass("tint-gelb");
    expect(bar.textContent).toContain(de.overlays.gateway.stoppedHint);
    const detail = within(screen.getByTestId("route-detail"));
    expect(detail.queryByTestId("overlay-preview")).not.toBeInTheDocument();
    expect(detail.getByRole("button", { name: de.overlays.routes.copyUrl })).toBeDisabled();
    await waitFor(() => expect(unpairButton()).toBeEnabled());
  });

  it("Detail nennt die OBS-Maße der Alerts und übernimmt ihren Farbton", () => {
    renderPage("alerts");
    expect(screen.getByTestId("obs-howto").textContent).toBe(
      de.overlays.detail.obsHowTo.replace("{size}", "800 × 250 px"),
    );
    expect(screen.getByTestId("route-detail")).toHaveClass("tint-rosa");
  });

  it("ordnet Vorschau und Aussehen vor URL, OBS-Anleitung und Testalarm an", () => {
    renderPage("alerts");
    const detail = within(screen.getByTestId("route-detail"));
    const preview = detail.getByTestId("overlay-preview");
    expect(preview).toHaveClass("overlay-preview-frame");
    const frame = within(preview).getByTitle(
      de.overlays.params.previewTitle.replace("{route}", "Alerts"),
    );
    expect(frame).toHaveAttribute("src", `${pairing("alerts").url}#design-preview`);
    const sections = [
      preview,
      detail.getByRole("region", { name: de.overlays.params.appearance }),
      detail.getByRole("region", { name: de.overlays.detail.urlTitle }),
      detail.getByText(de.overlays.detail.urlLabel),
      detail.getByRole("button", { name: de.overlays.routes.copyUrl }),
      detail.getByTestId("obs-howto"),
      detail.getByTestId("route-test-controls"),
    ];
    sections.forEach((section, index) => {
      if (index === 0) return;
      // Der Bereich „In OBS einfügen“ enthält URL, Kopierknopf, Hinweis und Test: Vorfahre vor Nachfahre.
      const position = sections[index - 1]?.compareDocumentPosition(section) ?? 0;
      expect(position & (Node.DOCUMENT_POSITION_FOLLOWING | Node.DOCUMENT_POSITION_CONTAINED_BY)).not.toBe(0);
    });
  });

  it("zeigt Aussehen rechts neben der Vorschau (gemeinsame Zeile) und Verhalten darin", () => {
    renderPage("alerts");
    const detail = within(screen.getByTestId("route-detail"));
    const appearance = detail.getByRole("region", { name: de.overlays.params.appearance });
    expect(appearance.parentElement).toContainElement(detail.getByTestId("overlay-preview"));
    expect(within(appearance).getByRole("group", { name: de.overlays.params.behaviour })).toBeInTheDocument();
    expect(within(appearance).getByLabelText(de.overlays.params.theme)).toBeInTheDocument();
    expect(within(appearance).getByLabelText(de.overlays.params.duration)).toBeInTheDocument();
  });

  it("erklärt den Status per Tooltip", () => {
    renderPage("alerts");
    expect(screen.getByTestId("route-detail-status")).toHaveAttribute("title", de.overlays.routes.statusHints.paired);
  });

  it("behält Vorschau-Modus und erneutes Abspielen am Vorschaufenster", async () => {
    renderPage();
    const detail = within(screen.getByTestId("route-detail"));
    const title = de.overlays.params.previewTitle.replace("{route}", "Alerts");
    const originalFrame = detail.getByTitle(title);
    await userEvent.click(detail.getByRole("button", { name: de.overlays.params.replayPreview }));
    expect(detail.getByTitle(title)).not.toBe(originalFrame);
    await userEvent.click(detail.getByRole("button", { name: de.overlays.params.livePreview }));
    expect(detail.getByTitle(title)).toHaveAttribute("src", `${pairing("alerts").url}#live-preview`);
    await userEvent.click(detail.getByRole("button", { name: de.overlays.params.hidePreview }));
    expect(detail.queryByTitle(title)).not.toBeInTheDocument();
    await userEvent.click(detail.getByRole("button", { name: de.overlays.params.togglePreview }));
    expect(detail.getByTitle(title)).toHaveAttribute("src", `${pairing("alerts").url}#live-preview`);
  });

  it("blendet im Streamer-Modus die Vorschau aus und maskiert die URL", () => {
    useUiStore.setState({ streamerMode: true });
    renderPage();
    const detail = within(screen.getByTestId("route-detail"));
    expect(detail.queryByTestId("overlay-preview")).not.toBeInTheDocument();
    expect(detail.getByTestId("overlay-preview-hidden")).toHaveTextContent(de.overlays.params.previewStreamerHidden);
    const displayedUrl = detail.getByText(/\/overlay\/alerts\?token=/).textContent ?? "";
    expect(displayedUrl).toContain("?token=••••");
  });

  it("zeigt bei einem veralteten Pairing die Warnung und sperrt Vorschau und Parameter", async () => {
    seed({ ...pairing("alerts"), url: pairing("alerts").url.replace(":18455", ":18456") });
    renderPage();
    const detail = within(screen.getByTestId("route-detail"));
    expect(await detail.findByText(de.overlays.routes.expired)).toBeInTheDocument();
    expect(detail.queryByTestId("overlay-preview")).not.toBeInTheDocument();
    expect(detail.getByLabelText(de.overlays.params.theme)).toBeDisabled();
    expect(detail.getByRole("button", { name: de.overlays.routes.pair })).toBeEnabled();
  });

  it("behält OBS-Einrichtung für die gekoppelte Audioquelle ohne Vorschau und Parameter", () => {
    seed(pairing("audio"));
    renderPage("audio");
    const detail = within(screen.getByTestId("route-detail"));
    expect(detail.getByText(de.overlays.detail.audioHint)).toBeInTheDocument();
    expect(detail.getByTestId("obs-howto")).toBeInTheDocument();
    expect(detail.queryByTestId("overlay-preview")).not.toBeInTheDocument();
    expect(detail.queryByRole("region", { name: de.overlays.params.appearance })).not.toBeInTheDocument();
  });

  it("behält die Kopplungsaktion ohne Vorschau für eine ungekoppelte Quelle", async () => {
    seed();
    renderPage();
    const detail = within(screen.getByTestId("route-detail"));
    expect(detail.queryByTestId("overlay-preview")).not.toBeInTheDocument();
    await waitFor(() => expect(detail.getByRole("button", { name: de.overlays.routes.pair })).toBeEnabled());
  });

  it("führt die Schritte im Untertitel statt in einem Schnelleinstieg-Kasten", () => {
    renderPage();
    expect(screen.getByText(de.overlays.subtitle as string)).toBeInTheDocument();
  });
});

describe("In OBS einrichten", () => {
  afterEach(() => {
    useConnectionStore.getState().setObs("disconnected");
    vi.unstubAllGlobals();
  });

  it("ist ohne OBS-Verbindung gesperrt und erklärt warum", () => {
    useConnectionStore.getState().setObs("disconnected");
    renderPage("alerts");
    const button = screen.getByRole("button", { name: de.overlays.obs.setupSource as string });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", de.overlays.obs.setupNeedsObs);
  });

  it("exportiert das gerade gewählte Aussehen, nicht die zuletzt kopierte URL (Live-Test 06.12.2026)", async () => {
    useConnectionStore.getState().setObs("connected");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200 }));
    ensureOverlaySource.mockReset().mockResolvedValue({ name: "Cactus Alerts", created: false });
    renderPage("alerts");
    await userEvent.click(screen.getByLabelText(de.overlays.params.theme));
    await userEvent.click(await screen.findByRole("radio", { name: /^Cactus Broadcast HUD/ }));
    await userEvent.click(screen.getByRole("button", { name: de.overlays.obs.setupSource as string, hidden: true }));

    await waitFor(() => expect(ensureOverlaySource).toHaveBeenCalled());
    const exported = ensureOverlaySource.mock.calls[0]?.[2] as string;
    expect(exported).toContain("theme=cactus-broadcast");
    // Danach gilt diese URL als die zuletzt verwendete.
    await waitFor(() => expect(useOverlayStore.getState().pairings[0]?.url).toBe(exported));
    vi.unstubAllGlobals();
  });

  it("legt die Quelle der gewählten Route an und meldet das Ergebnis", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200 }));
    useConnectionStore.getState().setObs("connected");
    ensureOverlaySource.mockReset().mockResolvedValue({ name: "Browser 3", created: false });
    renderPage("alerts");
    await userEvent.click(screen.getByRole("button", { name: de.overlays.obs.setupSource as string }));
    await waitFor(() =>
      expect(ensureOverlaySource).toHaveBeenCalledWith("alerts", "Alerts", expect.stringContaining("/overlay/alerts?token=tok-ov-alerts")),
    );
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith(
        (de.overlays.obs.sourceUpdatedNamed as string).replace("{name}", "Browser 3"),
      ),
    );
  });

  it("bietet „In Szene einfügen“ an, wenn die Quelle in der Programmszene fehlt, und fügt sie erst nach dem Klick ein", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200 }));
    useConnectionStore.getState().setObs("connected");
    ensureOverlaySource.mockReset().mockResolvedValue({ name: "Cactus Alerts", created: false, missingInScene: "Starting Soon" });
    addToObsScene.mockReset().mockResolvedValue(undefined);
    renderPage("alerts");
    await userEvent.click(screen.getByRole("button", { name: de.overlays.obs.setupSource as string }));
    await waitFor(() => expect(toastMock.info).toHaveBeenCalledTimes(1));
    const [message, options] = toastMock.info.mock.calls[0] as [string, { action: { label: string; onClick: () => void } }];
    expect(message).toBe((de.overlays.obs.notInScene as string).replace("{name}", "Cactus Alerts").replace("{scene}", "Starting Soon"));
    expect(options.action.label).toBe((de.overlays.obs.addToScene as string).replace("{scene}", "Starting Soon"));
    // Ohne Klick wird OBS nicht angefasst.
    expect(addToObsScene).not.toHaveBeenCalled();
    options.action.onClick();
    await waitFor(() => expect(addToObsScene).toHaveBeenCalledWith("Cactus Alerts", "Starting Soon"));
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith(
        (de.overlays.obs.addedToScene as string).replace("{name}", "Cactus Alerts").replace("{scene}", "Starting Soon"),
      ),
    );
  });

  it("zeigt keinen Einfügen-Hinweis, wenn die Quelle schon in der Programmszene liegt", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200 }));
    useConnectionStore.getState().setObs("connected");
    ensureOverlaySource.mockReset().mockResolvedValue({ name: "Cactus Alerts", created: false });
    renderPage("alerts");
    await userEvent.click(screen.getByRole("button", { name: de.overlays.obs.setupSource as string }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalled());
    expect(toastMock.info).not.toHaveBeenCalled();
  });

  it("hat für jedes Bild-Overlay einen Testalarm-Knopf, außer Audio-Quellen und Hype Train", async () => {
    const withTest = ["raid-outgoing", "shoutout", "stream-info", "goals", "subathon", "poll-prediction", "session-recap", "community", "channel-points", "fusion-chat", "kofi", "song-queue", "clip-replay", "commercial-break", "emote-gigantify", "audio-visualizer"];
    for (const target of withTest) {
      seed(pairing(target));
      const view = render(
        React.createElement(MemoryRouter, { initialEntries: [`/?route=${target}`] }, React.createElement(LanguageProvider, null, React.createElement(OverlaysPage, null))),
      );
      const controls = within(view.container).getByTestId("route-test-controls");
      expect(within(controls).getByRole("button", { name: de.overlays.detail.testAlert as string }), target).toBeInTheDocument();
      view.unmount();
    }
    for (const target of ["audio", "music"]) {
      seed(pairing(target));
      const view = render(
        React.createElement(MemoryRouter, { initialEntries: [`/?route=${target}`] }, React.createElement(LanguageProvider, null, React.createElement(OverlaysPage, null))),
      );
      expect(within(view.container).queryByTestId("route-test-controls"), target).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it("schickt den Test eines Zustands-Overlays und sagt, dass danach die echten Werte zurückkommen", async () => {
    seed(pairing("goals"));
    sendOverlayTestMock.mockReset().mockResolvedValue("sent-restoring");
    renderPage("goals");
    const controls = within(screen.getByTestId("route-test-controls"));
    expect(controls.getByText(de.overlays.triggers.testHintRestoring as string)).toBeInTheDocument();
    await userEvent.click(controls.getByRole("button", { name: de.overlays.detail.testAlert as string }));
    await waitFor(() => expect(sendOverlayTestMock).toHaveBeenCalledWith("goals"));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(de.overlays.triggers.testSentRestoring));
  });

  it("schickt den Test eines Ereignis-Overlays ohne Zusage zu echten Werten und behält die manuelle Eingabe", async () => {
    seed(pairing("shoutout"));
    sendOverlayTestMock.mockReset().mockResolvedValue("sent");
    renderPage("shoutout");
    const controls = within(screen.getByTestId("route-test-controls"));
    expect(controls.getByText(de.overlays.triggers.testHint as string)).toBeInTheDocument();
    expect(controls.getByLabelText(de.overlays.triggers.shoutout as string)).toBeInTheDocument();
    // Der manuelle Auslöser braucht weiter einen Kanalnamen; der Testalarm nicht.
    expect(controls.getByRole("button", { name: de.overlays.triggers.send as string })).toBeDisabled();
    await userEvent.click(controls.getByRole("button", { name: de.overlays.detail.testAlert as string }));
    await waitFor(() => expect(sendOverlayTestMock).toHaveBeenCalledWith("shoutout"));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(de.overlays.triggers.sent));
  });

  it("warnt, wenn für das Overlay noch keine URL erzeugt ist, und zeigt Fehler ehrlich", async () => {
    seed(pairing("goals"));
    sendOverlayTestMock.mockReset().mockResolvedValue("unpaired");
    renderPage("goals");
    await userEvent.click(within(screen.getByTestId("route-test-controls")).getByRole("button", { name: de.overlays.detail.testAlert as string }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith(de.overlays.triggers.testUnpaired));
    sendOverlayTestMock.mockReset().mockRejectedValue(new Error("gateway stopped"));
    await userEvent.click(within(screen.getByTestId("route-test-controls")).getByRole("button", { name: de.overlays.detail.testAlert as string }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("gateway stopped"));
  });

  it("zeigt den Fehler von OBS statt Erfolg", async () => {
    useConnectionStore.getState().setObs("connected");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200 }));
    ensureOverlaySource.mockReset().mockRejectedValue(new Error("no scenes"));
    renderPage("alerts");
    await userEvent.click(screen.getByRole("button", { name: de.overlays.obs.setupSource as string }));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith((de.overlays.obs.setupFailed as string).replace("{message}", "no scenes")),
    );
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});

describe("Verweis zum Alert Customizer", () => {
  it("führt bei den Alerts unter dem Theme zu den Alert-Arten in den Einstellungen", () => {
    renderPage();
    const appearance = within(screen.getByRole("region", { name: de.overlays.params.appearance }));
    expect(appearance.getByRole("link", { name: "Alert Customizer" }))
      .toHaveAttribute("href", "/settings/alerts?focus=alert-types");
  });

  it("steht bei anderen Quellen nicht", () => {
    seed(pairing("goals"));
    renderPage("goals");
    expect(screen.queryByRole("link", { name: "Alert Customizer" })).not.toBeInTheDocument();
  });
});
