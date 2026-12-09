/**
 * Felder eines Alert-Designs: Darstellung, Dateien, Text, Farbe und Dauer. Gilt für eine Alert-Art
 * oder für eine einzelne Abo-Stufe. Der Aufrufer gibt ihr je Design einen eigenen `key`, damit die
 * ungesteuerten Felder (Lautstärke, Dauer, freie Farbe) beim Wechsel neu starten.
 */

import * as React from "react";
import { Video, X } from "lucide-react";
import {
  ALERT_DURATION_MAX_MS,
  ALERT_DURATION_MIN_MS,
  ALERT_TEMPLATE_MAX_LENGTH,
  ALERT_TEMPLATE_PLACEHOLDERS,
  type AlertKind,
  type AlertTier,
  type AlertVariantConfig,
} from "@cactus/contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n";
import { AlertAccentPicker } from "./alert-accent-picker";
import { AlertLayoutPicker } from "./alert-layout-picker";

export type AlertMediaField = "soundPath" | "imagePath" | "videoPath";

function fileLabel(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

interface Props {
  idPrefix: string;
  kind: AlertKind;
  /** Abo-Stufe dieses Designs; `null` = Einstellung der Art. */
  tier: AlertTier | null;
  value: AlertVariantConfig;
  busy: boolean;
  draft: string;
  onDraft: (template: string) => void;
  onSaveTemplate: () => void;
  onPick: (field: AlertMediaField) => void;
  onSave: (patch: Partial<AlertVariantConfig>) => void;
}

export function AlertVariantFields({
  idPrefix,
  kind,
  tier,
  value,
  busy,
  draft,
  onDraft,
  onSaveTemplate,
  onPick,
  onSave,
}: Props): React.JSX.Element {
  const { t } = useI18n();
  const hasMedia = value.imagePath !== "" || value.videoPath !== "";
  const layout = hasMedia ? value.layout : "card";
  const placeholders = ALERT_TEMPLATE_PLACEHOLDERS[kind].map((p) => `{${p}}`).join(" ");

  const mediaRow = (field: AlertMediaField, icon?: React.ReactNode): React.JSX.Element => (
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 truncate text-caption text-muted-foreground" title={value[field]}>
        {value[field] ? fileLabel(value[field]) : t("settings.alerts.none")}
      </span>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onPick(field)}>
        {icon}
        {t("settings.alerts.chooseFile")}
      </Button>
      {value[field] ? (
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => onSave({ [field]: "" })}>
          <X aria-hidden="true" className="size-3.5" />
          {t("settings.alerts.remove")}
        </Button>
      ) : null}
    </div>
  );

  return (
    <div className="space-y-4">
      <Field>
        <FieldLabel>{t("settings.alerts.layout")}</FieldLabel>
        <AlertLayoutPicker
          kind={kind}
          tier={tier}
          // Die Vorschau zeigt schon den getippten, noch nicht gespeicherten Text.
          value={{ ...value, layout, template: draft.trim() }}
          hasMedia={hasMedia}
          busy={busy}
          onChange={(next) => onSave({ layout: next })}
        />
        <FieldHint>
          {hasMedia ? t(`settings.alerts.layoutHints.${layout}`) : t("settings.alerts.layoutNeedsMedia")}
        </FieldHint>
      </Field>

      <Field data-testid={`${idPrefix}-image`}>
        <FieldLabel>{t("settings.alerts.image")}</FieldLabel>
        {mediaRow("imagePath")}
        {value.videoPath ? <FieldHint>{t("settings.alerts.imageHint")}</FieldHint> : null}
      </Field>

      <Field data-testid={`${idPrefix}-video`}>
        <FieldLabel>{t("settings.alerts.video")}</FieldLabel>
        {mediaRow("videoPath", <Video aria-hidden="true" className="size-3.5" />)}
        <FieldHint>{t("settings.alerts.videoHint")}</FieldHint>
      </Field>

      <Field data-testid={`${idPrefix}-sound`}>
        <FieldLabel>{t("settings.alerts.sound")}</FieldLabel>
        {mediaRow("soundPath")}
        <div className="flex items-center gap-3">
          <label htmlFor={`${idPrefix}-volume`} className="text-caption text-muted-foreground">
            {t("settings.alerts.volume")}
          </label>
          <input
            id={`${idPrefix}-volume`}
            type="range"
            min={0}
            max={100}
            step={5}
            defaultValue={value.volume}
            disabled={busy || (!value.soundPath && !value.videoPath)}
            onPointerUp={(e) => onSave({ volume: Number(e.currentTarget.value) })}
            onKeyUp={(e) => onSave({ volume: Number(e.currentTarget.value) })}
            className="w-48 accent-primary"
          />
          <span className="w-10 text-caption tabular-nums">{value.volume}%</span>
        </div>
      </Field>

      <Field>
        <FieldLabel htmlFor={`${idPrefix}-template`}>{t("settings.alerts.template")}</FieldLabel>
        <div className="flex flex-wrap gap-2">
          <Input
            id={`${idPrefix}-template`}
            value={draft}
            maxLength={ALERT_TEMPLATE_MAX_LENGTH}
            placeholder={t("settings.alerts.templatePlaceholder")}
            onChange={(e) => onDraft(e.target.value)}
            className="max-w-md flex-1"
          />
          <Button type="button" size="sm" variant="outline" disabled={busy || draft === value.template} onClick={onSaveTemplate}>
            {t("common.save")}
          </Button>
        </div>
        <FieldHint>{t("settings.alerts.templateHint", { placeholders })}</FieldHint>
      </Field>

      <AlertAccentPicker kind={idPrefix.replace(/^alert-/, "")} value={value.accent} disabled={busy} onChange={(accent) => onSave({ accent })} />

      <Field>
        <FieldLabel htmlFor={`${idPrefix}-duration`}>{t("settings.alerts.duration")}</FieldLabel>
        <Input
          id={`${idPrefix}-duration`}
          type="number"
          min={ALERT_DURATION_MIN_MS / 1000}
          max={ALERT_DURATION_MAX_MS / 1000}
          defaultValue={value.durationMs / 1000}
          disabled={busy}
          onBlur={(e) => {
            const seconds = Number(e.currentTarget.value);
            if (Number.isFinite(seconds) && seconds * 1000 !== value.durationMs) {
              const ms = Math.min(ALERT_DURATION_MAX_MS, Math.max(ALERT_DURATION_MIN_MS, Math.round(seconds * 1000)));
              e.currentTarget.value = String(ms / 1000);
              onSave({ durationMs: ms });
            }
          }}
          className="max-w-[8rem]"
        />
        <FieldHint>{t("settings.alerts.durationHint")}</FieldHint>
      </Field>
    </div>
  );
}
