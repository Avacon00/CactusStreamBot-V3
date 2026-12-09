/**
 * useSettingsStore (§4.4): typisierte App-Settings mit Draft-Muster (§06).
 * - Lesefehler: `error` setzen, alte Daten behalten — nie leer speichern.
 * - Save-Fehler: Draft bleibt erhalten, `saveError` wird gesetzt; Erfolg
 *   (Toast) erst, wenn save() true zurückgibt (Persistenz bestätigt).
 */

import { create } from "zustand";
import type { AppSettings, DashboardWidget, SettingsValue } from "@cactus/contracts";
import { DEFAULT_APPEARANCE, DEFAULT_AUDIO, isGlassLevel } from "@cactus/contracts";
import { settingsRepo } from "@/services/database/repositories/settings";
import { createGenerationGuard, saveDraft } from "@/lib/async-action";

const loadGuard = createGenerationGuard();

export type SettingsDraftSection = "appearance" | "audio";
type ImmediateAppearanceKey = "theme" | "fontSize" | "glassLevel" | "cactusMotion" | "cactusCursor";

export interface SettingsState {
  settings: AppSettings | null;
  draft: AppSettings | null;
  loading: boolean;
  error: string | null;
  saveError: string | null;
  isDirty: boolean;

  load: () => Promise<void>;
  update: (patch: Partial<AppSettings>) => void;
  updateAppearance: (patch: Partial<AppSettings["appearance"]>) => void;
  updateAudio: (patch: Partial<AppSettings["audio"]>) => void;
  setDashboardLayout: (layout: DashboardWidget[]) => void;
  /** Gibt true zurück, wenn persistiert — Aufrufer toastet erst dann Erfolg (§06). */
  save: (section?: SettingsDraftSection) => Promise<boolean>;
  saveAppearanceValue: <K extends ImmediateAppearanceKey>(key: K, value: AppSettings["appearance"][K]) => Promise<boolean>;
  resetDraft: (section?: SettingsDraftSection) => void;
}

/** Rohwerte aus der settings-Tabelle → typisierte AppSettings (Defaults aus contracts). */
export function composeAppSettings(raw: Record<string, SettingsValue>): AppSettings {
  const str = (key: string): string | undefined => {
    const v = raw[key];
    return typeof v === "string" ? v : undefined;
  };
  const bool = (key: string, fallback: boolean): boolean => {
    const v = raw[key];
    return typeof v === "boolean" ? v : fallback;
  };
  const num = (key: string, fallback: number): number => {
    const v = raw[key];
    return typeof v === "number" && Number.isFinite(v) ? v : fallback;
  };

  // Durchgehend Literal-Keys (Befund 11.11.): die Mischung aus
  // `SETTINGS_KEYS.appearance[0..2]` und Literalen griff still daneben, sobald
  // die Registry umsortiert wird — Index 0 wäre dann ein anderer Key gewesen.
  // Abgesichert wird die Zuordnung jetzt durch useSettingsStore.test.ts
  // (compose∘decompose verlustfrei + nur registrierte Keys).
  const theme = str("appearance.theme");
  const accent = str("appearance.accent");
  const language = str("appearance.language");
  const glassLevel = raw["appearance.glassLevel"];
  const layout = raw["dashboard.layout"];

  return {
    appearance: {
      theme: theme === "light" || theme === "dark" || theme === "system" ? theme : DEFAULT_APPEARANCE.theme,
      accent: accent === "mint" || accent === "rosa" || accent === "blau" || accent === "gelb" || accent === "lila" ? accent : DEFAULT_APPEARANCE.accent,
      language: language === "de" || language === "en" ? language : DEFAULT_APPEARANCE.language,
      fontSize: num("appearance.fontSize", DEFAULT_APPEARANCE.fontSize),
      reducedMotion: bool("appearance.reducedMotion", DEFAULT_APPEARANCE.reducedMotion),
      glassLevel: isGlassLevel(glassLevel) ? glassLevel : DEFAULT_APPEARANCE.glassLevel,
      cactusMotion: bool("appearance.cactusMotion", DEFAULT_APPEARANCE.cactusMotion),
      cactusCursor: bool("appearance.cactusCursor", DEFAULT_APPEARANCE.cactusCursor),
    },
    audio: {
      outputDeviceId: str("audio.outputDeviceId"),
      monitoringEnabled: bool("audio.monitoringEnabled", DEFAULT_AUDIO.monitoringEnabled),
      obsRoutingEnabled: bool("audio.obsRoutingEnabled", DEFAULT_AUDIO.obsRoutingEnabled),
      previewVolume: num("audio.previewVolume", DEFAULT_AUDIO.previewVolume),
    },
    dashboard: {
      layout: Array.isArray(layout) ? (layout as unknown as DashboardWidget[]) : [],
    },
  };
}

/** AppSettings → flache Key/Value-Einträge (nur registrierte Keys, §10/Registry). */
export function decomposeAppSettings(s: AppSettings): Array<[string, SettingsValue]> {
  return [
    ["appearance.theme", s.appearance.theme],
    ["appearance.accent", s.appearance.accent],
    ["appearance.language", s.appearance.language],
    ["appearance.fontSize", s.appearance.fontSize],
    ["appearance.reducedMotion", s.appearance.reducedMotion],
    ["appearance.glassLevel", s.appearance.glassLevel],
    ["appearance.cactusMotion", s.appearance.cactusMotion],
    ["appearance.cactusCursor", s.appearance.cactusCursor],
    ["audio.outputDeviceId", s.audio.outputDeviceId ?? null],
    ["audio.monitoringEnabled", s.audio.monitoringEnabled],
    ["audio.obsRoutingEnabled", s.audio.obsRoutingEnabled],
    ["audio.previewVolume", s.audio.previewVolume],
    ["dashboard.layout", s.dashboard.layout as unknown as SettingsValue],
  ];
}

