import * as React from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Check, FolderOpen, Music4, Pencil, Play, Plus, Square, Trash2, Volume2 } from "lucide-react";
import type { RewardMapping, Sound } from "@cactus/contracts";
import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field, FieldError, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { soundboardService, isSoundFilePath } from "@/services/soundboard";
import { useSoundsStore } from "@/stores/useSoundsStore";
import { useTtsStore } from "@/stores/useTtsStore";
import { statusText } from "@/lib/status-text";
import {
  ReloadRewards,
  RewardAlertOptions,
  RewardPicker,
  SoundboardRewardMappings,
  useAvailableRewards,
} from "./SoundboardRewards";

const PAD_TINTS = ["mint", "rosa", "blau", "gelb", "lila"] as const;
const CATEGORY_SUGGESTIONS = ["Meme", "Alert", "Game"];

export function padTintIndex(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return hash % PAD_TINTS.length;
}

function categoryKey(category?: string) {
  return category?.trim().toLowerCase() ?? "";
}

const blankSound = { name: "", path: "", volume: 0.8, enabled: true, category: "" };

export default function SoundboardPage(): React.JSX.Element {
  const { t } = useI18n();
  const { items, rewardMappings, loading, error, load } = useSoundsStore();
  const rewards = useAvailableRewards();

  React.useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <PageHeader title={t("soundboard.title")} subtitle={t("soundboard.subtitle")} />
      {error ? (
        <Alert variant="destructive" onRetry={() => void load()} retryLabel={t("common.retry")}>
          {t("errors.loadFailed")} <span className="break-ids">{error}</span>
        </Alert>
      ) : null}
      <div className="space-y-4">
        <SoundboardSounds items={items} mappings={rewardMappings} loading={loading} rewards={rewards} />
        <CollapsibleSection id="sb-queue" tint="mint" title={t("soundboard.tabs.queue")} defaultOpen={false}>
          <TtsQueueTab />
        </CollapsibleSection>
      </div>
    </>
  );
}

