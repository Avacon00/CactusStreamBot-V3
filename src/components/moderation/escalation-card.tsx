/**
 * Eskalationsleiter und `!permit`-Dauer (P2): Wiederholungstäter bekommen mit jedem Verstoß innerhalb der Frist
 * eine schärfere Maßnahme (Nachricht löschen → kurzer Timeout → längerer Timeout …). Eine Regel mit schärferer
 * Aktion (z. B. Bann) wird nie abgeschwächt. Die Karte speichert sich selbst, unabhängig von der Regelliste.
 */

import * as React from "react";
import { Check } from "lucide-react";
import {
  DEFAULT_ESCALATION,
  DEFAULT_LINK_PERMIT_SECONDS,
  type EscalationConfig,
  type EscalationStep,
  type ModActionKind,
} from "@cactus/contracts";
import { Button } from "@/components/ui/button";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { moderationService } from "@/services/moderation";

const ACTIONS: readonly ModActionKind[] = ["delete", "timeout", "ban"];
const TIMEOUT_CHOICES = [
  { seconds: 60, key: "min1" },
  { seconds: 600, key: "min10" },
  { seconds: 3600, key: "hour1" },
  { seconds: 86_400, key: "day1" },
] as const;

function stepKey(step: EscalationStep): string {
  return step.action === "timeout" ? `timeout:${step.timeoutSeconds ?? 600}` : step.action;
}

function parseStep(value: string): EscalationStep {
  if (value.startsWith("timeout:")) return { action: "timeout", timeoutSeconds: Number(value.slice(8)) || 600 };
  return { action: value === "ban" ? "ban" : "delete" };
}

export function EscalationCard(): React.JSX.Element {
  const { t } = useI18n();
  const [config, setConfig] = React.useState<EscalationConfig>(DEFAULT_ESCALATION);
  const [saved, setSaved] = React.useState<EscalationConfig>(DEFAULT_ESCALATION);
  const [permit, setPermit] = React.useState(String(DEFAULT_LINK_PERMIT_SECONDS));
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    void Promise.all([moderationService.loadEscalation(), moderationService.loadLinkPermitSeconds()])
      .then(([loaded, seconds]) => {
        if (cancelled) return;
        setConfig(loaded);
        setSaved(loaded);
        setPermit(String(seconds));
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const dirty = JSON.stringify(config) !== JSON.stringify(saved);

  const setStep = (index: number, step: EscalationStep): void =>
    setConfig((prev) => ({ ...prev, steps: prev.steps.map((s, i) => (i === index ? step : s)) }));

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      const ok = await moderationService.saveEscalation(config);
      if (ok) {
        setSaved(config);
        toast.success(t("moderation.escalation.saved"));
      } else {
        toast.error(t("errors.saveFailed"));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <CollapsibleSection
      id="mod-escalation"
      tint="rosa"
      title={t("moderation.escalation.title")}
      subtitle={t("moderation.escalation.body")}
      defaultOpen={false}
    >
      {loadFailed ? <p className="text-sm text-destructive-text">{t("errors.loadFailed")}</p> : null}
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-background p-3.5">
          <div>
            <h3 className="font-display text-[length:14px] font-semibold">{t("moderation.escalation.enabled")}</h3>
            <p className="text-caption text-muted-foreground">{t("moderation.escalation.enabledHint")}</p>
          </div>
          <Switch
            checked={config.enabled}
            onCheckedChange={(enabled) => setConfig((prev) => ({ ...prev, enabled }))}
            aria-label={t("moderation.escalation.enabled")}
          />
        </div>

        <ol className="space-y-2" aria-label={t("moderation.escalation.steps")}>
          {config.steps.map((step, index) => (
            <li key={index} className="flex items-center gap-3">
              <span className="w-24 shrink-0 text-sm font-medium">
                {t("moderation.escalation.step", { n: String(index + 1) })}
              </span>
              <Select value={stepKey(step)} onValueChange={(v) => setStep(index, parseStep(v))} disabled={!config.enabled}>
                <SelectTrigger aria-label={t("moderation.escalation.stepAction", { n: String(index + 1) })}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ACTIONS.map((action) =>
                    action === "timeout" ? (
                      TIMEOUT_CHOICES.map((c) => (
                        <SelectItem key={`timeout:${c.seconds}`} value={`timeout:${c.seconds}`}>
                          {t(`moderation.escalation.timeout.${c.key}`)}
                        </SelectItem>
                      ))
                    ) : (
                      <SelectItem key={action} value={action}>
                        {t(`moderation.actions.${action}`)}
                      </SelectItem>
                    ),
                  )}
                </SelectContent>
              </Select>
            </li>
          ))}
        </ol>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="esc-reset">{t("moderation.escalation.resetMinutes")}</FieldLabel>
            <NumberInput
              id="esc-reset"
              min={1}
              max={1440}
              value={config.resetMinutes}
              disabled={!config.enabled}
              onValueChange={(v) => setConfig((prev) => ({ ...prev, resetMinutes: Math.min(1440, Math.max(1, Math.trunc(v))) }))}
            />
            <FieldHint>{t("moderation.escalation.resetHint")}</FieldHint>
          </Field>
          <Field>
            <FieldLabel htmlFor="esc-permit">{t("moderation.escalation.permitSeconds")}</FieldLabel>
            <Input
              id="esc-permit"
              type="number"
              min={5}
              max={3600}
              value={permit}
              onChange={(e) => setPermit(e.currentTarget.value)}
              onBlur={() => {
                const v = Math.trunc(Number(permit));
                const next = Number.isFinite(v) && v > 0 ? Math.min(3600, Math.max(5, v)) : DEFAULT_LINK_PERMIT_SECONDS;
                setPermit(String(next));
                void moderationService.saveLinkPermitSeconds(next);
              }}
            />
            <FieldHint>{t("moderation.escalation.permitHint")}</FieldHint>
          </Field>
        </div>

        <Button disabled={!dirty || saving} onClick={() => void save()}>
          <Check aria-hidden="true" className="size-4" />
          {t("moderation.escalation.save")}
        </Button>
      </div>
    </CollapsibleSection>
  );
}
