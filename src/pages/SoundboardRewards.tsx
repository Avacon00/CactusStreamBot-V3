import * as React from "react";
import { FolderOpen, Pencil, Plus, RefreshCw, Settings, Trash2, Volume2 } from "lucide-react";
import { ALERT_TEMPLATE_MAX_LENGTH, type RewardMapping, type Sound } from "@cactus/contracts";
import { AppLink } from "@/components/ui/app-link";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field, FieldError, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { soundboardService } from "@/services/soundboard";
import { twitchApi, type CustomRewardSummary } from "@/services/twitch/api";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useSoundsStore } from "@/stores/useSoundsStore";

const SELECT_CLASS = "h-11 w-full min-w-0 rounded-xl border border-input bg-field px-3 text-label hover:border-primary disabled:opacity-50";
const ACTIONS = {
  sound: "kindSound",
  tts: "kindTts",
  webm: "kindWebm",
  "song-request": "kindSongRequest",
} as const satisfies Record<RewardMapping["kind"], string>;

export function useAvailableRewards() {
  const connected = useConnectionStore((state) => state.twitch.api.state === "connected");
  const [rewards, setRewards] = React.useState<CustomRewardSummary[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string>();
  const pending = React.useRef(false);

  const refresh = React.useCallback(async () => {
    if (pending.current) return;
    pending.current = true;
    setLoading(true);
    setError(undefined);
    try {
      setRewards(await twitchApi.listCustomRewards());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (connected) void refresh();
  }, [connected, refresh]);

  return { rewards, loading, error, refresh };
}

type Rewards = ReturnType<typeof useAvailableRewards>;

export function ReloadRewards({ rewards }: { rewards: Rewards }) {
  const { t } = useI18n();
  return (
    <Button type="button" size="sm" variant="outline" busy={rewards.loading} onClick={() => void rewards.refresh()}>
      <RefreshCw aria-hidden="true" className="size-4" />
      {t("soundboard.reward.reload")}
    </Button>
  );
}

export function RewardPicker({
  source, id, onChange, manualTitle, onManualTitleChange, optional = false,
  manual, onManualChange, unavailableId, unavailableTitle,
}: {
  source: Rewards;
  id: string;
  onChange: (id: string) => void;
  manualTitle?: string;
  onManualTitleChange?: (title: string) => void;
  optional?: boolean;
  manual?: boolean;
  onManualChange?: () => void;
  unavailableId?: string;
  unavailableTitle?: string;
}) {
  const { t } = useI18n();
  const inputId = React.useId();
  const { rewards, loading, error } = source;
  const hasUnavailableReward = unavailableId && !rewards.some((reward) => reward.id === unavailableId);

  return (
    <div className="space-y-2.5">
      {error ? <FieldError className="break-ids">{t("soundboard.reward.loadFailed")} {error}</FieldError> : null}
      {onManualChange ? (
        <Button type="button" variant="ghost" size="sm" onClick={onManualChange}>
          {t(manual ? "soundboard.reward.chooseFromList" : "soundboard.reward.enterManually")}
        </Button>
      ) : null}
      {manual ? (
        <>
          <Field>
            <FieldLabel htmlFor={inputId}>{t("soundboard.reward.manualId")}</FieldLabel>
            <Input id={inputId} value={id} onChange={(event) => onChange(event.target.value)} className="text-tech" />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${inputId}-title`}>{t("soundboard.reward.manualTitle")}</FieldLabel>
            <Input id={`${inputId}-title`} value={manualTitle} onChange={(event) => onManualTitleChange?.(event.target.value)} />
          </Field>
        </>
      ) : (
        <Field>
          <FieldLabel htmlFor={inputId}>{t("soundboard.reward.rewardTitle")}</FieldLabel>
          <select id={inputId} className={SELECT_CLASS} value={id} onChange={(event) => onChange(event.target.value)}>
            <option value="">{t(loading && rewards.length === 0
              ? "common.loading"
              : optional ? "soundboard.reward.noSelection" : "soundboard.reward.choose")}</option>
            {hasUnavailableReward ? <option value={unavailableId}>{unavailableTitle || unavailableId}</option> : null}
            {rewards.map((reward) => (
              <option key={reward.id} value={reward.id}>
                {reward.title || reward.id}
                {reward.cost === undefined ? "" : ` (${t("soundboard.reward.points", { count: reward.cost })})`}
              </option>
            ))}
          </select>
        </Field>
      )}
    </div>
  );
}

export function RewardAlertOptions({ showAlert, onShowAlertChange, alertText, onAlertTextChange }: {
  showAlert: boolean;
  onShowAlertChange: (show: boolean) => void;
  alertText: string;
  onAlertTextChange: (text: string) => void;
}) {
  const { t } = useI18n();
  const id = React.useId();
  return (
    <div className="space-y-3">
      <FieldLabel className="flex items-center gap-2.5" htmlFor={id}>
        <Switch id={id} checked={showAlert} onCheckedChange={onShowAlertChange} />
        {t("soundboard.reward.showAlert")}
      </FieldLabel>
      {showAlert ? (
        <Field>
          <FieldLabel htmlFor={`${id}-text`}>{t("soundboard.reward.alertText")}</FieldLabel>
          <Input id={`${id}-text`} value={alertText} maxLength={ALERT_TEMPLATE_MAX_LENGTH}
            onChange={(event) => onAlertTextChange(event.target.value)}
            placeholder={t("soundboard.reward.alertPlaceholder")} />
        </Field>
      ) : null}
    </div>
  );
}

type MappingDraft = Omit<RewardMapping, "id" | "createdAtMs">;
const blankMapping: MappingDraft = { rewardId: "", rewardTitle: "", kind: "sound", enabled: true, showAlert: true };

export function SoundboardRewardMappings({ mappings, sounds, source }: {
  mappings: RewardMapping[];
  sounds: Sound[];
  source: Rewards;
}) {
  const { t } = useI18n();
  const [open, setOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<RewardMapping>();
  const [draft, setDraft] = React.useState<MappingDraft>(blankMapping);
  const [manual, setManual] = React.useState(false);
  const [pendingVideoImport, setPendingVideoImport] = React.useState(false);
  const [busy, setBusy] = React.useState<"pick" | "save" | "delete">();
  const [deleteTarget, setDeleteTarget] = React.useState<RewardMapping>();
  const selected = source.rewards.find((reward) => reward.id === draft.rewardId);
  const duplicate = mappings.some((mapping) => mapping.rewardId === draft.rewardId.trim() && mapping.id !== editing?.id);
  const canSave = draft.rewardId.trim() && !duplicate &&
    (draft.kind !== "sound" || sounds.some((sound) => sound.id === draft.soundId)) &&
    (draft.kind !== "webm" || !!draft.videoPath);

  function update(fields: Partial<MappingDraft>) {
    setDraft((current) => ({ ...current, ...fields }));
  }

  function openForm(mapping?: RewardMapping) {
    setEditing(mapping);
    setDraft(mapping ?? blankMapping);
    setPendingVideoImport(false);
    setManual(false);
    setOpen(true);
    if (source.rewards.length === 0 && !source.error) void source.refresh();
    requestAnimationFrame(() => {
      const target = document.querySelector<HTMLSelectElement>("#sb-reward-form select");
      target?.focus();
    });
  }

  async function pickVideo() {
    if (busy) return;
    setBusy("pick");
    try {
      const path = await soundboardService.pickOverlayVideo();
      if (path) {
        update({ videoPath: path });
        setPendingVideoImport(true);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.generic"));
    } finally {
      setBusy(undefined);
    }
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !canSave) return;
    setBusy("save");
    const rewardId = draft.rewardId.trim();
    try {
      let videoPath = draft.kind === "webm" ? draft.videoPath : undefined;
      if (videoPath && pendingVideoImport) {
        videoPath = await soundboardService.importOverlayVideo(videoPath);
        update({ videoPath });
        setPendingVideoImport(false);
      }
      const sameReward = rewardId === editing?.rewardId;
      const ok = await useSoundsStore.getState().setRewardMapping({
        ...draft,
        rewardId,
        rewardTitle: selected?.title || draft.rewardTitle.trim() || rewardId,
        cost: selected?.cost ?? (sameReward ? editing.cost : undefined),
        soundId: draft.kind === "sound" ? draft.soundId : undefined,
        ttsOverrides: draft.kind === "tts" ? draft.ttsOverrides : undefined,
        videoPath,
        alertText: draft.alertText?.trim() || undefined,
      }, editing?.id);
      if (ok) {
        setOpen(false);
        toast.success(t("common.saved"));
      } else {
        toast.error(useSoundsStore.getState().saveError ?? t("errors.saveFailed"));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
    } finally {
      setBusy(undefined);
    }
  }

  async function remove() {
    if (!deleteTarget || busy) return;
    setBusy("delete");
    try {
      const ok = await useSoundsStore.getState().removeRewardMapping(deleteTarget.id);
      if (ok) {
        if (editing?.id === deleteTarget.id) {
          setOpen(false);
          setEditing(undefined);
        }
        setDeleteTarget(undefined);
        toast.success(t("common.saved"));
      } else {
        toast.error(useSoundsStore.getState().saveError ?? t("errors.saveFailed"));
      }
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <div className="space-y-5">
      <CollapsibleSection id="sb-rewards" tint="lila" title={t("soundboard.tabs.rewards")}
        subtitle={t("soundboard.reward.linkSubtitle")}
        headerAction={
          <Button size="sm" disabled={!!busy} onClick={() => openForm()}>
            <Plus aria-hidden="true" className="size-4" />
            {t("soundboard.reward.connect")}
          </Button>
        }>
        {mappings.length === 0 ? (
          <EmptyState icon={Volume2} title={t("soundboard.reward.empty")} compact />
        ) : (
          <ul className="space-y-2.5">
            {mappings.map((mapping) => {
              const reward = source.rewards.find((item) => item.id === mapping.rewardId);
              const cost = reward?.cost ?? mapping.cost;
              const title = reward?.title || mapping.rewardTitle;
              const sound = sounds.find((item) => item.id === mapping.soundId);
              return (
                <li key={mapping.id} className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-border bg-field p-3.5">
                  <div className="min-w-0 space-y-1.5">
                    <p className="flex flex-wrap items-baseline gap-x-2">
                      <strong className="break-ids">{title}</strong>
                      {cost === undefined ? null : (
                        <span className="font-mono text-meta text-muted-foreground">{t("soundboard.reward.points", { count: cost })}</span>
                      )}
                    </p>
                    <p className="break-ids text-caption text-muted-foreground">
                      {mapping.kind === "sound" && sound
                        ? t("soundboard.reward.playsSound", { name: sound.name })
                        : t(`soundboard.reward.${ACTIONS[mapping.kind]}`)}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      <Badge variant={mapping.showAlert === false ? "neutral" : "success"}>
                        {t(mapping.showAlert === false ? "soundboard.reward.actionOnly" : "soundboard.reward.alertOn")}
                      </Badge>
                      {!mapping.enabled || reward?.isEnabled === false ? <Badge variant="neutral">{t("common.disabled")}</Badge> : null}
                    </div>
                  </div>
                  <div className="flex gap-1.5">
                    <Button variant="outline" size="icon" disabled={!!busy}
                      aria-label={t("soundboard.reward.editNamed", { title })} onClick={() => openForm(mapping)}>
                      <Pencil aria-hidden="true" className="size-4" />
                    </Button>
                    <Button variant="outline" size="icon" disabled={!!busy}
                      aria-label={t("soundboard.reward.removeNamed", { title })} onClick={() => setDeleteTarget(mapping)}>
                      <Trash2 aria-hidden="true" className="size-4" />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CollapsibleSection>

      {open ? (
        <CollapsibleSection id="sb-reward-form" tint="gelb" open={open} onOpenChange={setOpen}
          title={t(editing ? "soundboard.reward.edit" : "soundboard.reward.create")}>
          <form className="space-y-4" onSubmit={(event) => void save(event)}>
            <fieldset className="space-y-3" disabled={busy === "save"}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <FieldHint className="min-w-48 flex-1">{t("soundboard.reward.selectionHint")}</FieldHint>
                <ReloadRewards rewards={source} />
              </div>
              <RewardPicker source={source} id={draft.rewardId}
                onChange={(rewardId) => update({ rewardId, rewardTitle: "" })}
                manualTitle={draft.rewardTitle} onManualTitleChange={(rewardTitle) => update({ rewardTitle })}
                manual={manual} onManualChange={() => {
                  if (!manual && selected) update({ rewardTitle: selected.title });
                  if (manual && !selected && draft.rewardId !== editing?.rewardId) update({ rewardId: "", rewardTitle: "" });
                  setManual(!manual);
                }}
                unavailableId={editing?.rewardId} unavailableTitle={editing?.rewardTitle} />
              {duplicate ? <FieldError>{t("soundboard.reward.alreadyMapped")}</FieldError> : null}
              {selected?.isEnabled === false ? <FieldHint>{t("soundboard.reward.disabledOnTwitch")}</FieldHint> : null}
              <Field>
                <FieldLabel htmlFor="sb-reward-kind">{t("soundboard.reward.kind")}</FieldLabel>
                <select id="sb-reward-kind" className={SELECT_CLASS} value={draft.kind}
                  onChange={(event) => update({ kind: event.target.value as RewardMapping["kind"] })}>
                  {Object.entries(ACTIONS).map(([kind, key]) => <option key={kind} value={kind}>{t(`soundboard.reward.${key}`)}</option>)}
                </select>
              </Field>
              {draft.kind === "sound" ? (
                <Field>
                  <FieldLabel htmlFor="sb-reward-sound">{t("soundboard.reward.sound")}</FieldLabel>
                  <select id="sb-reward-sound" className={SELECT_CLASS} value={draft.soundId ?? ""}
                    onChange={(event) => update({ soundId: event.target.value })}>
                    <option value="">{t("soundboard.reward.chooseSound")}</option>
                    {sounds.map((sound) => <option key={sound.id} value={sound.id}>{sound.name}</option>)}
                  </select>
                </Field>
              ) : null}
              {draft.kind === "webm" ? (
                <Field>
                  <FieldLabel htmlFor="sb-reward-video">{t("soundboard.reward.videoFile")}</FieldLabel>
                  <div className="flex flex-wrap gap-2">
                    <Input id="sb-reward-video" className="min-w-32 flex-1 text-tech" value={draft.videoPath ?? ""} readOnly />
                    <Button type="button" variant="outline" busy={busy === "pick"} onClick={() => void pickVideo()}>
                      <FolderOpen aria-hidden="true" className="size-4" />
                      {t("soundboard.sound.chooseFile")}
                    </Button>
                  </div>
                  <FieldHint>{t("soundboard.reward.videoHint")}</FieldHint>
                </Field>
              ) : null}
              {draft.kind === "tts" ? <FieldHint>{t("soundboard.reward.requiresUserInput")}</FieldHint> : null}
              {draft.kind === "song-request" ? <FieldHint>{t("soundboard.reward.songHint")}</FieldHint> : null}
              {editing ? (
                <FieldLabel htmlFor="sb-mapping-enabled" className="flex items-center gap-2.5">
                  <Switch id="sb-mapping-enabled" checked={draft.enabled} onCheckedChange={(enabled) => update({ enabled })} />
                  {t("soundboard.reward.mappingEnabled")}
                </FieldLabel>
              ) : null}
              <RewardAlertOptions showAlert={draft.showAlert !== false} onShowAlertChange={(showAlert) => update({ showAlert })}
                alertText={draft.alertText ?? ""} onAlertTextChange={(alertText) => update({ alertText })} />
            </fieldset>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" busy={busy === "save"} disabled={!canSave || !!busy}>
                {editing ? <Pencil aria-hidden="true" className="size-4" /> : <Plus aria-hidden="true" className="size-4" />}
                {t(editing ? "common.save" : "soundboard.reward.connect")}
              </Button>
              <Button type="button" variant="ghost" disabled={!!busy} onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
            </div>
          </form>
        </CollapsibleSection>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <AppLink to="/settings/audio" className={buttonVariants("outline", "sm")}>
          <Settings aria-hidden="true" className="size-3.5" />
          {t("soundboard.openAudioSettings")}
        </AppLink>
        <AppLink to="/settings/tts" className={buttonVariants("outline", "sm")}>
          <Settings aria-hidden="true" className="size-3.5" />
          {t("soundboard.openTtsSettings")}
        </AppLink>
      </div>

      <ConfirmDialog open={deleteTarget !== undefined} onOpenChange={(next) => { if (!next) setDeleteTarget(undefined); }}
        title={t("soundboard.reward.deleteConfirm", { title: deleteTarget?.rewardTitle ?? "" })}
        description={t("common.deleteConfirmBody")}
        confirmLabel={t("soundboard.reward.disconnect")} cancelLabel={t("common.cancel")}
        variant="destructive" busy={busy === "delete"} onConfirm={() => void remove()} />
    </div>
  );
}
