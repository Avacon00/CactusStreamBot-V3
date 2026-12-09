// @vitest-environment jsdom
/**
 * App-Shell nach der Data-Router-Migration (Welle 13).
 *
 * Der Dialog liegt im Root-Layout. Der Audio-Layer lebt im scrollbaren
 * AppShell-Inhalt und behält seine DOM-Identität beim Wechsel zwischen Fachseiten.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { RouterProvider, createMemoryRouter, matchRoutes, type RouteObject } from "react-router";
import { AppShell } from "@/components/layout/app-shell";
import { StrictMode, useContext } from "react";
import type { SongRequest } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { ThemeProvider } from "@/components/theme-provider";
import { WizardNavigationContext } from "@/lib/wizard-progress";
import { useSongRequestStore } from "@/stores/useSongRequestStore";

const { runtime, settingsRepo } = vi.hoisted(() => ({
  runtime: {
    dbReady: true,
    dbError: null as string | null,
    closeRequest: {
      open: true,
      trayAvailable: true,
      isDirty: false,
      onOpenChange: (_open: boolean) => undefined,
    },
  },
  settingsRepo: { getAll: vi.fn(), set: vi.fn(), setMany: vi.fn() },
}));

// Die Laufzeit ist Welle-12-Territorium und hier nicht Gegenstand: sie wird
// durch ihre Rückgabe ersetzt, damit kein DB-/Tauri-/Chat-Bootstrap läuft.
vi.mock("@/components/layout/app-sidebar", () => ({ AppSidebar: () => null, NAV_ITEMS: [] }));
vi.mock("@/hooks/use-app-runtime", () => ({ useAppRuntime: () => runtime }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo }));
vi.mock("@/pages/SetupWizard", () => ({
  default: function WizardMock() {
    const navigation = useContext(WizardNavigationContext);
    return (
      <>
        <button type="button" onClick={() => navigation?.onExit("completed")}>Ersteinrichtung abschließen</button>
        <button type="button" onClick={() => navigation?.onExit("deferred")}>Einrichtung später fortsetzen</button>
      </>
    );
  },
}));

import { APP_ROUTES, AppRoot } from "@/App";

const CURRENT: SongRequest = {
  id: "sr-1",
  provider: "youtube",
  videoId: "dQw4w9WgXcQ",
  title: "Laufender Titel",
  channelTitle: "Kanal",
  requestedBy: { userId: "u1", displayName: "Viewer1" },
  state: "playing",
  queuedAtMs: 1,
};

/** Dieselbe Form wie APP_ROUTES: Root-Layout darüber, Seiten als Kinder. */
const STUB_ROUTES: RouteObject[] = [
  {
    element: <AppRoot />,
    children: [
      {
        element: <AppShell />,
        children: [
          { path: "/", element: <h1>Dashboard-Stub</h1> },
          { path: "/settings", element: <h1>Settings-Stub</h1> },
        ],
      },
      { path: "/wizard", element: <h1>Wizard-Stub</h1> },
    ],
  },
];

function renderRoot(initialPath: string, strict = false): ReturnType<typeof createMemoryRouter> {
  const router = createMemoryRouter(STUB_ROUTES, { initialEntries: [initialPath] });
  const app = <LanguageProvider><ThemeProvider><RouterProvider router={router} /></ThemeProvider></LanguageProvider>;
  render(strict ? <StrictMode>{app}</StrictMode> : app);
  return router;
}

beforeAll(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  // YouTube-Iframe-API simulieren, damit der Audio-Layer kein echtes Script
  // nachlädt. onReady wird bewusst nie ausgelöst — für die Position des Layers
  // ist der Player-Aufbau egal, der Knoten existiert mit aktivem Titel.
  const w = window as unknown as { YT?: { Player: new (el: unknown, opts: unknown) => unknown } };
  w.YT = {
    Player: class {
      loadVideoById(): void {}
      playVideo(): void {}
      pauseVideo(): void {}
      destroy(): void {}
    } as new (el: unknown, opts: unknown) => unknown,
  };
});

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  runtime.dbError = null;
  runtime.closeRequest.open = true;
  runtime.closeRequest.isDirty = false;
  settingsRepo.getAll.mockReset();
  // Wizard abgeschlossen: der Start-Redirect der App soll hier nicht eingreifen.
  settingsRepo.getAll.mockResolvedValue({ "wizard.completed": true });
  useSongRequestStore.setState({ current: CURRENT, isPlaying: true });
});

afterEach(() => {
  cleanup();
  useSongRequestStore.setState({ current: null, isPlaying: false });
});