/**
 * `isDirty` ist eine Behauptung über die Zukunft („es geht etwas verloren"),
 * also darf sie nicht von einem Schalter kommen, den jede Änderung setzt.
 * Verglichen wird der Entwurf mit dem BESTAND — beide Objekte entstehen aus
 * demselben Kompositions-Pfad, damit ist die Schlüsselreihenfolge stabil.
 *
 * Warum das die Klasse ist und nicht der Einzelfall: „Bearbeiten →
 * verschieben → Abbrechen" und „Switch zweimal umschalten" erzeugen beide
 * einen Entwurf, der inhaltlich wieder dem Bestand gleicht. Mit einem
 * pauschalen `isDirty: true` fragt die App danach bei JEDER Navigation und
 * jedem Schließen, und „Speichern" persistiert einen unveränderten Satz.
 */
export function settingsDraftDiffers(settings: AppSettings | null, draft: AppSettings | null): boolean {
  if (draft === null) return false;
  if (settings === null) return true;
  return JSON.stringify(settings) !== JSON.stringify(draft);
}

export function isSettingsSectionDirty(
  settings: AppSettings | null,
  draft: AppSettings | null,
  section: SettingsDraftSection,
): boolean {
  return draft !== null && JSON.stringify(settings?.[section]) !== JSON.stringify(draft[section]);
}

let pendingSave: Promise<unknown> = Promise.resolve();

function enqueueSave(operation: () => Promise<boolean>): Promise<boolean> {
  const save = pendingSave.then(operation);
  pendingSave = save.catch(() => undefined);
  return save;
}

async function persistSettings(snapshot: AppSettings, entries: Array<[string, SettingsValue]>): Promise<boolean> {
  const result = await saveDraft(() => settingsRepo.setMany(entries));
  if (!result.ok) {
    useSettingsStore.setState({ saveError: result.error });
    return false;
  }
  useSettingsStore.setState((state) => ({
    settings: snapshot,
    isDirty: settingsDraftDiffers(snapshot, state.draft),
    saveError: null,
  }));
  return true;
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: null,
  draft: null,
  loading: false,
  error: null,
  saveError: null,
  isDirty: false,

  load: async () => {
    const generation = loadGuard.next();
    set({ loading: true, error: null });
    try {
      const raw = await settingsRepo.getAll();
      if (!loadGuard.isCurrent(generation)) return; // stale
      const composed = composeAppSettings(raw);
      set({ loading: false, settings: composed, draft: composed, error: null, isDirty: false, saveError: null });
    } catch (err) {
      if (!loadGuard.isCurrent(generation)) return;
      // §06: Lesefehler nie als leerer Bestand speichern.
      set({ loading: false, error: err instanceof Error ? err.message : String(err) });
    }
  },

  update: (patch) => {
    const base = get().draft ?? get().settings;
    if (!base) return;
    const next = { ...base, ...patch };
    set({ draft: next, isDirty: settingsDraftDiffers(get().settings, next), saveError: null });
  },

  updateAppearance: (patch) => {
    const base = get().draft ?? get().settings;
    if (!base) return;
    const next = { ...base, appearance: { ...base.appearance, ...patch } };
    set({ draft: next, isDirty: settingsDraftDiffers(get().settings, next), saveError: null });
  },

  updateAudio: (patch) => {
    const base = get().draft ?? get().settings;
    if (!base) return;
    const next = { ...base, audio: { ...base.audio, ...patch } };
    set({ draft: next, isDirty: settingsDraftDiffers(get().settings, next), saveError: null });
  },

  setDashboardLayout: (layout) => {
    const base = get().draft ?? get().settings;
    if (!base) return;
    const next = { ...base, dashboard: { layout } };
    set({ draft: next, isDirty: settingsDraftDiffers(get().settings, next), saveError: null });
  },

  save: (section) => enqueueSave(async () => {
    const { settings, draft } = get();
    if (!draft) return false;
    if (!section) return persistSettings(draft, decomposeAppSettings(draft));
    if (!settings) return false;
    const snapshot = { ...settings, [section]: draft[section] };
    const entries = decomposeAppSettings(snapshot).filter(([key]) => key.startsWith(section + "."));
    return persistSettings(snapshot, entries);
  }),

  saveAppearanceValue: (key, value) => {
    get().updateAppearance({ [key]: value });
    return enqueueSave(async () => {
      const { settings } = get();
      if (!settings) return false;
      const snapshot = { ...settings, appearance: { ...settings.appearance, [key]: value } };
      return persistSettings(snapshot, [[`appearance.${key}`, value]]);
    });
  },

  resetDraft: (section) => {
    const { settings, draft } = get();
    const next = section && settings && draft ? { ...draft, [section]: settings[section] } : settings;
    set({ draft: next, isDirty: settingsDraftDiffers(settings, next), saveError: null });
  },
}));