function SoundboardSounds({ items, mappings, loading, rewards }: {
  items: Sound[];
  mappings: RewardMapping[];
  loading: boolean;
  rewards: ReturnType<typeof useAvailableRewards>;
}) {
  const { t } = useI18n();
  const [filter, setFilter] = React.useState("");
  const [open, setOpen] = React.useState(true);
  const [editing, setEditing] = React.useState<Sound>();
  const [draft, setDraft] = React.useState<Omit<Sound, "id" | "createdAtMs">>(blankSound);
  const [needsImport, setNeedsImport] = React.useState(false);
  const [rewardId, setRewardId] = React.useState("");
  const [showAlert, setShowAlert] = React.useState(true);
  const [alertText, setAlertText] = React.useState("");
  const [busy, setBusy] = React.useState<"save" | "pick" | "delete">();
  const [deleteTarget, setDeleteTarget] = React.useState<Sound>();
  const pathField = React.useRef<HTMLDivElement>(null);
  const nameInput = React.useRef<HTMLInputElement>(null);

  const categories = new Map(CATEGORY_SUGGESTIONS.map((category) => [categoryKey(category), category]));
  for (const sound of items) {
    const key = categoryKey(sound.category);
    if (key && !categories.has(key) && sound.category) categories.set(key, sound.category.trim());
  }
  const activeFilter = categories.has(filter) ? filter : "";
  const matchesFilter = (sound: Sound) => !activeFilter || categoryKey(sound.category) === activeFilter;
  const hasResults = items.some(matchesFilter);
  const selected = rewards.rewards.find((reward) => reward.id === rewardId);
  const duplicateReward = !!selected && mappings.some((mapping) => mapping.rewardId === selected.id);
  const native = isTauri();

  function update(fields: Partial<typeof draft>) {
    setDraft((sound) => ({ ...sound, ...fields }));
  }

  function openForm(sound?: Sound) {
    setEditing(sound);
    setDraft(sound ?? blankSound);
    setNeedsImport(false);
    setRewardId("");
    setShowAlert(true);
    setAlertText("");
    setOpen(true);
    requestAnimationFrame(() => nameInput.current?.focus());
  }

  const selectPath = React.useCallback((path: string) => {
    const file = path.split(/[\\/]/).pop() ?? path;
    setDraft((sound) => ({ ...sound, path, name: sound.name || file.replace(/\.[^.]+$/, "") }));
    setNeedsImport(true);
  }, []);

  React.useEffect(() => {
    if (!native || !open || busy) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (disposed || payload.type !== "drop") return;
      const bounds = pathField.current?.getBoundingClientRect();
      const x = payload.position.x / window.devicePixelRatio;
      const y = payload.position.y / window.devicePixelRatio;
      if (!bounds || x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return;
      const [path] = payload.paths;
      if (payload.paths.length !== 1 || !path || !isSoundFilePath(path)) {
        toast.error(t("soundboard.sound.invalidDrop"));
        return;
      }
      selectPath(path);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch((error: unknown) => console.warn("[soundboard] file drop registration failed", error));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [native, open, busy, selectPath, t]);

  async function pickFile() {
    if (busy) return;
    setBusy("pick");
    try {
      const picked = await soundboardService.pickSoundFile();
      if (picked) selectPath(picked);
    } catch (err) {
      toast.error(err instanceof Error ? statusText(t, err.message) : t("errors.generic"));
    } finally {
      setBusy(undefined);
    }
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !draft.name.trim() || !draft.path || duplicateReward || (rewardId && !selected)) return;
    setBusy("save");
    const store = useSoundsStore.getState();
    try {
      const path = needsImport ? await soundboardService.importSelectedFile(draft.path) : draft.path;
      update({ path });
      setNeedsImport(false);
      const probe = needsImport || !editing ? await soundboardService.probeAudio(path) : null;
      const measured = probe?.durationMs ?? null;
      const sound = {
        ...draft,
        path,
        name: draft.name.trim(),
        category: draft.category?.trim() || undefined,
        ...(measured !== null ? { durationMs: measured } : {}),
      };
      const ok = editing
        ? await store.updateSound({ ...editing, ...sound })
        : await store.createSound(sound, selected ? {
            rewardId: selected.id,
            rewardTitle: selected.title || selected.id,
            cost: selected.cost,
            enabled: true,
            showAlert,
            alertText: alertText.trim() || undefined,
          } : undefined);
      if (ok) {
        if (activeFilter && categoryKey(sound.category) !== activeFilter) setFilter("");
        openForm();
        setOpen(false);
        toast.success(t("common.saved"));
        // Gespeichert wird trotzdem: Die Vorschau hier und die OBS-Quelle haben nicht dieselben Decoder.
        if (probe?.unreadable) toast.warning(t("soundboard.unreadableFile", { name: sound.name }));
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
      if (await useSoundsStore.getState().removeSound(deleteTarget.id)) {
        if (editing?.id === deleteTarget.id) {
          openForm();
          setOpen(false);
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
    <div className="space-y-4">
      <section aria-labelledby="sb-sounds" className="space-y-4">
        <h2 id="sb-sounds" className="sr-only">{t("soundboard.tabs.sounds")}</h2>
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div role="group" aria-label={t("soundboard.sound.categoryFilter")}
            className="inline-flex max-w-full flex-wrap gap-1 rounded-lg border border-border bg-card p-1">
            {[["", t("soundboard.sound.all")] as const, ...categories].map(([key, label]) => (
              <Button key={key} size="sm" variant={activeFilter === key ? "default" : "ghost"}
                aria-pressed={activeFilter === key} className="max-w-full whitespace-normal break-ids"
                onClick={() => setFilter(key)}>
                {label}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="page" className="border-destructive/50 text-destructive-text"
              onClick={() => soundboardService.stopAll()}>
              <Square aria-hidden="true" className="size-4" />
              {t("soundboard.sound.stop")}
            </Button>
            <Button size="page" disabled={!!busy} onClick={() => openForm()}>
              <Plus aria-hidden="true" className="size-4" />
              {t("soundboard.sound.new")}
            </Button>
          </div>
        </div>

        {items.length > 0 ? (
          <ul className="grid gap-5 md:grid-cols-2 xl:grid-cols-3" hidden={!hasResults}>
            {items.map((sound) => (
              <li key={sound.id} hidden={!matchesFilter(sound)}>
                <SoundPad sound={sound} blocked={!!busy} onEdit={() => openForm(sound)} onDelete={() => setDeleteTarget(sound)} />
              </li>
            ))}
          </ul>
        ) : null}
        {!hasResults && loading ? (
          <p role="status" className="text-caption text-muted-foreground">{t("common.loading")}</p>
        ) : !hasResults ? (
          <EmptyState icon={Music4} title={t(activeFilter ? "soundboard.sound.emptyCategory" : "soundboard.sound.empty")} compact />
        ) : null}
      </section>

      <div className="grid items-start gap-5 xl:grid-cols-2">
        <CollapsibleSection id="sb-form" tint="mint" open={open} onOpenChange={setOpen}
          title={t(editing ? "soundboard.sound.edit" : "soundboard.sound.new")}
          subtitle={t("soundboard.sound.formHint")}>
          <form className="space-y-4" onSubmit={(event) => void save(event)}>
            <fieldset className="space-y-4" disabled={busy === "save"}>
              <Field>
                <FieldLabel htmlFor="snd-name">{t("soundboard.sound.name")}</FieldLabel>
                <Input ref={nameInput} id="snd-name" value={draft.name} required
                  placeholder={t("soundboard.sound.namePlaceholder")} onChange={(event) => update({ name: event.target.value })} />
              </Field>
              <Field ref={pathField}>
                <FieldLabel htmlFor="snd-path">{t("soundboard.sound.path")}</FieldLabel>
                <div className="flex flex-wrap gap-2">
                  <Input id="snd-path" value={draft.path} className="min-w-32 flex-1 text-tech"
                    aria-describedby={native ? "snd-drop-hint" : undefined} readOnly />
                  <Button type="button" variant="outline" busy={busy === "pick"} onClick={() => void pickFile()}>
                    <FolderOpen aria-hidden="true" className="size-4" />
                    {t("soundboard.sound.chooseFile")}
                  </Button>
                </div>
                {native ? <FieldHint id="snd-drop-hint">{t("soundboard.sound.dropHint")}</FieldHint> : null}
              </Field>
              <Field>
                <div className="flex items-baseline justify-between gap-2">
                  <FieldLabel htmlFor="snd-vol">{t("soundboard.sound.defaultVolume")}</FieldLabel>
                  <span className="text-tech">{Math.round(draft.volume * 100)}%</span>
                </div>
                <input id="snd-vol" type="range" min={0} max={1} step={0.01} value={draft.volume}
                  aria-valuetext={`${Math.round(draft.volume * 100)}%`} className="w-full accent-primary"
                  onChange={(event) => update({ volume: event.currentTarget.valueAsNumber })} />
              </Field>
              <Field>
                <FieldLabel htmlFor="snd-category">{t("soundboard.sound.category")}</FieldLabel>
                <Input id="snd-category" list="sb-categories" value={draft.category ?? ""}
                  maxLength={40} placeholder={t("soundboard.sound.categoryPlaceholder")}
                  onChange={(event) => update({ category: event.target.value })} />
                <datalist id="sb-categories">
                  {[...categories.values()].map((category) => <option key={category} value={category} />)}
                </datalist>
              </Field>
              {editing ? (
                <FieldLabel htmlFor="snd-enabled" className="flex items-center gap-2">
                  <Switch id="snd-enabled" checked={draft.enabled} onCheckedChange={(enabled) => update({ enabled })} />
                  {t("common.enabled")}
                </FieldLabel>
              ) : (
                <div className="space-y-3 rounded-2xl border border-border bg-field p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-44 flex-1">
                      <h3 className="text-label">{t("soundboard.reward.optional")}</h3>
                      <FieldHint>{t("soundboard.reward.optionalHint")}</FieldHint>
                    </div>
                    <ReloadRewards rewards={rewards} />
                  </div>
                  <RewardPicker source={rewards} id={rewardId} onChange={setRewardId} optional
                    unavailableId={rewardId} />
                  {duplicateReward ? <FieldError>{t("soundboard.reward.alreadyMapped")}</FieldError> : null}
                  {rewardId && !selected ? <FieldError>{t("soundboard.reward.unavailable")}</FieldError> : null}
                  {selected?.isEnabled === false ? <FieldHint>{t("soundboard.reward.disabledOnTwitch")}</FieldHint> : null}
                  <RewardAlertOptions showAlert={showAlert} onShowAlertChange={setShowAlert}
                    alertText={alertText} onAlertTextChange={setAlertText} />
                </div>
              )}
            </fieldset>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" busy={busy === "save"}
                disabled={!!busy || !draft.name.trim() || !draft.path || duplicateReward || (!!rewardId && !selected)}>
                <Check aria-hidden="true" className="size-4" />
                {t(editing ? "common.save" : "soundboard.sound.register")}
              </Button>
              {editing ? (
                <Button type="button" variant="ghost" disabled={!!busy} onClick={() => openForm()}>{t("common.cancel")}</Button>
              ) : null}
            </div>
          </form>
        </CollapsibleSection>

        <SoundboardRewardMappings mappings={mappings} sounds={items} source={rewards} />
      </div>

      <ConfirmDialog open={deleteTarget !== undefined} onOpenChange={(next) => { if (!next) setDeleteTarget(undefined); }}
        title={t("soundboard.sound.deleteConfirm", { name: deleteTarget?.name ?? "" })}
        description={t("common.deleteConfirmBody")}
        confirmLabel={t("common.delete")} cancelLabel={t("common.cancel")}
        variant="destructive" busy={busy === "delete"} onConfirm={() => void remove()} />
    </div>
  );
}

function SoundPad({ sound, blocked, onEdit, onDelete }: {
  sound: Sound;
  blocked: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const [volume, setVolume] = React.useState(sound.volume);
  const [missing, setMissing] = React.useState(false);
  const [playing, setPlaying] = React.useState(false);
  const savingVolume = React.useRef(false);
  const volumeTarget = React.useRef<number | undefined>(undefined);
  const volumeId = React.useId();

  React.useEffect(() => {
    let stopped = false;
    void soundboardService.pathExists(sound.path).then((exists) => {
      if (!stopped) setMissing(!exists);
    });
    return () => { stopped = true; };
  }, [sound.path]);

  React.useEffect(() => {
    if (!savingVolume.current) setVolume(sound.volume);
  }, [sound.volume]);

  async function saveVolume(next: number) {
    volumeTarget.current = next;
    if (savingVolume.current) return;
    savingVolume.current = true;
    try {
      while (volumeTarget.current !== undefined) {
        const value = volumeTarget.current;
        volumeTarget.current = undefined;
        const store = useSoundsStore.getState();
        const current = store.items.find((item) => item.id === sound.id);
        if (!current || current.volume === value) continue;
        if (!await store.updateSound({ ...current, volume: value })) {
          toast.error(useSoundsStore.getState().saveError ?? t("errors.saveFailed"));
          if (volumeTarget.current === undefined) setVolume(current.volume);
        }
      }
    } finally {
      savingVolume.current = false;
    }
  }

  async function play() {
    if (playing || missing) return;
    const current = useSoundsStore.getState().items.find((item) => item.id === sound.id);
    if (!current?.enabled) return;
    setPlaying(true);
    try {
      await soundboardService.play({ ...current, volume });
    } catch (err) {
      toast.error(err instanceof Error ? statusText(t, err.message) : t("errors.generic"));
      setMissing(!await soundboardService.pathExists(current.path));
    } finally {
      setPlaying(false);
    }
  }

  const category = categoryKey(sound.category);
  const tint = category === "alert" ? "mint" : category === "game" ? "blau" : PAD_TINTS[padTintIndex(sound.id)];
  return (
    <article className={cn("sound-pad flex h-full flex-col overflow-hidden rounded-xl bg-card", `tint-${tint}`,
      missing && "border-destructive/50")}>
      <header className="space-y-1 bg-[var(--tint-f)] px-3.5 py-2.5 text-[var(--tint-i)]">
        <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
          <h3 className="flex min-w-0 items-center gap-2 font-display text-[length:14px] font-semibold leading-tight">
            <Music4 aria-hidden="true" className="size-4 shrink-0" />
            <span className="break-ids">{sound.name}</span>
          </h3>
          {sound.category ? (
            <Badge variant="outline" className="max-w-full whitespace-normal break-ids border-[var(--tint-b)] bg-transparent text-[var(--tint-i)]">
              {sound.category}
            </Badge>
          ) : null}
        </div>
        <p className="truncate font-mono text-meta text-muted-foreground" title={sound.path}>{sound.path}</p>
        {missing ? <p className="text-meta text-destructive-text">{t("soundboard.sound.missingFile")}</p> : null}
        {!sound.enabled ? <Badge variant="neutral">{t("common.disabled")}</Badge> : null}
      </header>
      <div className="flex flex-1 flex-col justify-end gap-2.5 bg-card px-3.5 py-3">
        <div className="space-y-1">
          <div className="flex justify-between gap-2 text-meta text-muted-foreground">
            <label htmlFor={volumeId}>{t("soundboard.sound.volume")}<span className="sr-only"> {sound.name}</span></label>
            <span className="font-mono">{Math.round(volume * 100)}%</span>
          </div>
          <input id={volumeId} type="range" min={0} max={1} step={0.01} value={volume}
            aria-valuetext={`${Math.round(volume * 100)}%`} className="w-full accent-primary"
            onChange={(event) => setVolume(event.currentTarget.valueAsNumber)}
            onPointerUp={(event) => void saveVolume(event.currentTarget.valueAsNumber)}
            onKeyUp={(event) => void saveVolume(event.currentTarget.valueAsNumber)}
            onBlur={(event) => void saveVolume(event.currentTarget.valueAsNumber)} />
        </div>
        <div className="flex items-center gap-2 border-t border-border pt-3">
          <Button variant="outline" className="min-w-0 flex-1" disabled={!sound.enabled || missing || playing}
            busy={playing} onClick={() => void play()} aria-label={t("soundboard.sound.playNamed", { name: sound.name })}>
            <Play aria-hidden="true" className="size-4" />
            {t("soundboard.sound.play")}
          </Button>
          <Button variant="outline" size="icon" disabled={blocked} onClick={onEdit}
            aria-label={t("soundboard.sound.editNamed", { name: sound.name })}>
            <Pencil aria-hidden="true" className="size-4" />
          </Button>
          <Button variant="outline" size="icon" disabled={blocked} onClick={onDelete}
            aria-label={t("soundboard.sound.removeNamed", { name: sound.name })}>
            <Trash2 aria-hidden="true" className="size-4" />
          </Button>
        </div>
      </div>
    </article>
  );
}

function TtsQueueTab(): React.JSX.Element {
  const { t } = useI18n();
  const queue = useTtsStore((s) => s.queue);
  const cancel = useTtsStore((s) => s.cancel);

  React.useEffect(() => {
    const unsubscribe = useTtsStore.getState().attachQueue();
    return unsubscribe;
  }, []);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("soundboard.queue.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {queue.length === 0 ? (
          <EmptyState
            icon={Volume2}
            title={t("soundboard.queue.empty")}
            compact
          />
        ) : (
          <ul className="space-y-1">
            {queue.map((job) => (
              <li
                key={job.jobId}
                className="flex flex-wrap items-center gap-2 rounded-xl border border-border px-3 py-2"
              >
                <Badge
                  variant={
                    job.state === "done"
                      ? "success"
                      : job.state === "failed"
                        ? "danger"
                        : job.state === "speaking"
                          ? "info"
                          : "outline"
                  }
                >
                  {t(`soundboard.queue.states.${job.state}`)}
                </Badge>
                <span className="min-w-0 flex-1 truncate text-caption">
                  {job.text}
                </span>
                <span className="text-meta text-muted-foreground">
                  {t(`soundboard.queue.source.${job.source}`)} ·{" "}
                  {t(`soundboard.queue.route.${job.route}`)}
                </span>
                {job.requestedBy ? (
                  <span className="text-meta text-muted-foreground">
                    {job.requestedBy.displayName}
                  </span>
                ) : null}
                {job.error ? (
                  <span className="text-meta text-destructive-text break-ids">
                    {statusText(t, job.error)}
                  </span>
                ) : null}
                {/* Abbruch für queued UND aktiv sprechend — queue.cancel() stoppt
                    die laufende Ausführung echt (stop() → aborted), nichts wird
                    vorgetäuscht (§13). Terminale Jobs sind idempotent ausgeblendet. */}
                {job.state === "queued" || job.state === "speaking" ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void cancel(job.jobId)}
                  >
                    {t("soundboard.queue.cancel")}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <p className="text-meta text-muted-foreground">
          {t("soundboard.queue.noSimulatedDurations")}
        </p>
      </CardContent>
    </Card>
  );
}
