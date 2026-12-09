// @vitest-environment jsdom
/**
 * ConfirmDialog / UnsavedChangesDialog (§08, Befund 11.11.):
 * kontrolliertes open/onOpenChange, Fokus auf ABBRECHEN beim Öffnen,
 * Fokus-Rückgabe beim Schließen, busy-Sperre gegen Doppelklick UND gegen
 * Schließen während einer laufenden Aktion, async-Contract (schließt erst
 * nach Auflösung, bleibt bei Ablehnung offen).
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import * as React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { ConfirmDialog, UnsavedChangesDialog } from "./confirm-dialog";

/**
 * jsdom bringt PointerEvent/ResizeObserver/Capture-APIs nicht mit — Radix
 * Dialog (DismissableLayer + react-remove-scroll) erwartet sie aber.
 * Nur Test-Infrastruktur, kein Produktverhalten.
 */
beforeAll(() => {
  // Sprache deterministisch festnageln: detectAppLang() fiele sonst auf den
  // jsdom-Browser-Locale (en-US) zurück und die Label-Assertions wären
  // zufällig von der Testumgebung abhängig.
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderWithI18n(ui: React.ReactElement): void {
  render(<LanguageProvider>{ui}</LanguageProvider>);
}

/** Kontrollierte Hülle mit echtem Auslöser — nötig für die Fokus-Rückgabe. */
function Harness(props: {
  children: (open: boolean, setOpen: (next: boolean) => void) => React.ReactElement;
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Auslöser
      </button>
      {props.children(open, setOpen)}
    </>
  );
}

describe("ConfirmDialog (§08)", () => {
  it("rendert nichts, solange open=false", () => {
    renderWithI18n(
      <ConfirmDialog
        open={false}
        onOpenChange={() => undefined}
        title="Wirklich löschen?"
        confirmLabel="Löschen"
        cancelLabel="Abbrechen"
        onConfirm={() => undefined}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("zeigt Titel, Beschreibung und beide Aktionen", () => {
    renderWithI18n(
      <ConfirmDialog
        open
        onOpenChange={() => undefined}
        title="Wirklich löschen?"
        description="Dieser Schritt kann nicht rückgängig gemacht werden."
        confirmLabel="Löschen"
        cancelLabel="Abbrechen"
        variant="destructive"
        onConfirm={() => undefined}
      />,
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Wirklich löschen?")).toBeTruthy();
    expect(screen.getByText("Dieser Schritt kann nicht rückgängig gemacht werden.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Löschen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Abbrechen" })).toBeTruthy();
  });

  it("fokussiert beim Öffnen ABBRECHEN — Enter löst nicht die Bestätigung aus", async () => {
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    renderWithI18n(
      <Harness>
        {(open, setOpen) => (
          <ConfirmDialog
            open={open}
            onOpenChange={setOpen}
            title="Wirklich löschen?"
            confirmLabel="Löschen"
            cancelLabel="Abbrechen"
            variant="destructive"
            onConfirm={onConfirm}
          />
        )}
      </Harness>,
    );

    await user.click(screen.getByRole("button", { name: "Auslöser" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Abbrechen" })).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("Abbrechen ruft onOpenChange(false) auf und gibt den Fokus zurück", async () => {
    const user = userEvent.setup();
    renderWithI18n(
      <Harness>
        {(open, setOpen) => (
          <ConfirmDialog
            open={open}
            onOpenChange={setOpen}
            title="Wirklich löschen?"
            confirmLabel="Löschen"
            cancelLabel="Abbrechen"
            onConfirm={() => undefined}
          />
        )}
      </Harness>,
    );

    const trigger = screen.getByRole("button", { name: "Auslöser" });
    await user.click(trigger);
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());

    await user.click(screen.getByRole("button", { name: "Abbrechen" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Fokus-Rückgabe: Tastaturnutzer landen nicht im Nirgendwo (§08).
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("externes busy sperrt den Doppelklick auf Bestätigen", async () => {
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    renderWithI18n(
      <ConfirmDialog
        open
        onOpenChange={() => undefined}
        title="Wirklich löschen?"
        confirmLabel="Löschen"
        cancelLabel="Abbrechen"
        busy
        onConfirm={onConfirm}
      />,
    );

    const confirm = screen.getByRole("button", { name: /Löschen/ });
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Abbrechen" })).toBeDisabled();

    await user.click(confirm).catch(() => undefined);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("async onConfirm: schließt erst nach Auflösung", async () => {
    let resolveConfirm: (() => void) | undefined;
    const onConfirm = vi.fn(() => new Promise<void>((res) => { resolveConfirm = res; }));
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderWithI18n(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Sichern?"
        confirmLabel="Sichern"
        cancelLabel="Abbrechen"
        onConfirm={onConfirm}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Sichern/ }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    // Während der Aktion: busy und nicht schließbar.
    await waitFor(() => expect(screen.getByRole("button", { name: /Sichern/ })).toBeDisabled());
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    // Zweiter Klick geht ins Leere (Doppelklick-Sperre).
    await user.click(screen.getByRole("button", { name: /Sichern/ })).catch(() => undefined);
    expect(onConfirm).toHaveBeenCalledTimes(1);

    resolveConfirm?.();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("async onConfirm: bleibt bei Ablehnung offen und meldet den Fehler", async () => {
    const error = new Error("database is locked");
    const onConfirm = vi.fn(() => Promise.reject(error));
    const onError = vi.fn();
    const onOpenChange = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const user = userEvent.setup();
    renderWithI18n(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Sichern?"
        confirmLabel="Sichern"
        cancelLabel="Abbrechen"
        onConfirm={onConfirm}
        onError={onError}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Sichern/ }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith(error));
    // Kein stiller Erfolg (§06): Dialog bleibt offen, busy ist gelöst.
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByRole("dialog")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("button", { name: /Sichern/ })).not.toBeDisabled());
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("Escape schließt ohne busy und wird mit busy blockiert", async () => {
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(
      <LanguageProvider>
        <ConfirmDialog
          open
          onOpenChange={onOpenChange}
          title="Sichern?"
          confirmLabel="Sichern"
          cancelLabel="Abbrechen"
          onConfirm={() => undefined}
        />
      </LanguageProvider>,
    );

    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);

    onOpenChange.mockClear();
    rerender(
      <LanguageProvider>
        <ConfirmDialog
          open
          onOpenChange={onOpenChange}
          title="Sichern?"
          confirmLabel="Sichern"
          cancelLabel="Abbrechen"
          busy
          onConfirm={() => undefined}
        />
      </LanguageProvider>,
    );
    await user.keyboard("{Escape}");
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe("UnsavedChangesDialog (Befund 11.11.)", () => {
  it("bietet Speichern, Verwerfen und Abbrechen mit den common.*-Texten", () => {
    renderWithI18n(
      <UnsavedChangesDialog
        open
        onOpenChange={() => undefined}
        onSave={() => undefined}
        onDiscard={() => undefined}
      />,
    );
    expect(screen.getByRole("heading", { name: "Ungespeicherte Änderungen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Speichern" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Verwerfen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Abbrechen" })).toBeTruthy();
    // Die bestehende i18n-Aussage muss sichtbar sein — keine erfundene Formulierung.
    expect(screen.getByText("Du hast ungespeicherte Änderungen. Speichern oder verwerfen?")).toBeTruthy();
  });

  it("eigene Titel/Beschreibung überschreiben die Defaults", () => {
    renderWithI18n(
      <UnsavedChangesDialog
        open
        onOpenChange={() => undefined}
        onSave={() => undefined}
        onDiscard={() => undefined}
        title="Layout verwerfen?"
        description="Die Widget-Anordnung ist noch nicht gespeichert."
      />,
    );
    expect(screen.getByRole("heading", { name: "Layout verwerfen?" })).toBeTruthy();
    expect(screen.getByText("Die Widget-Anordnung ist noch nicht gespeichert.")).toBeTruthy();
  });

  it("ruft die drei Callbacks getrennt auf", async () => {
    const onSave = vi.fn();
    const onDiscard = vi.fn();
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderWithI18n(
      <UnsavedChangesDialog open onOpenChange={onOpenChange} onSave={onSave} onDiscard={onDiscard} />,
    );

    await user.click(screen.getByRole("button", { name: "Verwerfen" }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Abbrechen" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);

    await user.click(screen.getByRole("button", { name: "Speichern" }));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("fokussiert beim Öffnen Abbrechen (weder Speichern noch Verwerfen)", async () => {
    const user = userEvent.setup();
    renderWithI18n(
      <Harness>
        {(open, setOpen) => (
          <UnsavedChangesDialog open={open} onOpenChange={setOpen} onSave={() => undefined} onDiscard={() => undefined} />
        )}
      </Harness>,
    );
    await user.click(screen.getByRole("button", { name: "Auslöser" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Abbrechen" })).toHaveFocus();
  });
});
