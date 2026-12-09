/**
 * Settings-Komposition (§10): compose/decompose sind die Brücke zwischen der
 * flachen settings-Tabelle und den typisierten AppSettings.
 *
 * Abgesichert wird hier die Invariante, die vorher nur durch Konvention hielt
 * (Befund 11.11.): decomposeAppSettings nutzte String-Literale, compose
 * teilweise Indexzugriffe in SETTINGS_KEYS — bei einer Umsortierung der
 * Registry wäre still ein anderes Feld gelesen worden.
 */

import { describe, expect, it, vi } from "vitest";
import type { AppSettings, SettingsValue } from "@cactus/contracts";
import { DEFAULT_APPEARANCE, DEFAULT_AUDIO, isRegisteredSettingsKey } from "@cactus/contracts";
import { composeAppSettings, decomposeAppSettings, settingsDraftDiffers, useSettingsStore } from "@/stores/useSettingsStore";

const { setMany } = vi.hoisted(() => ({ setMany: vi.fn() }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { setMany } }));

const FULL: AppSettings = {
  appearance: {
    ...DEFAULT_APPEARANCE,
    theme: "dark",
    accent: "lila",
    language: "en",
    fontSize: 125,
    reducedMotion: true,
    glassLevel: "frosted",
    cactusMotion: false,
    cactusCursor: false,
  },
  audio: {
    ...DEFAULT_AUDIO,
    outputDeviceId: "device-1",
    monitoringEnabled: true,
    previewVolume: 0.4,
  },
  dashboard: {
    layout: [{ id: "w1", kind: "chat", x: 0, y: 0, w: 6, h: 4 }],
  },
};

function toRecord(settings: AppSettings): Record<string, SettingsValue> {
  return Object.fromEntries(decomposeAppSettings(settings));
}

describe("composeAppSettings / decomposeAppSettings (§10)", () => {
  it("schreibt ausschließlich registrierte Settings-Keys", () => {
    for (const [key] of decomposeAppSettings(FULL)) {
      expect(isRegisteredSettingsKey(key), `nicht registriert: ${key}`).toBe(true);
    }
  });

  it("deckt die volle Feldliste ab (kein Feld geht beim Schreiben verloren)", () => {
    const record = toRecord(FULL);
    expect(Object.keys(record).sort()).toEqual(
      [
        "appearance.accent",
        "appearance.cactusMotion",
        "appearance.cactusCursor",
        "appearance.fontSize",
        "appearance.glassLevel",
        "appearance.language",
        "appearance.reducedMotion",
        "appearance.theme",
        "audio.monitoringEnabled",
        "audio.obsRoutingEnabled",
        "audio.outputDeviceId",
        "audio.previewVolume",
        "dashboard.layout",
      ].sort(),
    );
  });

  it("compose∘decompose ist verlustfrei", () => {
    expect(composeAppSettings(toRecord(FULL))).toEqual(FULL);
  });

  it("compose fällt bei fehlenden, unbekannten oder typfremden Werten auf Defaults zurück", () => {
    const composed = composeAppSettings({
      "appearance.theme": "neon", // kein gültiger ThemeMode
      "appearance.fontSize": "groß", // falscher Typ
      "appearance.accent": null,
      "appearance.glassLevel": "transparent",
      "appearance.cactusMotion": "off",
      "audio.previewVolume": Number.NaN,
    });
    expect(composed.appearance.theme).toBe(DEFAULT_APPEARANCE.theme);
    expect(composed.appearance.fontSize).toBe(DEFAULT_APPEARANCE.fontSize);
    expect(composed.appearance.accent).toBe(DEFAULT_APPEARANCE.accent);
    expect(composed.appearance.language).toBe(DEFAULT_APPEARANCE.language);
    expect(composed.appearance.glassLevel).toBe("off");
    expect(composed.appearance.cactusMotion).toBe(true);
    expect(composed.audio.previewVolume).toBe(DEFAULT_AUDIO.previewVolume);
    expect(composed.audio.outputDeviceId).toBeUndefined();
    expect(composed.dashboard.layout).toEqual([]);
  });

  it("eine leere Tabelle ergibt die Defaults — keine erfundenen Werte", () => {
    expect(composeAppSettings({})).toEqual({
      appearance: DEFAULT_APPEARANCE,
      audio: DEFAULT_AUDIO,
      dashboard: { layout: [] },
    });
  });
});

