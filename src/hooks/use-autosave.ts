/**
 * Entwurfs-Autosave (§06): Der dirty Settings-Entwurf wird nach 2 s Ruhe
 * zusätzlich in localStorage gesichert — nach Absturz/Neustart wird er
 * EHRLICH wiederhergestellt (Konsole-Hinweis; der Bestand in der DB bleibt
 * unberührt, der Entwurf ist erneut dirty und muss bewusst gespeichert
 * werden). Erfolgloses Speichern verliert so höchstens die letzten 2 s.
 *
 * Semantik:
 * - isDirty → true: Sicherung nach Debounce schreiben.
 * - isDirty → false (save() erfolgreich ODER resetDraft): Sicherung löschen
 *   — ein gespeicherter/verworfener Entwurf darf nicht als „ungespeichert"
 *   wiederauferstehen (§06: Erfolg erst nach Persistenz, dann ist der
 *   localStorage-Stand überholt).
 * - Restore NUR auf gültig geparste, feldweise gegen die geladenen Settings
 *   gemergte Entwürfe; unlesbarer Müll wird verworfen (Warnung) — keine
 *   halben Formen im Draft.
 * - localStorage kann in manchen Webview-Konfigurationen werfen (Quota/
 *   Privacy) — alle Zugriffe try/catch, Autosave ist ein Sicherheitsnetz,
 *   kein kritischer Pfad.
 *
 * Kein Service→Store-Verstoß: Hooks-Schicht, Store bleibt rein.
 */

import * as React from "react";
import type { AppSettings, DashboardWidget } from "@cactus/contracts";
import { ACCENT_IDS, isGlassLevel } from "@cactus/contracts";
import { useSettingsStore } from "@/stores/useSettingsStore";

const STORAGE_KEY = "cactus.settings.draft.v3";
const DEBOUNCE_MS = 2000;

let restoreAttempted = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function clearSaveTimer(): void {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
}

function removeStoredDraft(): void {
  clearSaveTimer();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (err) {
    console.warn("[autosave] localStorage remove failed:", err);
  }
}

function scheduleDraftWrite(draft: AppSettings): void {
  clearSaveTimer();
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
    } catch (err) {
      console.warn("[autosave] draft write failed:", err);
    }
  }, DEBOUNCE_MS);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Defensiver Merge: jedes Feld nur übernehmen, wenn Form UND Wertebereich
 * stimmen; sonst bleibt der geladene Bestand stehen. Keine erfundenen Werte.
 */
function parseDraft(raw: string, base: AppSettings): AppSettings | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;

  const app = isRecord(parsed.appearance) ? parsed.appearance : {};
  const aud = isRecord(parsed.audio) ? parsed.audio : {};
  const dash = isRecord(parsed.dashboard) ? parsed.dashboard : {};

  const theme = app.theme;
  const accent = app.accent;
  const language = app.language;
  const fontSize = app.fontSize;
  const previewVolume = aud.previewVolume;

  return {
    appearance: {
      theme: theme === "light" || theme === "dark" || theme === "system" ? theme : base.appearance.theme,
      accent: ACCENT_IDS.some((id) => id === accent) ? (accent as AppSettings["appearance"]["accent"]) : base.appearance.accent,
      language: language === "de" || language === "en" ? language : base.appearance.language,
      fontSize:
        typeof fontSize === "number" && Number.isFinite(fontSize) && fontSize >= 50 && fontSize <= 200
          ? fontSize
          : base.appearance.fontSize,
      reducedMotion:
        typeof app.reducedMotion === "boolean" ? app.reducedMotion : base.appearance.reducedMotion,
      glassLevel: isGlassLevel(app.glassLevel) ? app.glassLevel : base.appearance.glassLevel,
      cactusMotion: typeof app.cactusMotion === "boolean" ? app.cactusMotion : base.appearance.cactusMotion,
      cactusCursor: typeof app.cactusCursor === "boolean" ? app.cactusCursor : base.appearance.cactusCursor,
    },
    audio: {
      ...(typeof aud.outputDeviceId === "string"
        ? { outputDeviceId: aud.outputDeviceId }
        : base.audio.outputDeviceId !== undefined
          ? { outputDeviceId: base.audio.outputDeviceId }
          : {}),
      monitoringEnabled:
        typeof aud.monitoringEnabled === "boolean" ? aud.monitoringEnabled : base.audio.monitoringEnabled,
      obsRoutingEnabled:
        typeof aud.obsRoutingEnabled === "boolean" ? aud.obsRoutingEnabled : base.audio.obsRoutingEnabled,
      previewVolume:
        typeof previewVolume === "number" && Number.isFinite(previewVolume) && previewVolume >= 0 && previewVolume <= 1
          ? previewVolume
          : base.audio.previewVolume,
    },
    dashboard: {
      layout: Array.isArray(dash.layout)
        ? (dash.layout as unknown as DashboardWidget[])
        : base.dashboard.layout,
    },
  };
}

/** Einmalig pro App-Lauf: gesicherten Entwurf nach Settings-Load anbieten. */
function tryRestore(): void {
  if (restoreAttempted) return;
  const store = useSettingsStore.getState();
  if (store.settings === null) return; // Load läuft noch — nächster Zustandswechsel
  restoreAttempted = true;

  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch (err) {
    console.warn("[autosave] localStorage read failed:", err);
    return;
  }
  if (raw === null) return;

  const restored = parseDraft(raw, store.settings);
  if (restored === null) {
    console.warn("[autosave] stored draft unreadable — discarded");
    removeStoredDraft();
    return;
  }
  // Ehrlicher Hinweis statt stiller Magie: Entwurf ist wieder dirty.
  console.info("[autosave] unsaved settings draft restored from localStorage");
  useSettingsStore.setState({ draft: restored, isDirty: true, saveError: null });
}

export function useSettingsAutosave(dbReady: boolean): void {
  React.useEffect(() => {
    if (!dbReady) return;
    tryRestore(); // Falls Settings schon geladen sind (z. B. Remount)

    const unsubscribe = useSettingsStore.subscribe(() => {
      tryRestore();
      // Den AKTUELLEN Stand lesen, nicht das Callback-Argument: tryRestore()
      // setzt isDirty=true, der äußere Aufruf arbeitete aber mit dem Zustand
      // VOR dem Restore weiter. Folge war, dass der `!isDirty`-Zweig die gerade
      // zurückgeholte Sicherung sofort wieder löschte — inklusive clearSaveTimer(),
      // das den vom inneren Aufruf geplanten Write verwarf. Der wiederhergestellte
      // Entwurf existierte dann nur im Store: Absturz/Neustart ohne erneute
      // Editierung verlor ihn genau in dem Fall, den das Netz abdecken soll
      // (Befund 11.11.).
      const state = useSettingsStore.getState();
      if (state.isDirty && state.draft !== null) {
        scheduleDraftWrite(state.draft);
      } else if (!state.isDirty) {
        removeStoredDraft(); // gespeichert oder verworfen → Sicherung ist überholt
      }
    });
    return unsubscribe;
  }, [dbReady]);
}
