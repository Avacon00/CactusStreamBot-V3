/**
 * Editor einer Aktion (Dialog): Name, Auslöser, Bedingungen und die Schritteliste.
 * Gespeichert wird über `useActionsStore.save`, das die Eingabe mit `parseActionDraft` prüft; eine Fehlermeldung
 * der Prüfung wird im Dialog gezeigt. Befehls-Auslöser dürfen nicht wie ein vorhandener Befehl heißen.
 */

import * as React from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import {
  ACTION_EVENT_KINDS,
  ACTION_LIMITS,
  ACTION_STEP_TYPES,
  ALERT_KINDS,
  BUILTIN_COMMAND_TRIGGERS,
  COUNTER_OPS,
  DEFAULT_ACTION_CONDITIONS,
  parseActionDraft,
  type ActionDefinition,
  type ActionDraft,
  type ActionStep,
  type ActionStepType,
  type ActionTrigger,
  type ActionTriggerKind,
  type Sound,
  type UserLevel,
} from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/i18n";
import { commandsRepo } from "@/services/database";
import { soundsRepo } from "@/services/database/repositories/sounds";
import { useActionsStore } from "@/stores/useActionsStore";

const USER_LEVELS: readonly UserLevel[] = ["everyone", "subscriber", "vip", "moderator", "broadcaster"];

function blankStep(type: ActionStepType): ActionStep {
  switch (type) {
    case "chat":
      return { type, text: "" };
    case "sound":
      return { type, soundId: "" };
    case "alert":
      return { type, alertKind: "follow", title: "", message: "" };
    case "obs-scene":
      return { type, scene: "" };
    case "tts":
      return { type, text: "" };
    case "counter":
      return { type, name: "", op: "add", value: 1 };
    case "wait":
      return { type, seconds: 2 };
    case "discord":
      return { type, text: "" };
  }
}

function blankTrigger(kind: ActionTriggerKind): ActionTrigger {
  switch (kind) {
    case "command":
      return { kind, name: "" };
    case "event":
      return { kind, event: "follow" };
    case "timer":
      return { kind, everyMinutes: 30, minChatMessages: 5, onlyWhenLive: true };
    case "manual":
      return { kind };
  }
}

const EMPTY_DRAFT: ActionDraft = {
  name: "",
  enabled: true,
  trigger: { kind: "command", name: "" },
  conditions: { ...DEFAULT_ACTION_CONDITIONS },
  steps: [{ type: "chat", text: "" }],
};

/** Gibt es schon einen Befehl, Alias oder eingebauten Befehl mit diesem Namen? */
async function commandNameTaken(name: string): Promise<boolean> {
  const lower = name.toLowerCase();
  if (Object.hasOwn(BUILTIN_COMMAND_TRIGGERS, lower)) return true;
  const [commands, aliases] = await Promise.all([commandsRepo.list(), commandsRepo.listAliases()]);
  return commands.some((c) => c.name.replace(/^!/, "").toLowerCase() === lower) || aliases.some((a) => a.alias.replace(/^!/, "").toLowerCase() === lower);
}