/**
 * `isDirty` ist die Voraussetzung für drei Warnungen (Navigation, Schließen,
 * beforeunload). Ein pauschales `isDirty: true` bei jeder Draft-Änderung
 * behauptet einen Verlust, wo keiner droht — gefunden am 12.11.2026 im Review
 * von Welle 13 („Bearbeiten → verschieben → Abbrechen").
 */
describe("isDirty = echte Differenz zwischen Entwurf und Bestand (Befund 12.11.)", () => {
  function seed(): void {
    useSettingsStore.setState({ settings: FULL, draft: FULL, isDirty: false, saveError: null });
  }

  it("die reine Hilfsfunktion vergleicht Inhalt, nicht Identität", () => {
    expect(settingsDraftDiffers(null, null)).toBe(false);
    expect(settingsDraftDiffers(FULL, null)).toBe(false); // kein Entwurf = nichts zu verlieren
    expect(settingsDraftDiffers(null, FULL)).toBe(true); // Bestand ohne geladen zu haben ist ein Entwurf
    expect(settingsDraftDiffers(FULL, { ...FULL, dashboard: { layout: [...FULL.dashboard.layout] } })).toBe(false);
  });

  it("Layout auf den Bestand zurücksetzen meldet keinen Verlust", () => {
    seed();
    // erst wirklich ändern …
    useSettingsStore.getState().setDashboardLayout([
      { id: "w1", kind: "chat", x: 0, y: 0, w: 6, h: 4 },
      { id: "w2", kind: "goals", x: 6, y: 0, w: 4, h: 4 },
    ]);
    expect(useSettingsStore.getState().isDirty).toBe(true);
    // … dann abbrechen: der Entwurf gleicht wieder dem Bestand
    useSettingsStore.getState().setDashboardLayout(FULL.dashboard.layout);
    expect(useSettingsStore.getState().isDirty).toBe(false);
  });

  it("ein Switch zweimal umschalten ist kein Entwurf", () => {
    seed();
    useSettingsStore.getState().updateAudio({ monitoringEnabled: !FULL.audio.monitoringEnabled });
    expect(useSettingsStore.getState().isDirty).toBe(true);
    useSettingsStore.getState().updateAudio({ monitoringEnabled: FULL.audio.monitoringEnabled });
    expect(useSettingsStore.getState().isDirty).toBe(false);
  });

  it("eine echte Änderung bleibt dirty — die Reparatur darf nichts verschlucken", () => {
    seed();
    useSettingsStore.getState().updateAppearance({ theme: "light" });
    expect(useSettingsStore.getState().isDirty).toBe(true);
  });
});

it("Speichern übernimmt nur die bestätigte Revision und erhält neuere Eingaben", async () => {
  useSettingsStore.setState({ settings: FULL, draft: FULL, isDirty: false, saveError: null });
  let release: () => void = () => undefined;
  const firstWrite = new Promise<void>((resolve) => { release = resolve; });
  setMany.mockReset().mockReturnValueOnce(firstWrite).mockResolvedValueOnce(undefined);
  useSettingsStore.getState().updateAudio({ previewVolume: 0.25 });
  const saving = useSettingsStore.getState().save();
  await vi.waitFor(() => expect(setMany).toHaveBeenCalledTimes(1));
  useSettingsStore.getState().updateAudio({ previewVolume: 0.75 });

  release();
  expect(await saving).toBe(true);
  expect(useSettingsStore.getState().settings?.audio.previewVolume).toBe(0.25);
  expect(useSettingsStore.getState().draft?.audio.previewVolume).toBe(0.75);
  expect(useSettingsStore.getState().isDirty).toBe(true);
  expect(await useSettingsStore.getState().save()).toBe(true);
  expect(setMany.mock.calls[1]?.[0]).toContainEqual(["audio.previewVolume", 0.75]);
  expect(useSettingsStore.getState().isDirty).toBe(false);
});

