/**
 * Ungespeicherte-Änderungen-Guard bei NAVIGATION (§06, Briefing md:176 / Welle 13).
 *
 * Briefing: den Guard verlangt es „bei Navigation und Schließen". Die Schließ-Hälfte
 * ist Welle 12 (`use-close-lifecycle` + `CloseAppDialog`), diese Datei ist die
 * Navigations-Hälfte. Sie greift, bevor eine Seiten- oder Section-Route den
 * Seiten-Component unmountet und ein Entwurf damit still verloren geht.
 *
 * Warum `useBlocker`: den gibt es ausschließlich im Data-Router
 * (`createHashRouter` + `RouterProvider`), nicht im declarativen `<HashRouter>`.
 * Deshalb ist `src/App.tsx` migriert — die URL-Struktur (`#/…`) bleibt unverändert.
 *
 * Vertrag (Befund aus dem Briefing, Zeile 176):
 * - „Drubleiben" (Abbrechen/Escape/Overlay) nimmt die Navigation zurück; Seite und
 *   Entwurf bleiben unangetastet.
 * - „Verwerfen" setzt den Draft auf den Bestand zurück (`resetDraft()`) und gibt die
 *   Navigation frei.
 * - Ein FEHLGESCHLAGENES Speichern löst den Guard NICHT: der Dialog bleibt offen,
 *   der Fehler ist darin lesbar, die Navigation findet nicht statt (§06 — kein
 *   stiller Misserfolg, kein Verlust des Entwurfs).
 *
 * Der Guard liest beim Blocker-Ereignis den Settings-Draft und die
 * registrierten Formularentwürfe, wie beim App-Schließen und beforeunload.
 */

import * as React from "react";
import { createPath, matchPath, parsePath, useBlocker, type Blocker, type BlockerFunction } from "react-router";
import { useI18n } from "@/i18n";
import { isSettingsSectionId } from "@/pages/settings/section-ids";
import { isAnyUnsavedDirty, resetAllUnsaved, saveAllUnsaved } from "@/stores/useUnsavedStore";

export interface UnsavedNavigationInput {
  /** Settings-Entwurf beim Ereignis nicht gespeichert. */
  isDirty: boolean;
  /** Vollständiger Pfad der aktuellen Route (pathname+search+hash). */
  currentPath: string;
  /** Vollständiger Pfad des Ziels. */
  nextPath: string;
}

function keepsSettingsMounted(path: string): boolean {
  const match = matchPath("/settings/:section?", parsePath(path).pathname ?? "");
  if (!match) return false;
  const { section } = match.params;
  return section === undefined || isSettingsSectionId(section);
}

/** Abschnittssprünge lassen geöffnete Formulare stehen. Einklappen prüft die SettingsPage selbst. */
export function shouldBlockUnsavedNavigation(input: UnsavedNavigationInput): boolean {
  if (!input.isDirty || input.currentPath === input.nextPath) return false;
  return !(keepsSettingsMounted(input.currentPath) && keepsSettingsMounted(input.nextPath));
}

/** Aktion, die der Nutzer im Dialog gewählt hat. */
export type GuardChoice = "save" | "discard" | "cancel";
/** Was der Guard daraus folgen lässt. */
export type GuardIntent = "proceed" | "stay";

/**
 * Reine Entscheidungsregel — bewusst ohne Router und ohne Store, damit die
 * Briefing-Zeile 176 direkt testbar ist:
 * - save + bestätigte Persistenz → freigeben; save ohne Bestätigung → NICHT lösen.
 * - discard → freigeben (der Aufrufer hat den Draft vorher verworfen).
 * - cancel → bleiben.
 */
export function resolveGuardIntent(choice: GuardChoice, saveConfirmed: boolean): GuardIntent {
  switch (choice) {
    case "save":
      return saveConfirmed ? "proceed" : "stay";
    case "discard":
      return "proceed";
    case "cancel":
      return "stay";
  }
}

