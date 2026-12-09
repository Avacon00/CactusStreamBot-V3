// @vitest-environment jsdom
/**
 * Navigations-Guard im echten Router-Gerüst (Welle 13, Briefing md:176).
 *
 * `useBlocker` gibt es nur im Data-Router, deshalb wird hier ein
 * `createMemoryRouter` mit zwei Routen montiert — dieselbe Form, die
 * `src/App.tsx` für die App nutzt. Geprüft wird der komplette Ablauf, nicht
 * nur die Funktion: Blockieren → Drubleiben / Verwerfen / Speichern, und zwar
 * Speichern in beiden Ausgängen (Erfolg UND Fehlschlag — der Fehlschlag darf
 * den Guard nicht lösen).
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import * as React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, Outlet, RouterProvider, createMemoryRouter } from "react-router";
import { DEFAULT_APPEARANCE, DEFAULT_AUDIO, type AppSettings } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useSettingsStore } from "@/stores/useSettingsStore";

const { settingsRepo } = vi.hoisted(() => ({
  settingsRepo: { getAll: vi.fn(), set: vi.fn(), setMany: vi.fn() },
}));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo }));

import { UnsavedChangesGuard } from "./unsaved-changes-guard";

const PERSISTED: AppSettings = {
  appearance: { ...DEFAULT_APPEARANCE },
  audio: { ...DEFAULT_AUDIO },
  dashboard: { layout: [] },
};

/** Dirty-Muster wie in appearance-section: ein Feld vom Bestand abweicht. */
const EDITED: AppSettings = {
  ...PERSISTED,
  appearance: { ...PERSISTED.appearance, fontSize: 125 },
};

function seed(dirty: boolean): void {
  useSettingsStore.setState({
    settings: PERSISTED,
    draft: dirty ? EDITED : PERSISTED,
    isDirty: dirty,
    saveError: null,
    loading: false,
    error: null,
  });
}

/** Dieselbe Anordnung wie die Root-Layout-Route der App: Guard über den Seiten. */
function GuardedLayout(): React.JSX.Element {
  return (
    <>
      <UnsavedChangesGuard />
      <Outlet />
    </>
  );
}

function PageOne(): React.JSX.Element {
  return (
    <div>
      <h1>Seite eins</h1>
      <Link to="/zwei">nach zwei</Link>
      <Link to="/">bei eins bleiben</Link>
    </div>
  );
}

function PageTwo(): React.JSX.Element {
  return (
    <div>
      <h1>Seite zwei</h1>
    </div>
  );
}

function renderGuarded(pageOne: React.ReactNode = <PageOne />): ReturnType<typeof createMemoryRouter> {
  const router = createMemoryRouter(
    [
      {
        element: <GuardedLayout />,
        children: [
          { path: "/", element: pageOne },
          { path: "/zwei", element: <PageTwo /> },
        ],
      },
    ],
    { initialEntries: ["/"] },
  );
  render(
    <LanguageProvider>
      <RouterProvider router={router} />
    </LanguageProvider>,
  );
  return router;
}

/** jsdom-Infrastruktur für Radix-Dialoge — Muster aus confirm-dialog.test.tsx. */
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
  settingsRepo.setMany.mockReset();
  settingsRepo.setMany.mockResolvedValue(undefined);
  settingsRepo.getAll.mockReset();
  settingsRepo.getAll.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  useSettingsStore.setState({ settings: null, draft: null, isDirty: false, saveError: null });
});