describe("Fenster-Ebene nach der Router-Migration", () => {
  // Radix versteckt den Inhalt hinter dem modalen Dialog (aria-hidden) — die
  // Seite ist deshalb per Text-Query erreichbar, der Dialog selbst per Rolle.
  it("Beenden-Dialog und Audio-Layer hängen über dem Dashboard", async () => {
    renderRoot("/");
    expect(await screen.findByText("Dashboard-Stub")).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "CactusStreamBot beenden?" })).toBeTruthy();
    expect(screen.getByTestId("persistent-audio-layer")).toBeTruthy();
  });

  it("Beenden-Dialog wirkt auch im Setup-Wizard (Welle 12, außerhalb der Seiten)", async () => {
    renderRoot("/wizard");
    expect(await screen.findByText("Wizard-Stub")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "CactusStreamBot beenden?" })).toBeTruthy();
  });

  it("Seitenwechsel baut Audio-Layer und Beenden-Dialog nicht neu auf", async () => {
    const router = renderRoot("/");
    await screen.findByText("Dashboard-Stub");
    const audioNode = screen.getByTestId("persistent-audio-layer");
    const dialogNode = screen.getByRole("dialog");

    await act(async () => {
      router.navigate("/settings");
    });

    expect(screen.getByText("Settings-Stub")).toBeTruthy();
    // Identität, nicht nur Existenz: ein neuer Knoten wäre ein Remount und
    // würde die Wiedergabe unterbrechen (§16).
    expect(screen.getByTestId("persistent-audio-layer")).toBe(audioNode);
    expect(screen.getByRole("dialog")).toBe(dialogNode);
  });

  it("zeigt unter StrictMode die Ersteinrichtung vor dem Dashboard", async () => {
    runtime.closeRequest.open = false;
    settingsRepo.getAll.mockResolvedValue({});
    renderRoot("/", true);
    expect(screen.queryByText("Dashboard-Stub")).toBeNull();
    const finish = await screen.findByRole("button", { name: "Ersteinrichtung abschließen" });
    expect(screen.queryByText("Dashboard-Stub")).toBeNull();
    act(() => finish.click());
    expect(await screen.findByText("Dashboard-Stub")).toBeVisible();
  });

  it("öffnet nach dem Unterbrechen und einem Neustart das Dashboard und lässt die Wizard-Route erreichbar", async () => {
    runtime.closeRequest.open = false;
    settingsRepo.getAll.mockResolvedValue({});
    renderRoot("/");
    const defer = await screen.findByRole("button", { name: "Einrichtung später fortsetzen" });
    act(() => defer.click());
    expect(await screen.findByText("Dashboard-Stub")).toBeVisible();
    cleanup();

    settingsRepo.getAll.mockResolvedValue({
      "wizard.lastStep": "obs",
      "wizard.progress": { selectedPlatforms: ["obs"], reachedSteps: ["platforms", "security", "obs"], skippedSteps: ["security"], deferred: true },
    });
    const router = renderRoot("/", true);
    expect(await screen.findByText("Dashboard-Stub")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Ersteinrichtung abschließen" })).toBeNull();
    await act(async () => router.navigate("/wizard"));
    expect(screen.getByText("Wizard-Stub")).toBeVisible();
  });

  it("DB-Fehlerbanner bleibt sichtbar (§08)", () => {
    // Ohne offenen Dialog ist der Rest der App nicht aria-hidden, sondern
    // direkt bedienbar — so soll das Banner auch erreicht werden können.
    runtime.closeRequest.open = false;
    runtime.dbError = "database schema is missing";
    renderRoot("/");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("database schema is missing");
  });
});

describe("Routentabelle (§07)", () => {
  function pathsOf(routes: readonly RouteObject[]): string[] {
    return routes
      .flatMap((route) => (route.children ? [route.path, ...pathsOf(route.children)] : [route.path]))
      .filter((path): path is string => path !== undefined);
  }

  it("Root-Layout ist pfadlos und matcht damit jeden Pfad inklusive /wizard", () => {
    expect(APP_ROUTES).toHaveLength(1);
    expect(APP_ROUTES[0]?.path).toBeUndefined();
    expect(pathsOf(APP_ROUTES)).toEqual([
      "/wizard",
      "/",
      "/commands",
      "/actions",
      "/moderation",
      "/community",
      "/stats",
      "/soundboard",
      "/overlays",
      "/settings",
      "/settings/:section",
      "*",
    ]);
  });

  it("jeder Pfad matchet die Seiten-Route unter der Fenster-Ebene", () => {
    // Die Match-Kette MUSS mit dem Root-Layout beginnen (dort sitzen Audio-Layer,
    // Beenden-Dialog und Guard) und so tief sein, wie die Route verschachtelt ist:
    // /wizard = 2 (Root + Wizard), die Seiten unter AppShell = 3 (Root + Shell + Seite).
    const cases: Array<[string, number]> = [
      ["/", 3],
      ["/commands", 3],
      ["/settings", 3],
      ["/settings/tts", 3],
      ["/wizard", 2],
      ["/unbekannte-route", 3], // Catch-all unter AppShell
    ];
    for (const [path, depth] of cases) {
      const matches = matchRoutes(APP_ROUTES, path);
      expect(matches, path).not.toBeNull();
      expect(matches?.length, path).toBe(depth);
      expect(matches?.[0]?.route.path, path).toBeUndefined(); // Root-Layout
    }
  });
});

