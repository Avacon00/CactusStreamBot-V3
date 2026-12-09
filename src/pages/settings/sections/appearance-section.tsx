/**
 * Appearance-Section (§08/§09): Theme, Sprache, Schriftgröße, Bewegung und Autostart.
 * - Änderungen wirken sofort (Theme-Provider/i18n) und werden als Draft geführt;
 *   „Speichern" persistiert (§06: Erfolgsmeldung erst nach Bestätigung).
 */

import * as React from "react";
import {
  disable as disableAutostart,
  enable as enableAutostart,
  isEnabled as isAutostartEnabled,
} from "@tauri-apps/plugin-autostart";
import { GLASS_LEVELS, type LanguageId, type ThemeMode } from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FieldHint, FieldLabel } from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useTheme } from "@/components/theme-provider";
import { useI18n } from "@/i18n";
import { appService } from "@/services/app";
import { isSettingsSectionDirty, useSettingsStore } from "@/stores/useSettingsStore";
import { ShortenLinksRow } from "./shorten-links-row";

/** Feste Schriftgrößen-Stufen in Prozent. */
export const FONT_STEPS = [80, 85, 90, 95, 100, 105, 110, 115, 120] as const;

/** Nächste Stufe zu einem gespeicherten Wert (auch außerhalb 80–120 %). */
export function nearestFontStep(value: number): number {
  return FONT_STEPS.reduce((best, step) => (Math.abs(step - value) < Math.abs(best - value) ? step : best), FONT_STEPS[0] as number);
}

