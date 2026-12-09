// @vitest-environment jsdom
/**
 * DashboardLayout-Bearbeitung im Settings-DRAFT (Welle 13).
 *
 * Die Seite hielt ihren Entwurf vorher in lokalem State. Seit er im Draft liegt,
 * gilt für ihn der zentrale Ungespeicherte-Änderungen-Guard (Briefing md:176) —
 * dafür darf "Abbrechen" aber nicht den ganzen Draft leeren (der ist global und
 * trägt auch appearance-/audio-Änderungen). Beides wird hier festgehalten:
 *
 * - Umsortieren schreibt den DRAFT und macht ihn dirty, persistiert aber nichts.
 * - Abbrechen nimmt NUR das Layout zurück; der übrige Draft bleibt erhalten.
 * - Ohne Bearbeitung ist Speichern nicht angeboten (kein Erfolgs-Toast ohne
 *   tatsächliche Änderung, §06).
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { AppSettings, DashboardWidget } from "@cactus/contracts";
import { DEFAULT_APPEARANCE, DEFAULT_AUDIO } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { WizardNavigationContext, type WizardStatus } from "@/lib/wizard-progress";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useUiStore } from "@/stores/useUiStore";

const { settingsRepo, loads } = vi.hoisted(() => ({
  settingsRepo: { getAll: vi.fn(), set: vi.fn(), setMany: vi.fn() },
  loads: { recap: vi.fn(), songs: vi.fn() },
}));

vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo }));
// Die Widget-Inhalte sind nicht Gegenstand dieser Seite — und ihre Fachläufe
// (Chat, Queue, Verbindungen) würden hier nur Tauri brauchen.
vi.mock("@/components/dashboard/widgets", () => ({
  WIDGET_COMPONENTS: {
    "connection-status": () => <h3>Verbindungen</h3>,
    chat: () => null,
    "song-queue": () => null,
    "session-info": () => (
      <div className="dashboard-widget-card">
        <div data-testid="session-header">
          <h3>Session</h3>
          <button type="button">Eigene Aktion</button>
        </div>
        <p>Karteninhalt</p>
      </div>
    ),
    "alerts-preview": () => null,
    "activity-feed": () => <h3>Letzte Aktivitäten</h3>,
    "soundboard-quick": () => <h3>Soundboard-Schnellzugriff</h3>,
    goals: () => null,
    "obs-stats": () => <h3>OBS-Statistik</h3>,
    "system-load": () => <h3>Systemauslastung</h3>,
    "hype-train": () => <h3>Hype Train</h3>,
    "session-kpi": () => <h3>Session-KPI</h3>,
    "stream-info": () => <h3>Stream-Infos</h3>,
    "quick-actions": () => <h3>Schnellaktionen</h3>,
    "live-queues": () => <h3>Mod &amp; TTS</h3>,
    "chat-moderation": () => null,
    "automod-queue": () => null,
    "shoutout-raid": () => null,
  },
}));
vi.mock("@/stores/useCommunityStore", () => ({
  useCommunityStore: (selector: (s: { loadRecap: unknown }) => unknown) => selector({ loadRecap: loads.recap }),
}));
vi.mock("@/stores/useSongRequestStore", () => ({
  useSongRequestStore: (selector: (s: { load: unknown }) => unknown) => selector({ load: loads.songs }),
}));

import DashboardPage from "@/pages/DashboardPage";

const W_CHAT: DashboardWidget = { id: "w-chat", kind: "chat", x: 0, y: 0, w: 4, h: 6 };
const W_GOALS: DashboardWidget = { id: "w-goals", kind: "goals", x: 4, y: 6, w: 4, h: 4 };

function settingsWith(layout: DashboardWidget[], appearanceFont: number): AppSettings {
  return {
    appearance: { ...DEFAULT_APPEARANCE, fontSize: appearanceFont },
    audio: { ...DEFAULT_AUDIO },
    dashboard: { layout },
  };
}

/** Bestand + identischer, NICHT dirty Draft — der Normalzustand nach dem Laden. */
function seed(layout: DashboardWidget[]): void {
  const settings = settingsWith(layout, 100);
  useSettingsStore.setState({ settings, draft: settings, isDirty: false, saveError: null, loading: false, error: null });
}

function layoutOf(value: AppSettings | null): string {
  return (value?.dashboard.layout ?? []).map((w) => w.id).join(",");
}

