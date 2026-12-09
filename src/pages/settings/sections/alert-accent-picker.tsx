/**
 * Akzentfarbe einer Alert-Art: „Wie Theme“, fünf Voreinstellungen oder eine freie Farbe.
 * Freie Farben müssen lesbar sein (gleiche Prüfung wie im Overlay); zu dunkle werden hier abgelehnt,
 * statt unleserlich im Stream zu stehen.
 */

import * as React from "react";
import { OVERLAY_ACCENTS, OVERLAY_ACCENT_HEX, resolveAccentHex, type OverlayAccentPreset } from "@cactus/contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

interface Props {
  kind: string;
  value: string;
  disabled: boolean;
  onChange: (accent: string) => void;
}

const HEX = /^#[0-9a-f]{6}$/;

export function AlertAccentPicker({ kind, value, disabled, onChange }: Props): React.JSX.Element {
  const { t } = useI18n();
  const isPreset = (OVERLAY_ACCENTS as readonly string[]).includes(value);
  const startColor = HEX.test(value) ? value : "#5eead4";
  const [custom, setCustom] = React.useState(startColor);
  const tooDark = resolveAccentHex(custom) === null;
  const labelId = `alert-${kind}-accent-label`;
  const options: { id: string; label: string; color: string | null }[] = [
    { id: "", label: t("settings.alerts.accentTheme"), color: null },
    ...OVERLAY_ACCENTS.map((name: OverlayAccentPreset) => ({
      id: name,
      label: t(`settings.alerts.accentNames.${name}`),
      color: OVERLAY_ACCENT_HEX[name],
    })),
  ];

  return (
    <Field>
      <FieldLabel id={labelId}>{t("settings.alerts.accent")}</FieldLabel>
      <div role="radiogroup" aria-labelledby={labelId} className="flex flex-wrap items-center gap-2">
        {options.map((option) => {
          const selected = option.id === "" ? value === "" : value === option.id;
          return (
            <button
              key={option.id || "theme"}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => onChange(option.id)}
              className={cn(
                "inline-flex min-h-9 items-center gap-2 rounded-full border px-3 text-caption font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                selected ? "border-foreground/70 bg-card font-semibold" : "border-border bg-field hover:bg-sidebar-accent",
              )}
            >
              {option.color !== null ? (
                <span aria-hidden="true" className="size-3.5 rounded-full border border-black/20" style={{ backgroundColor: option.color }} />
              ) : null}
              {option.label}
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label htmlFor={`alert-${kind}-accent-custom`} className="text-caption text-muted-foreground">
          {t("settings.alerts.accentCustom")}
        </label>
        <input
          id={`alert-${kind}-accent-custom`}
          type="color"
          value={custom}
          disabled={disabled}
          onChange={(e) => setCustom(e.target.value.toLowerCase())}
          className="h-9 w-12 cursor-pointer rounded-md border border-border bg-field p-1"
        />
        <Button type="button" size="sm" variant="outline" disabled={disabled || tooDark || (!isPreset && value === custom)} onClick={() => onChange(custom)}>
          {t("settings.alerts.accentApply")}
        </Button>
      </div>
      {tooDark ? (
        <p role="alert" className="mt-1 text-caption text-destructive-text">
          {t("settings.alerts.accentTooDark")}
        </p>
      ) : null}
      <FieldHint>{t("settings.alerts.accentHint")}</FieldHint>
    </Field>
  );
}