describe("Navigations-Guard (§176, Blocker)", () => {
  it("hält eine Navigation mit dirty Draft auf und fragt Speichern/Verwerfen/Abbrechen", async () => {
    seed(true);
    const router = renderGuarded();
    const user = userEvent.setup();

    await user.click(screen.getByRole("link", { name: "nach zwei" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveAccessibleName("Ungespeicherte Änderungen");
    // Navigation fand nicht statt: Router steht noch auf der alten Route.
    expect(router.state.location.pathname).toBe("/");
    // Der modale Dialog versteckt den Rest der App (aria-hidden) — die Seite
    // ist deshalb per Text erreichbar, nicht per Rolle.
    expect(screen.getByText("Seite eins")).toBeTruthy();
    expect(screen.queryByText("Seite zwei")).toBeNull();
    // Und der Entwurf ist unangetastet — die Frage entscheidet noch niemand.
    expect(useSettingsStore.getState().isDirty).toBe(true);
    expect(useSettingsStore.getState().draft).toBe(EDITED);
    expect(settingsRepo.setMany).not.toHaveBeenCalled();
  });

  it("Abbrechen (Drubleiben) schließt die Frage und behält Seite und Entwurf", async () => {
    seed(true);
    const router = renderGuarded();
    const user = userEvent.setup();

    await user.click(screen.getByRole("link", { name: "nach zwei" }));
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "Abbrechen" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(router.state.location.pathname).toBe("/");
    expect(screen.getByRole("heading", { name: "Seite eins" })).toBeTruthy();
    expect(useSettingsStore.getState().isDirty).toBe(true);
    expect(useSettingsStore.getState().draft).toBe(EDITED);
  });

  it("Verwerfen setzt den Draft auf den Bestand zurück und lässt die Navigation zu", async () => {
    seed(true);
    const router = renderGuarded();
    const user = userEvent.setup();

    await user.click(screen.getByRole("link", { name: "nach zwei" }));
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "Verwerfen" }));

    await screen.findByRole("heading", { name: "Seite zwei" });
    expect(router.state.location.pathname).toBe("/zwei");
    const state = useSettingsStore.getState();
    expect(state.isDirty).toBe(false);
    expect(state.draft).toBe(PERSISTED); // resetDraft, nicht wegwerfen-ins-Leere
    expect(settingsRepo.setMany).not.toHaveBeenCalled(); // verwerfen persistiert nichts
  });

  it("FEHLGESCHLAGENES Speichern löst den Guard nicht: Fehler sichtbar, Seite bleibt (md:176)", async () => {
    seed(true);
    settingsRepo.setMany.mockRejectedValue(new Error("database is locked"));
    const router = renderGuarded();
    const user = userEvent.setup();

    await user.click(screen.getByRole("link", { name: "nach zwei" }));
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "Speichern" }));

    // Dialog bleibt offen und zeigt den Fehler statt eines Erfolgs.
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("database is locked");
    expect(router.state.location.pathname).toBe("/");
    expect(screen.getByText("Seite eins")).toBeTruthy();
    const state = useSettingsStore.getState();
    expect(state.isDirty).toBe(true); // Save-Fehler behält den Draft (§06)
    expect(state.saveError).toBe("database is locked");

    // Zweiter Versuch nach dem Fehler: jetzt klappt Speichern UND freigeben.
    settingsRepo.setMany.mockResolvedValue(undefined);
    await user.click(screen.getByRole("button", { name: "Speichern" }));

    await screen.findByRole("heading", { name: "Seite zwei" });
    expect(router.state.location.pathname).toBe("/zwei");
    expect(useSettingsStore.getState().isDirty).toBe(false);
    expect(settingsRepo.setMany).toHaveBeenCalledTimes(2);
  });

  it("ganz ohne dirty Draft gibt der Blocker die Navigation sofort frei", async () => {
    seed(false);
    const router = renderGuarded();
    const user = userEvent.setup();

    await user.click(screen.getByRole("link", { name: "nach zwei" }));

    await screen.findByRole("heading", { name: "Seite zwei" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.state.location.pathname).toBe("/zwei");
  });

  it("Klick auf das bereits aktive Ziel fragt nicht (die Seite bleibt gemountet)", async () => {
    seed(true);
    const router = renderGuarded();
    const user = userEvent.setup();

    await user.click(screen.getByRole("link", { name: "bei eins bleiben" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.state.location.pathname).toBe("/");
    expect(useSettingsStore.getState().isDirty).toBe(true);
  });

  it("Zurück im Verlauf (POP) ist ebenfalls eine Navigation und wird gehalten", async () => {
    seed(false);
    const router = renderGuarded();
    const user = userEvent.setup();

    // Erst sauber nach /zwei, dann Dirty-Entwurf anlegen und zurück wollen.
    await user.click(screen.getByRole("link", { name: "nach zwei" }));
    await screen.findByRole("heading", { name: "Seite zwei" });
    seed(true);

    router.navigate(-1);
    await screen.findByRole("dialog");
    expect(router.state.location.pathname).toBe("/zwei");
    expect(useSettingsStore.getState().isDirty).toBe(true);

    await user.click(screen.getByRole("button", { name: "Verwerfen" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    await screen.findByRole("heading", { name: "Seite eins" });
  });
});

describe("Externes Dirty-Registry (useRegisterDirty)", () => {
  it("blockiert Navigation bei externem Formular-Dirty-Status und speichert über onSave", async () => {
    seed(false);
    const { useState } = await import("react");
    const { useRegisterDirty } = await import("../../stores/useUnsavedStore");
    let saved = 0;
    let reset = 0;

    function ExternalDirtyPage(): React.JSX.Element {
      const [dirty, setDirty] = useState(true);
      useRegisterDirty("ext.form", dirty, {
        onSave: async () => {
          saved += 1;
          setDirty(false);
          return true;
        },
        onReset: () => {
          reset += 1;
          setDirty(false);
        },
      });
      return (
        <div>
          <h1>Seite eins</h1>
          <Link to="/zwei">nach zwei</Link>
        </div>
      );
    }

    const router = renderGuarded(<ExternalDirtyPage />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("link", { name: "nach zwei" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveAccessibleName("Ungespeicherte Änderungen");
    expect(router.state.location.pathname).toBe("/");

    await user.click(screen.getByRole("button", { name: "Speichern" }));

    await screen.findByRole("heading", { name: "Seite zwei" });
    expect(router.state.location.pathname).toBe("/zwei");
    expect(saved).toBe(1);
    expect(reset).toBe(0);
  });
});