beforeAll(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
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
  settingsRepo.getAll.mockReset();
  settingsRepo.getAll.mockResolvedValue({});
  settingsRepo.setMany.mockReset();
  settingsRepo.setMany.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  useSettingsStore.setState({ settings: null, draft: null, isDirty: false, saveError: null });
  useUiStore.setState({ dashboardHeroOpen: true });
});

function renderPage(status: WizardStatus = "completed"): void {
  render(
    <LanguageProvider>
      <WizardNavigationContext.Provider value={{ status, onExit: vi.fn() }}>
        <MemoryRouter><DashboardPage /></MemoryRouter>
      </WizardNavigationContext.Provider>
    </LanguageProvider>,
  );
}

describe("Umstellung auf das Prototyp-Layout", () => {
  it("ersetzt ein altes gespeichertes Layout ohne V3-Widgets einmalig durch die sieben Prototyp-Widgets", async () => {
    const old: DashboardWidget[] = ["chat", "activity-feed", "soundboard-quick", "connection-status", "goals"].map(
      (kind, i) => ({ id: `old-${i}`, kind: kind as DashboardWidget["kind"], x: 0, y: i, w: 8, h: 4 }),
    );
    seed(old);
    renderPage();
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.dashboard.layout.map((w) => w.kind)).toEqual([
        "chat", "activity-feed", "hype-train", "song-queue", "connection-status", "soundboard-quick", "stream-info",
      ]),
    );
  });
});

