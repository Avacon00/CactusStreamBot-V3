/**
 * Zentrales Register für ungespeicherte lokale Formulare (z. B. TTS, Song-Wünsche,
 * Konten, OBS, Lokale Steuerung, Cloud-Sync, Moderation Bot-Schutz).
 *
 * Ergänzt `useSettingsStore.isDirty`, damit `UnsavedChangesGuard`, `beforeunload`
 * und das App-Schließen-Lebenszyklus-Handling keinen Entwurf außerhalb von
 * `appearance`/`audio` still verwerfen (§06).
 */

import * as React from "react";
import { create } from "zustand";
import { isSettingsSectionDirty, useSettingsStore, type SettingsDraftSection } from "./useSettingsStore";

export interface UnsavedEntryHandlers {
  /** Gibt true zurück oder resolved ohne Fehler bei Erfolg; false/Error blockiert Guard-Freigabe. */
  onSave?: () => Promise<boolean | void>;
  /** Setzt den lokalen Entwurf zurück (beim Verwerfen). */
  onReset?: () => void;
}

interface UnsavedEntry {
  dirty: boolean;
  onSave?: () => Promise<boolean | void>;
  onReset?: () => void;
}

interface UnsavedStoreState {
  entries: Record<string, UnsavedEntry>;
  setEntry: (key: string, dirty: boolean, handlers?: UnsavedEntryHandlers) => void;
  removeEntry: (key: string) => void;
}

const useUnsavedStore = create<UnsavedStoreState>((set) => ({
  entries: {},
  setEntry: (key, dirty, handlers) =>
    set((state) => ({
      entries: {
        ...state.entries,
        [key]: { dirty, onSave: handlers?.onSave, onReset: handlers?.onReset },
      },
    })),
  removeEntry: (key) =>
    set((state) => {
      if (!(key in state.entries)) return state;
      const next = { ...state.entries };
      delete next[key];
      return { entries: next };
    }),
}));

/** Die Settings-Formulare registrieren ihren Abschnitt im Präfix settings.<id>. */
function dirtyEntries(section?: string): Array<[string, UnsavedEntry]> {
  const prefix = `settings.${section}`;
  return Object.entries(useUnsavedStore.getState().entries).filter(([key, entry]) =>
    entry.dirty && (section === undefined || key === prefix || key.startsWith(prefix + ".")),
  );
}

function globalDirty(section?: string): boolean {
  const { settings, draft, isDirty } = useSettingsStore.getState();
  if (section === undefined) return isDirty;
  return (section === "appearance" || section === "audio") && isSettingsSectionDirty(settings, draft, section);
}

function draftSection(section: string | undefined): SettingsDraftSection | undefined {
  return section === "appearance" || section === "audio" ? section : undefined;
}

/** Prüft globale und registrierte Entwürfe; optional nur für einen Settings-Abschnitt. */
export function isAnyUnsavedDirty(section?: string): boolean {
  return globalDirty(section) || dirtyEntries(section).length > 0;
}

/** Speichert die betroffenen Entwürfe und hält den Guard bei Fehlern offen. */
export async function saveAllUnsaved(fallbackSaveError: string, section?: string): Promise<void> {
  if (globalDirty(section)) {
    const saved = await useSettingsStore.getState().save(draftSection(section));
    if (!saved || globalDirty(section)) {
      const detail = useSettingsStore.getState().saveError ?? fallbackSaveError;
      throw new Error(detail);
    }
  }
  for (const [key, entry] of dirtyEntries(section)) {
    if (!entry.onSave || await entry.onSave() === false) throw new Error(`${fallbackSaveError} (${key})`);
  }
}

/** Verwirft nur die Entwürfe, auf die sich der offene Guard bezieht. */
export function resetAllUnsaved(section?: string): void {
  if (globalDirty(section)) useSettingsStore.getState().resetDraft(draftSection(section));
  for (const [, entry] of dirtyEntries(section)) entry.onReset?.();
}

/**
 * Bindet einen lokalen Formular-Dirty-Zustand an den globalen Navigations- & Close-Guard.
 * Stabile Handler-Refs verhindern unnötige Store-Updates pro Render.
 */
export function useRegisterDirty(key: string, dirty: boolean, handlers?: UnsavedEntryHandlers): void {
  const handlersRef = React.useRef<UnsavedEntryHandlers | undefined>(handlers);
  handlersRef.current = handlers;

  React.useEffect(() => {
    useUnsavedStore.getState().setEntry(key, dirty, {
      onSave: handlersRef.current?.onSave ? () => handlersRef.current!.onSave!() : undefined,
      onReset: handlersRef.current?.onReset ? () => handlersRef.current!.onReset!() : undefined,
    });
  }, [key, dirty]);

  React.useEffect(
    () => () => {
      useUnsavedStore.getState().removeEntry(key);
    },
    [key],
  );
}