it("speichert eine Schriftstufe ohne andere offene Einstellungen", async () => {
  useSettingsStore.setState({ settings: FULL, draft: FULL, isDirty: false, saveError: null });
  setMany.mockReset().mockResolvedValue(undefined);
  const store = useSettingsStore.getState();
  store.updateAppearance({ reducedMotion: false });
  store.updateAudio({ previewVolume: 0.8 });

  expect(await store.saveAppearanceValue("fontSize", 115)).toBe(true);
  expect(setMany.mock.calls).toEqual([[[["appearance.fontSize", 115]]]]);
  const { draft, settings, isDirty } = useSettingsStore.getState();
  expect(settings?.appearance).toEqual({ ...FULL.appearance, fontSize: 115 });
  expect(settings?.audio.previewVolume).toBe(0.4);
  expect(draft?.appearance.reducedMotion).toBe(false);
  expect(draft?.audio.previewVolume).toBe(0.8);
  expect(isDirty).toBe(true);
});

it("erhält eine neuere Schriftstufe im Entwurf, solange die erste noch geschrieben wird", async () => {
  useSettingsStore.setState({ settings: FULL, draft: FULL, isDirty: false, saveError: null });
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  setMany.mockReset()
    .mockReturnValueOnce(new Promise<void>((resolve) => { releaseFirst = resolve; }))
    .mockReturnValueOnce(new Promise<void>((resolve) => { releaseSecond = resolve; }));
  const first = useSettingsStore.getState().saveAppearanceValue("fontSize", 110);
  await vi.waitFor(() => expect(setMany).toHaveBeenCalledTimes(1));
  const second = useSettingsStore.getState().saveAppearanceValue("fontSize", 120);
  expect(setMany).toHaveBeenCalledTimes(1);
  releaseFirst();
  expect(await first).toBe(true);
  expect(useSettingsStore.getState().settings?.appearance.fontSize).toBe(110);
  expect(useSettingsStore.getState().draft?.appearance.fontSize).toBe(120);
  releaseSecond();
  expect(await second).toBe(true);
  expect(setMany.mock.calls).toEqual([
    [[["appearance.fontSize", 110]]],
    [[["appearance.fontSize", 120]]],
  ]);
  expect(useSettingsStore.getState().isDirty).toBe(false);
});

it("speichert Audio und verwirft anschließend nur den offenen Darstellungsentwurf", async () => {
  useSettingsStore.setState({ settings: FULL, draft: FULL, isDirty: false, saveError: null });
  setMany.mockReset().mockResolvedValue(undefined);
  const store = useSettingsStore.getState();
  store.updateAppearance({ reducedMotion: false });
  store.updateAudio({ previewVolume: 0.7 });
  expect(await store.save("audio")).toBe(true);
  expect(setMany.mock.calls[0]?.[0]).toContainEqual(["audio.previewVolume", 0.7]);
  expect(setMany.mock.calls[0]?.[0]).not.toContainEqual(["appearance.reducedMotion", false]);
  expect(useSettingsStore.getState().draft?.appearance.reducedMotion).toBe(false);

  store.updateAudio({ previewVolume: 0.8 });
  store.resetDraft("appearance");
  expect(useSettingsStore.getState().draft?.appearance.reducedMotion).toBe(true);
  expect(useSettingsStore.getState().draft?.audio.previewVolume).toBe(0.8);
  expect(useSettingsStore.getState().isDirty).toBe(true);
});