describe("DashboardLayout im Draft (§06/§176)", () => {
  it("umsortieren schreibt den Draft und persistiert nichts", async () => {
    seed([W_CHAT, W_GOALS]);
    renderPage();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Bearbeiten" }));
    await user.click(screen.getAllByRole("button", { name: "Widget nach rechts verschieben" })[0]!);

    const state = useSettingsStore.getState();
    expect(layoutOf(state.draft)).toBe("w-goals,w-chat");
    expect(state.isDirty).toBe(true);
    // Der Bestand bleibt unverändert, ein Toast käme erst nach Persistenz (§06).
    expect(layoutOf(state.settings)).toBe("w-chat,w-goals");
    expect(settingsRepo.setMany).not.toHaveBeenCalled();
  });

  it("Abbrechen nimmt nur das Layout zurück, der übrige Draft bleibt", async () => {
    // Draft mit zwei Baustellen: Layout umsortiert UND appearance geändert.
    const settings = settingsWith([W_CHAT, W_GOALS], 100);
    useSettingsStore.setState({
      settings,
      draft: settingsWith([W_CHAT, W_GOALS], 125),
      isDirty: true,
      saveError: null,
    });
    renderPage();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Bearbeiten" }));
    await user.click(screen.getAllByRole("button", { name: "Widget nach rechts verschieben" })[0]!);
    expect(layoutOf(useSettingsStore.getState().draft)).toBe("w-goals,w-chat");

    await user.click(screen.getByRole("button", { name: "Abbrechen" }));

    const state = useSettingsStore.getState();
    expect(layoutOf(state.draft)).toBe("w-chat,w-goals"); // Layout zurück
    expect(state.draft?.appearance.fontSize).toBe(125); // appearance-Änderung bleibt
    expect(state.isDirty).toBe(true); // zu viel fragen, nie zu wenig verlieren
  });

  it("ohne tatsächliche Umsortierung ist Speichern nicht angeboten", async () => {
    seed([W_CHAT, W_GOALS]);
    renderPage();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Bearbeiten" }));

    expect(screen.getByRole("button", { name: /Speichern/ })).toBeDisabled();
    expect(settingsRepo.setMany).not.toHaveBeenCalled();
  });

  it("Bearbeiten ist ohne geladenen Bestand nicht bedienbar", () => {
    useSettingsStore.setState({ settings: null, draft: null, isDirty: false, saveError: null });
    renderPage();
    // Ohne Draft wäre jeder Griff eine No-op — der Button ist gesperrt (§06).
    expect(screen.getByRole("button", { name: "Bearbeiten" })).toBeDisabled();
  });

  it("zeigt beide neuen Widgets im Standardlayout und bietet die unterbrochene Einrichtung an", () => {
    seed([]);
    renderPage("deferred");
    expect(screen.getByRole("heading", { name: "Letzte Aktivitäten" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Soundboard-Schnellzugriff" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Einrichtung fortsetzen" })).toHaveAttribute("href", "/wizard");
    expect(settingsRepo.setMany).not.toHaveBeenCalled();
  });

  it("fügt im bestehenden Layout nur das ausgewählte Widget hinzu und speichert seine Reihenfolge", async () => {
    seed([W_CHAT, W_GOALS]);
    renderPage();
    const user = userEvent.setup();
    expect(screen.queryByRole("heading", { name: "Letzte Aktivitäten" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Soundboard-Schnellzugriff" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Bearbeiten" }));
    await user.click(screen.getByRole("button", { name: "Widget hinzufügen" }));
    await user.click(await screen.findByRole("menuitem", { name: "Aktivität" }));
    expect(screen.getByRole("heading", { name: "Letzte Aktivitäten" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Soundboard-Schnellzugriff" })).toBeNull();
    await user.click(screen.getAllByRole("button", { name: "Widget nach links verschieben" })[2]!);
    expect(settingsRepo.setMany).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().settings?.dashboard.layout).toEqual([W_CHAT, W_GOALS]);

    await user.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Bearbeiten" })).toBeVisible());
    const saved = useSettingsStore.getState().settings?.dashboard.layout;
    expect(saved).toEqual([W_CHAT, expect.objectContaining({ kind: "activity-feed" }), W_GOALS]);
    expect(settingsRepo.setMany).toHaveBeenCalledWith(expect.arrayContaining([["dashboard.layout", saved]]));
  });

  it("verwirft ein neu hinzugefügtes Widget beim Abbrechen", async () => {
    seed([W_CHAT, W_GOALS]);
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Bearbeiten" }));
    await user.click(screen.getByRole("button", { name: "Widget hinzufügen" }));
    await user.click(await screen.findByRole("menuitem", { name: "Soundboard" }));
    expect(screen.getByRole("heading", { name: "Soundboard-Schnellzugriff" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Abbrechen" }));
    expect(screen.queryByRole("heading", { name: "Soundboard-Schnellzugriff" })).toBeNull();
    expect(useSettingsStore.getState().draft?.dashboard.layout).toEqual([W_CHAT, W_GOALS]);
    expect(settingsRepo.setMany).not.toHaveBeenCalled();
  });

  it("entfernt ein Widget im Bearbeitungsmodus und kann es wieder hinzufügen", async () => {
    seed([W_CHAT, W_GOALS]);
    renderPage();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Bearbeiten" }));
    const removeGoals = screen.getByRole("button", { name: "Entfernen: Ziele" });
    expect(removeGoals).toBeEnabled();
    await user.click(removeGoals);

    expect(layoutOf(useSettingsStore.getState().draft)).toBe("w-chat");
    expect(screen.getByRole("button", { name: "Entfernen: Chat" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Widget hinzufügen" }));
    await user.click(await screen.findByRole("menuitem", { name: "Ziele" }));
    expect(useSettingsStore.getState().draft?.dashboard.layout).toEqual([
      W_CHAT,
      expect.objectContaining({ kind: "goals" }),
    ]);
  });

  it("berechnet gridRowEnd passend zur gemessenen Widget-Höhe für das Masonry-Packing", () => {
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: 245.2,
      right: 400,
      width: 400,
      height: 245.2,
      toJSON: () => ({}),
    });
    try {
      seed([W_CHAT]);
      renderPage();
      const section = screen.getByRole("region", { name: "Chat" });
      expect(section.style.gridRowEnd).toBe("span 246");
    } finally {
      rectSpy.mockRestore();
    }
  });

  it("blendet Höhenwechsel für feste Kompakt-Widgets aus und behält ihn für Listen-Widgets", async () => {
    seed([W_CHAT, { id: "w-qa", kind: "quick-actions", x: 0, y: 0, w: 4, h: 4 }]);
    renderPage();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Bearbeiten" }));

    expect(screen.getByRole("button", { name: "Höhe wechseln (Chat)" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Höhe wechseln (Schnellaktionen)" })).toBeNull();
  });

  it("stellt im Bearbeitungsmodus das Standardlayout im Draft wieder her", async () => {
    seed([W_CHAT]);
    renderPage();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Bearbeiten" }));
    await user.click(screen.getByRole("button", { name: "Standardlayout wiederherstellen" }));

    const kinds = (useSettingsStore.getState().draft?.dashboard.layout ?? []).map((w) => w.kind);
    // Standardlayout = die sieben Widgets des Prototyps.
    expect(kinds).toEqual(["chat", "activity-feed", "hype-train", "song-queue", "connection-status", "soundboard-quick", "stream-info"]);
    expect(settingsRepo.setMany).not.toHaveBeenCalled();
  });

  it("synthetisiert Modus-Widgets auch dann, wenn sie im eigenen Layout fehlen", async () => {
    seed([W_CHAT]);
    renderPage();
    const user = userEvent.setup();

    await user.click(within(screen.getByRole("group", { name: "Modus" })).getByRole("button", { name: "Setup" }));

    expect(await screen.findByRole("heading", { name: "Verbindungen" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "OBS-Statistik" })).toBeVisible();
  });
});


describe("Widgets verwalten (Fenster mit Schaltern, Prototyp)", () => {
  const W_ACT: DashboardWidget = { id: "w-act", kind: "activity-feed", x: 8, y: 0, w: 4, h: 4 };
  const W_HYPE: DashboardWidget = { id: "w-hype", kind: "hype-train", x: 8, y: 4, w: 4, h: 4 };
  const W_SND: DashboardWidget = { id: "w-snd", kind: "soundboard-quick", x: 8, y: 8, w: 4, h: 6 };

  function savedLayoutIds(): string[] {
    const call = settingsRepo.setMany.mock.calls.at(-1);
    const entry = (call?.[0] as Array<[string, unknown]> | undefined)?.find(([key]) => key === "dashboard.layout");
    return ((entry?.[1] as DashboardWidget[] | undefined) ?? []).map((widget) => widget.kind);
  }

  async function openManager(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "Widgets verwalten" }));
    return await screen.findByRole("dialog", { name: "Widgets verwalten" });
  }

  it("öffnet ein Fenster mit allen Widgets statt des Bearbeiten-Modus", async () => {
    seed([W_CHAT, W_ACT, W_HYPE]);
    renderPage();
    const user = userEvent.setup();
    const dialog = await openManager(user);
    expect(within(dialog).getByText("Steuere die Sichtbarkeit deiner Widgets in Echtzeit auf dem Dashboard.")).toBeVisible();
    expect(within(dialog).getByText("Widget-ID: hype-train")).toBeVisible();
    expect(within(dialog).getByRole("switch", { name: "Hype Train Tracker: Aktiviert" })).toBeChecked();
    expect(within(dialog).getByRole("switch", { name: "Soundboard Schnellzugriff: Deaktiviert" })).not.toBeChecked();
    // Kein Bearbeiten-Modus: die Bearbeiten-Leiste (Speichern/Abbrechen) erscheint nicht.
    expect(screen.queryByRole("button", { name: "Speichern" })).not.toBeInTheDocument();
  });

  it("blendet ein Widget in der Standard-Ansicht sofort aus und speichert das Layout", async () => {
    seed([W_CHAT, W_ACT, W_HYPE]);
    renderPage();
    const user = userEvent.setup();
    expect(screen.getByRole("heading", { name: "Hype Train", hidden: true })).toBeVisible();
    const dialog = await openManager(user);
    await user.click(within(dialog).getByRole("switch", { name: "Hype Train Tracker: Aktiviert" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Hype Train", hidden: true })).not.toBeInTheDocument());
    expect(savedLayoutIds()).toEqual(["chat", "activity-feed"]);
    expect(useSettingsStore.getState().settings?.dashboard.layout.map((widget) => widget.kind)).toEqual(["chat", "activity-feed"]);
  });

  it("fügt ein ausgeschaltetes Widget wieder hinzu und speichert", async () => {
    seed([W_CHAT, W_ACT]);
    renderPage();
    const user = userEvent.setup();
    const dialog = await openManager(user);
    await user.click(within(dialog).getByRole("switch", { name: "Soundboard Schnellzugriff: Deaktiviert" }));
    expect(await screen.findByRole("heading", { name: "Soundboard-Schnellzugriff", hidden: true })).toBeVisible();
    expect(savedLayoutIds()).toContain("soundboard-quick");
  });

  it("setzt das Layout zurück und meldet es, wenn das Speichern scheitert", async () => {
    seed([W_CHAT, W_ACT, W_HYPE]);
    settingsRepo.setMany.mockRejectedValue(new Error("db locked"));
    renderPage();
    const user = userEvent.setup();
    const dialog = await openManager(user);
    await user.click(within(dialog).getByRole("switch", { name: "Hype Train Tracker: Aktiviert" }));
    await waitFor(() => expect(settingsRepo.setMany).toHaveBeenCalled());
    await waitFor(() => expect(useSettingsStore.getState().draft?.dashboard.layout.map((widget) => widget.kind)).toEqual(["chat", "activity-feed", "hype-train"]));
  });

  it("lässt das letzte sichtbare Widget nicht ausschalten", async () => {
    seed([W_CHAT]);
    renderPage();
    const user = userEvent.setup();
    const dialog = await openManager(user);
    const last = within(dialog).getByRole("switch", { name: "Twitch Chat: Aktiviert" });
    expect(last).toBeDisabled();
    expect(within(dialog).getByText("Mindestens ein Widget muss sichtbar bleiben.")).toBeVisible();
  });

  it("blendet in einer festen Ansicht nur aus, speichert das Layout nicht und setzt beim Wechsel zurück", async () => {
    seed([W_CHAT, W_ACT, W_HYPE, W_SND]);
    renderPage();
    const user = userEvent.setup();
    const modes = within(screen.getByRole("group", { name: "Modus" }));
    await user.click(screen.getByRole("button", { name: "Einklappen" }));
    await user.click(modes.getByRole("button", { name: "Live" }));
    expect(await screen.findByRole("heading", { name: "Soundboard-Schnellzugriff", hidden: true })).toBeVisible();
    expect(screen.getByRole("button", { name: "Ausklappen" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("link", { name: "Twitch einrichten" })).toHaveAttribute("href", "/settings/accounts");
    settingsRepo.setMany.mockClear();

    const dialog = await openManager(user);
    // Hype Train gehört nicht zur Live-Ansicht: ausgeschaltet und gesperrt, mit Begründung.
    expect(within(dialog).getByRole("switch", { name: "Hype Train Tracker: Deaktiviert" })).toBeDisabled();
    expect(within(dialog).getAllByText(/In dieser Ansicht nicht vorgesehen/).length).toBeGreaterThan(0);
    expect(within(dialog).getByText(/gilt die Auswahl, bis du die Ansicht wechselst/)).toBeVisible();

    await user.click(within(dialog).getByRole("switch", { name: "Soundboard Schnellzugriff: Aktiviert" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Soundboard-Schnellzugriff", hidden: true })).not.toBeInTheDocument());
    expect(settingsRepo.setMany).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    await user.click(modes.getByRole("button", { name: "Standard" }));
    expect(await screen.findByRole("heading", { name: "Soundboard-Schnellzugriff", hidden: true })).toBeVisible();
    await user.click(modes.getByRole("button", { name: "Live" }));
    expect(await screen.findByRole("heading", { name: "Soundboard-Schnellzugriff", hidden: true })).toBeVisible();
  });
});

it("behält den Klappzustand des Stream-Headers in allen Dashboard-Ansichten bei", async () => {
  seed([W_CHAT]);
  renderPage();
  const user = userEvent.setup();
  const modes = within(screen.getByRole("group", { name: "Modus" }));

  await user.click(screen.getByRole("button", { name: "Einklappen" }));
  for (const mode of ["Live", "Setup", "Moderation", "Endscreen"]) {
    await user.click(modes.getByRole("button", { name: mode }));
    expect(screen.getByRole("button", { name: "Ausklappen" })).toHaveAttribute("aria-expanded", "false");
  }

  await user.click(screen.getByRole("button", { name: "Ausklappen" }));
  for (const mode of ["Standard", "Live", "Setup", "Moderation"]) {
    await user.click(modes.getByRole("button", { name: mode }));
    expect(screen.getByRole("button", { name: "Einklappen" })).toHaveAttribute("aria-expanded", "true");
  }
});

describe("Einklappbare Karten (Redesign v3, Etappe 2)", () => {
  const W_SESSION: DashboardWidget = { id: "w-session", kind: "session-info", x: 0, y: 0, w: 4, h: 4 };

  beforeEach(() => {
    localStorage.removeItem("cactus.dashboard.collapsed.v1");
  });

  function section(): HTMLElement {
    return document.querySelector('[data-dashboard-widget="w-session"]') as HTMLElement;
  }

  it("Umschalter klappt ein und aus und meldet aria-expanded", async () => {
    seed([W_SESSION]);
    renderPage();
    const toggle = screen.getByRole("button", { name: /Session einklappen/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(toggle);
    expect(section().getAttribute("data-collapsed")).toBe("true");
    const expand = screen.getByRole("button", { name: /Session ausklappen/ });
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(expand);
    expect(section().hasAttribute("data-collapsed")).toBe(false);
  });

  it("Klick auf die freie Kopfzeile klappt ein, Klick auf eigene Bedienelemente nicht", async () => {
    seed([W_SESSION]);
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Eigene Aktion" }));
    expect(section().hasAttribute("data-collapsed")).toBe(false);
    await userEvent.click(screen.getByText("Session"));
    expect(section().getAttribute("data-collapsed")).toBe("true");
  });

  it("der Zustand überlebt Neuladen und verändert das gespeicherte Layout nicht", async () => {
    seed([W_SESSION]);
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: /Session einklappen/ }));
    expect(JSON.parse(localStorage.getItem("cactus.dashboard.collapsed.v1") ?? "[]")).toEqual(["w-session"]);
    expect(useSettingsStore.getState().isDirty).toBe(false);
    expect(settingsRepo.setMany).not.toHaveBeenCalled();
    cleanup();
    renderPage();
    expect(section().getAttribute("data-collapsed")).toBe("true");
  });

  it("im Bearbeitungsmodus bleibt jede Karte offen und der Umschalter entfällt", async () => {
    seed([W_SESSION]);
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: /Session einklappen/ }));
    await userEvent.click(screen.getByRole("button", { name: /Bearbeiten/ }));
    expect(section().hasAttribute("data-collapsed")).toBe(false);
    expect(screen.queryByRole("button", { name: /Session (ein|aus)klappen/ })).toBeNull();
  });
});

it("uses native grid rows for the canonical layout without measured masonry spans", () => {
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0, y: 0, top: 0, left: 0, bottom: 245.2, right: 400, width: 400, height: 245.2, toJSON: () => ({}),
  });
  try {
    seed([]);
    renderPage();
    const chat = screen.getByRole("region", { name: "Chat" });
    expect(chat.style.gridRowEnd).toBe("");
    expect(chat.closest("[data-dashboard-layout]")).toHaveAttribute("data-dashboard-layout", "default");
  } finally { rectSpy.mockRestore(); }
});

it("keeps custom ordering in measured masonry instead of forcing prototype areas", () => {
  seed([W_GOALS, W_CHAT]);
  renderPage();
  const regions = screen.getAllByRole("region").filter((e) => e.hasAttribute("data-dashboard-widget"));
  expect(regions.map((e) => e.dataset.widgetTheme)).toEqual(["goals", "chat"]);
  expect(regions[0]?.closest("[data-dashboard-layout]")).toBeNull();
});

it("behält die festen Bereiche, wenn zusätzliche Widgets dazukommen, und stellt Extras als eigene Reihe darunter", () => {
  const base: DashboardWidget[] = [
    { id: "w-chat", kind: "chat", x: 0, y: 0, w: 8, h: 6 },
    { id: "w-activity", kind: "activity-feed", x: 8, y: 0, w: 4, h: 4 },
    { id: "w-hype-train", kind: "hype-train", x: 8, y: 4, w: 4, h: 4 },
    { id: "w-songs", kind: "song-queue", x: 0, y: 8, w: 4, h: 6 },
    { id: "w-conn", kind: "connection-status", x: 4, y: 8, w: 4, h: 6 },
    { id: "w-soundboard", kind: "soundboard-quick", x: 8, y: 8, w: 4, h: 6 },
    { id: "w-stream-info", kind: "stream-info", x: 0, y: 14, w: 12, h: 3 },
  ];
  seed([...base, W_GOALS]);
  renderPage();
  const regions = screen.getAllByRole("region").filter((e) => e.hasAttribute("data-dashboard-widget"));
  const goals = regions.find((e) => e.dataset.widgetTheme === "goals");
  expect(goals?.closest("[data-dashboard-layout]")).toHaveAttribute("data-dashboard-layout", "default");
  expect(goals).toHaveAttribute("data-extra", "true");
  expect(goals).toHaveAttribute("data-extra-first", "true"); // erstes Zusatz-Widget: freie Fläche unter den Stream-Infos
  expect(regions.find((e) => e.dataset.widgetTheme === "chat")?.hasAttribute("data-extra")).toBe(false);
});
