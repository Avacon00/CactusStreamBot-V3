import { useId } from "react";
import type { BotProtectionConfig, ModActionKind } from "@cactus/contracts";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useI18n } from "@/i18n";

export function BotProtectionFields({
  config,
  onChange,
  disabled,
}: {
  config: BotProtectionConfig;
  onChange: (config: BotProtectionConfig) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  const similarity = config.minTextSimilarityPercent ?? 100;

  function changeCriteria(days: number, percent: number) {
    const { maxAccountAgeDays: _age, minTextSimilarityPercent: _similarity, ...rest } = config;
    onChange({
      ...rest,
      ...(days > 0 ? { maxAccountAgeDays: days } : {}),
      ...(percent < 100 ? { minTextSimilarityPercent: percent } : {}),
    });
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field>
        <FieldLabel htmlFor={`${id}-users`}>{t("moderation.botProtection.minUniqueUsers")}</FieldLabel>
        <NumberInput
          id={`${id}-users`}
          min={2}
          max={20}
          disabled={disabled}
          value={config.minUniqueUsers}
          onValueChange={(value) => onChange({ ...config, minUniqueUsers: Math.min(20, Math.trunc(value)) })}
          onBlur={() => { if (config.minUniqueUsers < 2) onChange({ ...config, minUniqueUsers: 2 }); }}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-age`}>{t("moderation.botProtection.maxAccountAgeDays")}</FieldLabel>
        <Input
          id={`${id}-age`}
          type="number"
          min={0}
          max={365}
          disabled={disabled}
          value={config.maxAccountAgeDays ?? ""}
          aria-describedby={`${id}-age-hint`}
          onChange={(event) => {
            const days = Math.min(365, Math.trunc(event.currentTarget.valueAsNumber));
            changeCriteria(days, similarity);
          }}
        />
        <FieldHint id={`${id}-age-hint`}>{t("moderation.botProtection.maxAccountAgeDaysHint")}</FieldHint>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-window`}>{t("moderation.botProtection.windowSeconds")}</FieldLabel>
        <NumberInput
          id={`${id}-window`}
          min={5}
          max={120}
          disabled={disabled}
          value={config.windowSeconds}
          onValueChange={(value) => onChange({ ...config, windowSeconds: Math.min(120, Math.trunc(value)) })}
          onBlur={() => { if (config.windowSeconds < 5) onChange({ ...config, windowSeconds: 5 }); }}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-timeout`}>{t("moderation.botProtection.timeoutSeconds")}</FieldLabel>
        <NumberInput
          id={`${id}-timeout`}
          min={10}
          max={86_400}
          disabled={disabled || config.action !== "timeout"}
          value={config.timeoutSeconds}
          onValueChange={(value) => onChange({ ...config, timeoutSeconds: Math.min(86_400, Math.trunc(value)) })}
          onBlur={() => { if (config.timeoutSeconds < 10) onChange({ ...config, timeoutSeconds: 10 }); }}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-action`}>{t("moderation.botProtection.action")}</FieldLabel>
        <Select
          value={config.action}
          disabled={disabled}
          onValueChange={(action) => onChange({ ...config, action: action as ModActionKind })}
        >
          <SelectTrigger id={`${id}-action`}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="delete">{t("moderation.actions.delete")}</SelectItem>
            <SelectItem value="timeout">{t("moderation.actions.timeout")}</SelectItem>
            <SelectItem value="ban">{t("moderation.actions.ban")}</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      <Field className="sm:col-span-2">
        <div className="flex items-baseline justify-between gap-2">
          <FieldLabel htmlFor={`${id}-similarity`}>{t("moderation.botProtection.minTextSimilarityPercent")}</FieldLabel>
          <span className="text-tech text-muted-foreground" aria-hidden="true">{similarity}%</span>
        </div>
        <input
          id={`${id}-similarity`}
          className="w-full accent-primary disabled:opacity-50"
          type="range"
          min={50}
          max={100}
          value={similarity}
          disabled={disabled}
          aria-valuetext={`${similarity}%`}
          aria-describedby={`${id}-similarity-hint`}
          onChange={(event) => changeCriteria(config.maxAccountAgeDays ?? 0, event.currentTarget.valueAsNumber)}
        />
        <FieldHint id={`${id}-similarity-hint`}>{t("moderation.botProtection.minTextSimilarityPercentHint")}</FieldHint>
      </Field>
    </div>
  );
}