/** Props für `UnsavedChangesDialog` — der Guard ist der einzige Nutzer. */
export interface UnsavedChangesGuardState {
  open: boolean;
  /** Fehler-Text im Dialog, nachdem ein Speicherversuch scheiterte; sonst undefined. */
  description: string | undefined;
  onOpenChange: (open: boolean) => void;
  onSave: () => Promise<void>;
  onDiscard: () => void;
  onError: (error: unknown) => void;
}

export function useUnsavedChangesGuard(): UnsavedChangesGuardState {
  const { t } = useI18n();
  const [errorText, setErrorText] = React.useState<string | null>(null);

  const blocker = useBlocker(
    React.useCallback<BlockerFunction>(
      ({ currentLocation, nextLocation }) =>
        shouldBlockUnsavedNavigation({
          isDirty: isAnyUnsavedDirty(),
          currentPath: createPath(currentLocation),
          nextPath: createPath(nextLocation),
        }),
      [],
    ),
  );

  /**
   * Die Handler laufen nach dem Commit, deshalb reicht das Ref statt einer
   * Abhängigkeit: `proceed`/`reset` müssen den BLOCKER-Zustand des Augenblicks
   * sehen (ein Speichern ist async und endet in einer späteren Render-Runde).
   */
  const blockerRef = React.useRef<Blocker>(blocker);
  React.useEffect(() => {
    blockerRef.current = blocker;
  }, [blocker]);

  const open = blocker.state === "blocked";

  // Neue Anfrage = neuer Zustand: ein Fehler aus einer vorherigen darf nicht
  // im nächsten Dialog noch mitlaufen.
  React.useEffect(() => {
    if (!open) setErrorText(null);
  }, [open]);

  /** Führt die gewählte Absicht aus — `proceed` nur, wo der Guard sie erlaubt. */
  const settle = React.useCallback((choice: GuardChoice, saveConfirmed: boolean): void => {
    const current = blockerRef.current;
    if (resolveGuardIntent(choice, saveConfirmed) === "proceed") {
      // `proceed` existiert nur im Zustand blocked/proceeding — sonst ist die
      // Anfrage schon beantwortet und ein zweites Mal wäre ein Geister-Sprung.
      current.proceed?.();
      return;
    }
    // Bleiben: nur eine noch blockierte Navigation wird zurückgenommen. Ein
    // bereits freigegebener Vorgang (proceeding) darf nicht in einen reset
    // laufen — der Dialog schließt sich nach erfolgreichem Speichern selbst.
    if (current.state === "blocked") current.reset();
  }, []);

  const onSave = React.useCallback(
    async (): Promise<void> => {
      await saveAllUnsaved(t("settings.saveFailed"));
      // Der bestätigte Save ist maßgeblich. Die lokalen Dirty-Flags werden
      // erst beim nächsten React-Commit aktualisiert.
      settle("save", true);
    },
    [settle, t],
  );

  const onDiscard = React.useCallback((): void => {
    // Verwerfen LÖST den Guard: Settings-Draft & lokale Formulare zurücksetzen, dann freigeben.
    resetAllUnsaved();
    settle("discard", false);
  }, [settle]);

  const onOpenChange = React.useCallback(
    (next: boolean): void => {
      if (next) return; // Öffnen entscheidet allein der Blocker.
      settle("cancel", false);
    },
    [settle],
  );

  const onError = React.useCallback((error: unknown): void => {
    setErrorText(error instanceof Error ? error.message : String(error));
  }, []);

  return {
    open,
    // Kein neuer i18n-Key nötig: Körper + Bestandsmeldung + Rohtext des
    // Fehlers. Ohne Fehler bleibt der Default-Text des Dialogs stehen.
    description:
      errorText === null
        ? undefined
        : `${t("common.unsavedChangesBody")} ${t("settings.saveFailed")}: ${errorText}`,
    onOpenChange,
    onSave,
    onDiscard,
    onError,
  };
}