export function ActionEditor({
  open,
  onOpenChange,
  initial,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: ActionDefinition | null;
}): React.JSX.Element {
  const { t } = useI18n();
  const [draft, setDraft] = React.useState<ActionDraft>(EMPTY_DRAFT);
  const [sounds, setSounds] = React.useState<Sound[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setError(null);
    setDraft(
      initial === null
        ? { ...EMPTY_DRAFT, conditions: { ...DEFAULT_ACTION_CONDITIONS }, steps: [{ type: "chat", text: "" }] }
        : { name: initial.name, enabled: initial.enabled, trigger: initial.trigger, conditions: initial.conditions, steps: initial.steps },
    );
    void soundsRepo.list().then(setSounds).catch(() => setSounds([]));
  }, [open, initial]);

  const setStep = (index: number, step: ActionStep): void =>
    setDraft((d) => ({ ...d, steps: d.steps.map((s, i) => (i === index ? step : s)) }));
  const moveStep = (index: number, delta: number): void =>
    setDraft((d) => {
      const target = index + delta;
      if (target < 0 || target >= d.steps.length) return d;
      const steps = [...d.steps];
      [steps[index], steps[target]] = [steps[target] as ActionStep, steps[index] as ActionStep];
      return { ...d, steps };
    });

  const save = async (): Promise<void> => {
    setError(null);
    setSaving(true);
    try {
      const parsed = parseActionDraft(draft);
      if (parsed.trigger.kind === "command" && (await commandNameTaken(parsed.trigger.name))) {
        setError(t("actions.editor.collision", { name: parsed.trigger.name }));
        return;
      }
      await useActionsStore.getState().save(parsed, initial?.id);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const trigger = draft.trigger;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-hidden">
        <DialogHeader>
          <DialogTitle>{initial ? t("actions.editor.editTitle") : t("actions.editor.createTitle")}</DialogTitle>
          <DialogDescription>{t("actions.editor.intro")}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 space-y-4 overflow-y-auto pr-2">
          <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <Field>
              <FieldLabel htmlFor="act-name">{t("actions.editor.name")}</FieldLabel>
              <Input id="act-name" value={draft.name} maxLength={ACTION_LIMITS.nameLength} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </Field>
            <label className="flex items-center gap-2 pb-2 text-sm">
              <Switch checked={draft.enabled} onCheckedChange={(enabled) => setDraft({ ...draft, enabled })} aria-label={t("actions.editor.enabled")} />
              {t("actions.editor.enabled")}
            </label>
          </div>

          <fieldset className="space-y-3 rounded-2xl border border-border p-4">
            <legend className="px-1 text-sm font-semibold">{t("actions.editor.trigger")}</legend>
            <Field>
              <FieldLabel>{t("actions.editor.triggerKind")}</FieldLabel>
              <Select value={trigger.kind} onValueChange={(kind) => setDraft({ ...draft, trigger: blankTrigger(kind as ActionTriggerKind) })}>
                <SelectTrigger aria-label={t("actions.editor.triggerKind")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(["command", "event", "timer", "manual"] as const).map((k) => (
                    <SelectItem key={k} value={k}>
                      {t(`actions.triggers.${k}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            {trigger.kind === "command" ? (
              <Field>
                <FieldLabel htmlFor="act-cmd">{t("actions.fields.commandName")}</FieldLabel>
                <Input id="act-cmd" value={trigger.name} placeholder="tod" onChange={(e) => setDraft({ ...draft, trigger: { kind: "command", name: e.target.value } })} />
                <FieldHint>{t("actions.fields.commandHint")}</FieldHint>
              </Field>
            ) : null}

            {trigger.kind === "event" ? (
              <>
                <Field>
                  <FieldLabel>{t("actions.fields.event")}</FieldLabel>
                  <Select value={trigger.event} onValueChange={(event) => setDraft({ ...draft, trigger: { kind: "event", event: event as ActionEventKindValue } })}>
                    <SelectTrigger aria-label={t("actions.fields.event")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ACTION_EVENT_KINDS.map((e) => (
                        <SelectItem key={e} value={e}>
                          {t(`actions.events.${e}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                {trigger.event === "bits" || trigger.event === "raid" ? (
                  <Field>
                    <FieldLabel htmlFor="act-min">{trigger.event === "bits" ? t("actions.fields.minBits") : t("actions.fields.minViewers")}</FieldLabel>
                    <NumberInput id="act-min" min={0} value={trigger.minAmount ?? 0} onValueChange={(value) => setDraft({ ...draft, trigger: { ...trigger, minAmount: value } })} />
                  </Field>
                ) : null}
                {trigger.event === "redemption" ? (
                  <Field>
                    <FieldLabel htmlFor="act-reward">{t("actions.fields.rewardTitle")}</FieldLabel>
                    <Input id="act-reward" value={trigger.rewardTitle ?? ""} onChange={(e) => setDraft({ ...draft, trigger: { ...trigger, rewardTitle: e.target.value } })} />
                    <FieldHint>{t("actions.fields.rewardHint")}</FieldHint>
                  </Field>
                ) : null}
              </>
            ) : null}

            {trigger.kind === "timer" ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="act-every">{t("actions.fields.everyMinutes")}</FieldLabel>
                  <NumberInput id="act-every" min={1} value={trigger.everyMinutes} onValueChange={(value) => setDraft({ ...draft, trigger: { ...trigger, everyMinutes: value } })} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="act-minchat">{t("actions.fields.minChat")}</FieldLabel>
                  <NumberInput id="act-minchat" min={0} value={trigger.minChatMessages} onValueChange={(value) => setDraft({ ...draft, trigger: { ...trigger, minChatMessages: value } })} />
                </Field>
                <label className="flex items-center gap-2 text-sm sm:col-span-2">
                  <Switch checked={trigger.onlyWhenLive} onCheckedChange={(onlyWhenLive) => setDraft({ ...draft, trigger: { ...trigger, onlyWhenLive } })} aria-label={t("actions.fields.onlyLive")} />
                  {t("actions.fields.onlyLive")}
                </label>
              </div>
            ) : null}
          </fieldset>

          <fieldset className="space-y-3 rounded-2xl border border-border p-4">
            <legend className="px-1 text-sm font-semibold">{t("actions.editor.conditions")}</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              {trigger.kind === "command" ? (
                <Field>
                  <FieldLabel>{t("actions.fields.role")}</FieldLabel>
                  <Select value={draft.conditions.userLevel} onValueChange={(userLevel) => setDraft({ ...draft, conditions: { ...draft.conditions, userLevel: userLevel as UserLevel } })}>
                    <SelectTrigger aria-label={t("actions.fields.role")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {USER_LEVELS.map((l) => (
                        <SelectItem key={l} value={l}>
                          {t(`commands.userLevel.${l}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              ) : null}
              <Field>
                <FieldLabel htmlFor="act-chance">{t("actions.fields.chance")}</FieldLabel>
                <NumberInput id="act-chance" min={1} max={100} value={draft.conditions.chancePercent} onValueChange={(value) => setDraft({ ...draft, conditions: { ...draft.conditions, chancePercent: value } })} />
              </Field>
              <Field>
                <FieldLabel htmlFor="act-cd-user">{t("actions.fields.cooldownUser")}</FieldLabel>
                <NumberInput id="act-cd-user" min={0} value={draft.conditions.cooldownUserSeconds} onValueChange={(value) => setDraft({ ...draft, conditions: { ...draft.conditions, cooldownUserSeconds: value } })} />
              </Field>
              <Field>
                <FieldLabel htmlFor="act-cd-all">{t("actions.fields.cooldownGlobal")}</FieldLabel>
                <NumberInput id="act-cd-all" min={0} value={draft.conditions.cooldownGlobalSeconds} onValueChange={(value) => setDraft({ ...draft, conditions: { ...draft.conditions, cooldownGlobalSeconds: value } })} />
              </Field>
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <Switch checked={draft.conditions.onlyWhenLive} onCheckedChange={(onlyWhenLive) => setDraft({ ...draft, conditions: { ...draft.conditions, onlyWhenLive } })} aria-label={t("actions.fields.onlyLiveCond")} />
                {t("actions.fields.onlyLiveCond")}
              </label>
            </div>
          </fieldset>

          <fieldset className="space-y-3 rounded-2xl border border-border p-4">
            <legend className="px-1 text-sm font-semibold">{t("actions.editor.steps")}</legend>
            <ol className="space-y-3">
              {draft.steps.map((step, index) => (
                <li key={index} className="space-y-2 rounded-xl border border-border bg-field p-3" aria-label={t("actions.editor.stepLabel", { n: String(index + 1), type: t(`actions.steps.${step.type}`) })}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold">
                      {index + 1}. {t(`actions.steps.${step.type}`)}
                    </span>
                    <span className="flex gap-1">
                      <Button type="button" size="icon" variant="ghost" aria-label={t("actions.editor.moveUp")} disabled={index === 0} onClick={() => moveStep(index, -1)}>
                        <ArrowUp aria-hidden="true" className="size-4" />
                      </Button>
                      <Button type="button" size="icon" variant="ghost" aria-label={t("actions.editor.moveDown")} disabled={index === draft.steps.length - 1} onClick={() => moveStep(index, 1)}>
                        <ArrowDown aria-hidden="true" className="size-4" />
                      </Button>
                      <Button type="button" size="icon" variant="ghost" aria-label={t("actions.editor.removeStep")} disabled={draft.steps.length === 1} onClick={() => setDraft({ ...draft, steps: draft.steps.filter((_, i) => i !== index) })}>
                        <Trash2 aria-hidden="true" className="size-4" />
                      </Button>
                    </span>
                  </div>
                  <StepFields step={step} sounds={sounds} onChange={(next) => setStep(index, next)} />
                </li>
              ))}
            </ol>
            {draft.steps.length < ACTION_LIMITS.maxSteps ? (
              <Select value="" onValueChange={(type) => setDraft({ ...draft, steps: [...draft.steps, blankStep(type as ActionStepType)] })}>
                <SelectTrigger aria-label={t("actions.editor.addStep")}>
                  <Plus aria-hidden="true" className="mr-2 size-4" />
                  <SelectValue placeholder={t("actions.editor.addStep")} />
                </SelectTrigger>
                <SelectContent>
                  {ACTION_STEP_TYPES.map((type) => (
                    <SelectItem key={type} value={type}>
                      {t(`actions.steps.${type}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <p className="text-caption text-muted-foreground">{t("actions.editor.maxSteps", { max: String(ACTION_LIMITS.maxSteps) })}</p>
            )}
          </fieldset>

          {error !== null ? <Alert variant="destructive">{error}</Alert> : null}
        </div>

        <DialogFooter className="shrink-0 border-t border-border pt-3">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" disabled={saving} onClick={() => void save()}>
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type ActionEventKindValue = (typeof ACTION_EVENT_KINDS)[number];

function StepFields({ step, sounds, onChange }: { step: ActionStep; sounds: Sound[]; onChange: (step: ActionStep) => void }): React.JSX.Element | null {
  const { t } = useI18n();
  switch (step.type) {
    case "chat":
    case "tts":
    case "discord":
      return (
        <Field>
          <FieldLabel>{t("actions.fields.text")}</FieldLabel>
          <Textarea aria-label={t("actions.fields.text")} rows={2} maxLength={ACTION_LIMITS.textLength} value={step.text} onChange={(e) => onChange({ ...step, text: e.target.value })} />
          <FieldHint>{t("actions.fields.textHint")}</FieldHint>
        </Field>
      );
    case "sound":
      return (
        <Field>
          <FieldLabel>{t("actions.fields.sound")}</FieldLabel>
          <Select value={step.soundId} onValueChange={(soundId) => onChange({ ...step, soundId })}>
            <SelectTrigger aria-label={t("actions.fields.sound")}>
              <SelectValue placeholder={t("actions.fields.soundPlaceholder")} />
            </SelectTrigger>
            <SelectContent>
              {sounds.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      );
    case "alert":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <FieldLabel>{t("actions.fields.alertKind")}</FieldLabel>
            <Select value={step.alertKind} onValueChange={(alertKind) => onChange({ ...step, alertKind: alertKind as typeof step.alertKind })}>
              <SelectTrigger aria-label={t("actions.fields.alertKind")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ALERT_KINDS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {t(`settings.alerts.kinds.${k}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel>{t("actions.fields.alertTitle")}</FieldLabel>
            <Input aria-label={t("actions.fields.alertTitle")} value={step.title} maxLength={80} onChange={(e) => onChange({ ...step, title: e.target.value })} />
          </Field>
          <Field className="sm:col-span-2">
            <FieldLabel>{t("actions.fields.alertMessage")}</FieldLabel>
            <Input aria-label={t("actions.fields.alertMessage")} value={step.message} maxLength={ACTION_LIMITS.textLength} onChange={(e) => onChange({ ...step, message: e.target.value })} />
          </Field>
        </div>
      );
    case "obs-scene":
      return (
        <Field>
          <FieldLabel>{t("actions.fields.scene")}</FieldLabel>
          <Input aria-label={t("actions.fields.scene")} value={step.scene} maxLength={ACTION_LIMITS.sceneLength} onChange={(e) => onChange({ ...step, scene: e.target.value })} />
          <FieldHint>{t("actions.fields.sceneHint")}</FieldHint>
        </Field>
      );
    case "counter":
      return (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field>
            <FieldLabel>{t("actions.fields.counterName")}</FieldLabel>
            <Input aria-label={t("actions.fields.counterName")} value={step.name} maxLength={ACTION_LIMITS.counterNameLength} placeholder="tode" onChange={(e) => onChange({ ...step, name: e.target.value })} />
          </Field>
          <Field>
            <FieldLabel>{t("actions.fields.counterOp")}</FieldLabel>
            <Select value={step.op} onValueChange={(op) => onChange({ ...step, op: op as typeof step.op })}>
              <SelectTrigger aria-label={t("actions.fields.counterOp")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {COUNTER_OPS.map((op) => (
                  <SelectItem key={op} value={op}>
                    {t(`actions.ops.${op}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {step.op !== "reset" ? (
            <Field>
              <FieldLabel>{t("actions.fields.counterValue")}</FieldLabel>
              <NumberInput aria-label={t("actions.fields.counterValue")} value={step.value} onValueChange={(value) => onChange({ ...step, value: value })} />
            </Field>
          ) : null}
        </div>
      );
    case "wait":
      return (
        <Field>
          <FieldLabel>{t("actions.fields.seconds")}</FieldLabel>
          <NumberInput aria-label={t("actions.fields.seconds")} min={1} max={ACTION_LIMITS.waitSecondsPerStep} value={step.seconds} onValueChange={(value) => onChange({ ...step, seconds: value })} />
          <FieldHint>{t("actions.fields.waitHint", { max: String(ACTION_LIMITS.waitSecondsPerStep), total: String(ACTION_LIMITS.waitSecondsTotal) })}</FieldHint>
        </Field>
      );
  }
}