export function AppearanceSection(): React.JSX.Element {
  const { t, setLang } = useI18n();
  const { theme, setTheme } = useTheme();
  const draft = useSettingsStore((s) => s.draft);
  const loading = useSettingsStore((s) => s.loading);
  const isDirty = useSettingsStore((s) => isSettingsSectionDirty(s.settings, s.draft, "appearance"));
  const error = useSettingsStore((s) => s.error);
  const updateAppearance = useSettingsStore((s) => s.updateAppearance);
  const save = useSettingsStore((s) => s.save);
  const saveAppearanceValue = useSettingsStore((s) => s.saveAppearanceValue);
  const load = useSettingsStore((s) => s.load);
  const [busy, setBusy] = React.useState(false);
  const [autostartEnabled, setAutostartEnabled] = React.useState(false);
  const [autostartSupported, setAutostartSupported] = React.useState(true);
  const [autostartBusy, setAutostartBusy] = React.useState(false);
  // Die portable Ausgabe hat Autostart wie die installierte; ihr Eintrag zeigt auf den Ordner und wird bei jedem
  // Start nachgezogen (lib.rs). Nur der Hinweistext unterscheidet sich.
  const [portable, setPortable] = React.useState(false);
  React.useEffect(() => {
    let cancelled = false;
    void appService
      .version()
      .then((info) => {
        if (!cancelled) setPortable(info.portable === true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const appearance = draft?.appearance;

  React.useEffect(() => {
    if (!draft && !loading && !error) void load();
  }, [draft, loading, error, load]);

  React.useEffect(() => {
    let cancelled = false;
    void isAutostartEnabled()
      .then((value) => {
        if (!cancelled) {
          setAutostartEnabled(value);
          setAutostartSupported(true);
        }
      })
      .catch(() => {
        if (!cancelled) setAutostartSupported(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleAutostart = async (next: boolean): Promise<void> => {
    setAutostartBusy(true);
    try {
      if (next) await enableAutostart();
      else await disableAutostart();
      setAutostartEnabled(next);
      toast.success(t("common.saved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
    } finally {
      setAutostartBusy(false);
    }
  };

  if (!appearance) {
    if (error !== null) {
      return (
        <Alert
          variant="destructive"
          onRetry={() => void load()}
          retryLabel={t("common.retry")}
        >
          {t("errors.loadFailed")}: <span className="break-ids">{error}</span>
        </Alert>
      );
    }
    return (
      <p className="text-caption text-muted-foreground">
        {t("common.loading")}
      </p>
    );
  }

  /** Wahl sofort dauerhaft machen (Farbschema, Schriftgröße): eine Stufe zu klicken ist eine fertige Auswahl. */
  const persistNow = async (saving: Promise<boolean>): Promise<void> => {
    const ok = await saving;
    toast[ok ? "success" : "error"](ok ? t("settings.saved") : t("settings.saveFailed"));
  };

  const pickTheme = (mode: ThemeMode): void => {
    setTheme(mode); // sofort sichtbar
    void persistNow(saveAppearanceValue("theme", mode));
  };

  const pickLanguage = (id: LanguageId): void => {
    setLang(id);
    updateAppearance({ language: id });
  };

  const saveAll = async (): Promise<void> => {
    setBusy(true);
    const ok = await save("appearance");
    setBusy(false);
    toast[ok ? "success" : "error"](
      ok ? t("settings.saved") : t("settings.saveFailed"),
    );
  };

  return (
    <div className="space-y-4">
      <h2 className="text-card-title">{t("settings.appearance.title")}</h2>

      <div className="flex flex-wrap gap-x-10 gap-y-4">
        <div className="space-y-2">
          <p className="text-sm font-semibold">
            {t("settings.appearance.theme")}
          </p>
          <SegmentedControl
            value={theme}
            ariaLabel={t("settings.appearance.theme")}
            options={(["light", "dark", "system"] as const).map((mode) => ({
              value: mode,
              label: t(`theme.${mode}`),
            }))}
            onChange={pickTheme}
          />
        </div>
        <div className="space-y-2">
          <p className="text-sm font-semibold">
            {t("settings.appearance.language")}
          </p>
          <SegmentedControl
            value={appearance.language}
            ariaLabel={t("settings.appearance.language")}
            options={[
              { value: "de" as LanguageId, label: "Deutsch" },
              { value: "en" as LanguageId, label: "English" },
            ]}
            onChange={pickLanguage}
          />
        </div>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-semibold">{t("settings.appearance.glassLevel.title")}</p>
        <FieldHint>{t("settings.appearance.glassLevel.hint")}</FieldHint>
        <SegmentedControl
          value={appearance.glassLevel}
          ariaLabel={t("settings.appearance.glassLevel.title")}
          options={GLASS_LEVELS.map((level) => ({
            value: level,
            label: t(`settings.appearance.glassLevel.${level}`),
          }))}
          onChange={(level) => void persistNow(saveAppearanceValue("glassLevel", level))}
        />
        <div className="appearance-glass-preview grid min-h-24 max-w-sm place-items-center overflow-hidden rounded-xl border border-border p-3" aria-hidden="true">
          <div
            data-glass-surface="preview"
            className="w-3/4 space-y-2 rounded-lg border border-border bg-card px-4 py-3 shadow-card"
          >
            <span className="block h-2 w-1/4 rounded-full bg-primary/60" />
            <span className="block h-1.5 w-4/5 rounded-full bg-muted-foreground/35" />
            <span className="block h-1.5 w-3/5 rounded-full bg-muted-foreground/25" />
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-semibold">{t("settings.appearance.fontSize")}</p>
        {/*
          Feste Stufen statt Regler (Wunsch Nutzer 20.11.): 80–120 % in 5er-Schritten. Gespeicherte
          Zwischenwerte (z. B. 87 %) bleiben gültig; angezeigt wird die nächste Stufe, bis neu gewählt wird.
          Der ThemeProvider akzeptiert weiter 50–200 %.
        */}
        <SegmentedControl
          className="flex-wrap"
          value={String(nearestFontStep(appearance.fontSize))}
          ariaLabel={t("settings.appearance.fontSize")}
          options={FONT_STEPS.map((step) => ({ value: String(step), label: `${step} %` }))}
          onChange={(next) => void persistNow(saveAppearanceValue("fontSize", Number(next)))}
        />
      </div>

      <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-field p-3.5">
        <div>
          <FieldLabel htmlFor="cactus-motion" className="cursor-pointer font-semibold">
            {t("settings.appearance.cactusMotion")}
          </FieldLabel>
          <FieldHint id="cactus-motion-hint">{t("settings.appearance.cactusMotionHint")}</FieldHint>
        </div>
        <Switch
          id="cactus-motion"
          aria-describedby="cactus-motion-hint"
          checked={appearance.cactusMotion}
          onCheckedChange={(enabled) => void persistNow(saveAppearanceValue("cactusMotion", enabled))}
        />
      </div>

      <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-field p-3.5">
        <div>
          <FieldLabel
            htmlFor="reduced-motion"
            className="cursor-pointer font-semibold"
          >
            {t("settings.appearance.reducedMotion")}
          </FieldLabel>
          <FieldHint>{t("settings.appearance.reducedMotionHint")}</FieldHint>
        </div>
        <Switch
          id="reduced-motion"
          checked={appearance.reducedMotion}
          onCheckedChange={(v) => updateAppearance({ reducedMotion: v })}
        />
      </div>

      <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-field p-3.5">
        <div>
          <FieldLabel htmlFor="cactus-cursor" className="cursor-pointer font-semibold">
            {t("settings.appearance.cactusCursor")}
          </FieldLabel>
          <FieldHint id="cactus-cursor-hint">{t("settings.appearance.cactusCursorHint")}</FieldHint>
        </div>
        <Switch
          id="cactus-cursor"
          aria-describedby="cactus-cursor-hint"
          checked={appearance.cactusCursor}
          onCheckedChange={(enabled) => void persistNow(saveAppearanceValue("cactusCursor", enabled))}
        />
      </div>

      <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-field p-3.5">
        <div>
          <FieldLabel
            htmlFor="autostart-enabled"
            className="cursor-pointer font-semibold"
          >
            {t("settings.appearance.autostart")}
          </FieldLabel>
          <FieldHint>{t(portable ? "settings.appearance.autostartPortableHint" : "settings.appearance.autostartHint")}</FieldHint>
        </div>
        <Switch
          id="autostart-enabled"
          checked={autostartEnabled}
          disabled={!autostartSupported || autostartBusy}
          onCheckedChange={(v) => void toggleAutostart(v)}
        />
      </div>

      <ShortenLinksRow />

      <div className="flex justify-end">
        <Button busy={busy} disabled={!isDirty} onClick={() => void saveAll()}>
          {t("common.save")}
        </Button>
      </div>
    </div>
  );
}
