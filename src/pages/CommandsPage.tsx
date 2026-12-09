/**
 * CommandsPage (§12): Befehle, Timer, Aliase, Import/Export.
 * - Erfolgsmeldungen erst nach Persistenz (§06); Fehler behalten Entwürfe.
 * - Timer-Status wird aus echten Zuständen berechnet (core.timerDue) — keine
 *   erfundenen „nächsten Läufe".
 * - Import trennt builtin/custom/imported; Export enthält Timer-Felder.
 */

import * as React from "react";
import {
  Clock,
  Download,
  FileJson,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import type {
  CommandAlias,
  CommandImportExport,
  CommandWithTimer,
  UserLevel,
} from "@cactus/contracts";
import { MAX_COMMAND_COOLDOWN_SECONDS } from "@cactus/contracts";
import { formatDateTime, normalizeCommandName } from "@cactus/core";
import { PageHeader } from "@/components/layout/page-header";
import { AppLink } from "@/components/ui/app-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldError,
  FieldHint,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { BuiltinCommandsPanel } from "@/components/commands/builtin-commands-panel";
import { CommandHelp } from "@/components/commands/command-help";
import { CommandSimulator } from "@/components/commands/command-simulator";
import { cn } from "@/lib/utils";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { Alert } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { useCommandsStore } from "@/stores/useCommandsStore";
import { getCommandTimerDecision } from "@/hooks/use-commands";
import { copyToClipboard } from "@/lib/utils";

const USER_LEVELS: UserLevel[] = [
  "everyone",
  "subscriber",
  "vip",
  "moderator",
  "broadcaster",
];

const EMPTY_TIMER = {
  timerEnabled: false,
  timerIntervalMinutes: 30,
  timerInitialDelayMinutes: 0,
  timerMinChatMessages: 0,
  timerOnlyWhenLive: false,
  timerRandomDelayMinutes: 0,
  timerLastRunAt: null,
} as const;

type CommandDraft = Omit<CommandWithTimer, "id" | "count">;

const COMMAND_PLACEHOLDERS = [
  "{user}",
  "{channel}",
  "{text}",
  "{uptime}",
  "{points}",
  "{command}",
  "{top}",
  "{coinflip}",
  "{touser}",
  "{random}",
  "{followage}",
  "{count}",
  "{game}",
  "{title}",
  "{viewers}",
] as const;

function newDraft(): CommandDraft {
  return {
    name: "",
    response: "",
    enabled: true,
    userLevel: "everyone",
    cooldownSeconds: 5,
    origin: "custom",
    ...EMPTY_TIMER,
  };
}

export default function CommandsPage(): React.JSX.Element {
  const { t } = useI18n();
  const { items, aliases, loading, error, load } = useCommandsStore();

  const [editorOpen, setEditorOpen] = React.useState(false);
  const [transferOpen, setTransferOpen] = React.useState(false);
  const exportCommands = useCommandsStore((s) => s.exportCommands);
  const exportDownload = (): void => {
    const blob = new Blob([JSON.stringify(exportCommands(), null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "cactus-commands.json";
    a.click();
    URL.revokeObjectURL(url);
  };
  const [editing, setEditing] = React.useState<CommandWithTimer | null>(null);
  const [draft, setDraft] = React.useState<CommandDraft>(newDraft);
  const [nameTouched, setNameTouched] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const [deleteTarget, setDeleteTarget] =
    React.useState<CommandWithTimer | null>(null);
  /** Busy-Sperre der Löschbestätigung (Befund 11.11.) — Muster wie `saving`. */
  const [deleting, setDeleting] = React.useState(false);
  const responseRef = React.useRef<HTMLTextAreaElement | null>(null);

  React.useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openCreate = (preset?: Partial<CommandDraft>): void => {
    setEditing(null);
    setNameTouched(false);
    setDraft({ ...newDraft(), ...preset });
    setEditorOpen(true);
  };

  const openEdit = (cmd: CommandWithTimer): void => {
    setEditing(cmd);
    setNameTouched(false);
    const { id: _id, count: _count, ...rest } = cmd;
    setDraft(rest);
    setEditorOpen(true);
  };

  const insertPlaceholder = (token: string): void => {
    const el = responseRef.current;
    const start = el?.selectionStart ?? draft.response.length;
    const end = el?.selectionEnd ?? start;
    const next =
      draft.response.slice(0, start) + token + draft.response.slice(end);
    setDraft({ ...draft, response: next });
    window.requestAnimationFrame(() => {
      if (!responseRef.current) return;
      responseRef.current.focus();
      const pos = start + token.length;
      responseRef.current.setSelectionRange(pos, pos);
    });
  };

  // Im Chat zählt nur das erste Wort nach „!“; Namen gelten ohne Rücksicht auf Groß- und Kleinschreibung.
  const trimmedName = draft.name.trim();
  const nameError =
    trimmedName === ""
      ? t("commands.fields.nameRequired")
      : /\s/.test(trimmedName)
        ? t("commands.fields.nameSpaces")
        : items.some((c) => c.id !== editing?.id && normalizeCommandName(c.name) === normalizeCommandName(trimmedName))
          ? t("commands.fields.nameTaken", { name: normalizeCommandName(trimmedName) })
          : null;

  const save = async (): Promise<void> => {
    setNameTouched(true);
    if (nameError !== null) return;
    setSaving(true);
    const store = useCommandsStore.getState();
    const named = { ...draft, name: trimmedName };
    const ok = editing
      ? await store.update({ ...editing, ...named })
      : await store.create(named);
    setSaving(false);
    if (ok) {
      setEditorOpen(false);
      toast.success(t("commands.saved"));
    } else {
      // Draft bleibt offen (§06) — Fehlermeldung aus dem Store.
      toast.error(
        useCommandsStore.getState().saveError ?? t("errors.saveFailed"),
      );
    }
  };

  const remove = async (): Promise<void> => {
    // Ohne Sperre löste ein Doppelklick zwei parallele remove-Aufrufe aus
    // (Befund 11.11.); der zweite meldete dann einen Fehler für einen bereits
    // gelöschten Befehl.
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      const ok = await useCommandsStore.getState().remove(deleteTarget.id);
      if (ok) {
        toast.success(t("commands.deleted"));
        setDeleteTarget(null);
      } else {
        toast.error(
          useCommandsStore.getState().saveError ?? t("errors.generic"),
        );
      }
    } finally {
      setDeleting(false);
    }
  };

  const toggleEnabled = async (
    cmd: CommandWithTimer,
    enabled: boolean,
  ): Promise<void> => {
    const ok = await useCommandsStore.getState().update({ ...cmd, enabled });
    if (!ok)
      toast.error(
        useCommandsStore.getState().saveError ?? t("errors.saveFailed"),
      );
  };

  return (
    <>
      <PageHeader
        title={t("commands.title")}
        subtitle={t("commands.subtitle")}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="page"
              onClick={() => {
                setTransferOpen(true);
                window.requestAnimationFrame(() =>
                  document
                    .getElementById("cmd-transfer")
                    ?.scrollIntoView?.({ behavior: "smooth", block: "start" }),
                );
              }}
            >
              <Upload aria-hidden="true" className="size-4" />
              {t("commands.importButton")}
            </Button>
            <Button variant="outline" size="page" onClick={exportDownload}>
              <Download aria-hidden="true" className="size-4" />
              {t("commands.exportButton")}
            </Button>
            <Button size="page" onClick={() => openCreate()}>
              <Plus aria-hidden="true" className="size-4" />
              {t("commands.new")}
            </Button>
          </div>
        }
      />

      {error ? (
        <Alert
          variant="destructive"
          onRetry={() => void load()}
          retryLabel={t("common.retry")}
        >
          {t("errors.loadFailed")}: <span className="break-ids">{error}</span>
        </Alert>
      ) : null}

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <CollapsibleSection
            id="cmd-list"
            tint="gelb"
            title={t("commands.tabs.list")}
            subtitle={t("commands.subtitle")}
          >
            {items.length > 0 ? (
              <div className="relative max-w-sm">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground"
                />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t("commands.searchPlaceholder")}
                  aria-label={t("commands.searchPlaceholder")}
                  className="pl-8"
                />
              </div>
            ) : null}
            {loading && items.length === 0 ? (
              <div className="space-y-2">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : items.length === 0 ? (
              <EmptyState
                icon={FileJson}
                title={t("commands.empty.title")}
                description={t("commands.empty.body")}
                action={
                  <Button size="sm" onClick={() => openCreate()}>
                    <Plus aria-hidden="true" className="size-4" />
                    {t("commands.new")}
                  </Button>
                }
              />
            ) : (
              (() => {
                const q = search.trim().toLowerCase();
                const filtered = q
                  ? items.filter(
                      (c) =>
                        c.name.toLowerCase().includes(q) ||
                        c.response.toLowerCase().includes(q),
                    )
                  : items;
                if (filtered.length === 0) {
                  return (
                    <p className="rounded-2xl border border-border/60 bg-secondary/20 px-3 py-4 text-center text-caption text-muted-foreground">
                      {t("commands.searchEmpty")}
                    </p>
                  );
                }
                return (
                  <ul className="space-y-2">
                    {filtered.map((cmd) => (
                      <li
                        key={cmd.id}
                        className={cn(
                          "flex items-center gap-3 rounded-xl border border-border bg-field px-3.5 py-2.5",
                          !cmd.enabled && "opacity-60",
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <p className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[length:14px] font-bold">
                              !{cmd.name}
                            </span>
                            <span className="tint-grau rounded-full bg-[var(--tint-f)] px-2 py-0.5 text-[length:10.5px] font-bold uppercase tracking-wide text-[var(--tint-i)]">
                              {t(`commands.userLevel.${cmd.userLevel}`)}
                            </span>
                            {cmd.timerEnabled ? (
                              <span className="tint-lila rounded-full bg-[var(--tint-f)] px-2 py-0.5 text-[length:10.5px] font-bold uppercase tracking-wide text-[var(--tint-i)]">
                                ⏱{" "}
                                {t("commands.timer.everyShort", {
                                  minutes: cmd.timerIntervalMinutes,
                                })}
                              </span>
                            ) : null}
                            {cmd.origin !== "custom" ? (
                              <span className="tint-gelb rounded-full bg-[var(--tint-f)] px-2 py-0.5 text-[length:10.5px] font-bold uppercase tracking-wide text-[var(--tint-i)]">
                                {t(`commands.origin.${cmd.origin}`)}
                              </span>
                            ) : null}
                            {!cmd.enabled ? (
                              <span className="rounded-full bg-secondary px-2 py-0.5 text-[length:10.5px] font-bold uppercase tracking-wide text-muted-foreground">
                                {t("commands.disabledBadge")}
                              </span>
                            ) : null}
                            <span className="ml-auto text-[length:11.5px] text-muted-foreground">
                              {t("commands.fields.count", { count: cmd.count })}
                            </span>
                          </p>
                          <p className="mt-0.5 break-words text-[length:13.5px] text-muted-foreground">
                            {cmd.response}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            variant="outline"
                            size="icon"
                            onClick={() => openEdit(cmd)}
                            aria-label={t("common.edit")}
                          >
                            <Pencil aria-hidden="true" className="size-4" />
                          </Button>
                          <Button
                            variant="outline"
                            size="icon"
                            className="text-destructive-text hover:text-destructive-text"
                            onClick={() => setDeleteTarget(cmd)}
                            aria-label={t("common.delete")}
                          >
                            <Trash2 aria-hidden="true" className="size-4" />
                          </Button>
                          <Switch
                            checked={cmd.enabled}
                            onCheckedChange={(v) => void toggleEnabled(cmd, v)}
                            aria-label={`${t("commands.fields.enabled")}: !${cmd.name}`}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                );
              })()
            )}
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
              <span>{t("commands.builtinNote")}</span>
              <AppLink
                to="/settings/tts"
                className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
              >
                {t("commands.builtin.openTts")}
              </AppLink>
              <AppLink
                to="/settings/songRequests"
                className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
              >
                {t("commands.builtin.openSongRequests")}
              </AppLink>
              <AppLink
                to="/community"
                className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
              >
                {t("commands.builtin.openCommunity")}
              </AppLink>
            </div>
          </CollapsibleSection>
          <CollapsibleSection
            id="cmd-builtin"
            tint="lila"
            title={t("commands.tabs.builtin")}
            subtitle={t("commands.builtin.subtitle")}
            defaultOpen
          >
            <BuiltinCommandsPanel />
          </CollapsibleSection>
          <CollapsibleSection
            id="cmd-aliases"
            tint="mint"
            title={t("commands.tabs.aliases")}
            defaultOpen={false}
          >
            <AliasesTab items={items} aliases={aliases} />
          </CollapsibleSection>
          <CollapsibleSection
            id="cmd-transfer"
            tint="grau"
            title={t("commands.tabs.transfer")}
            open={transferOpen}
            onOpenChange={setTransferOpen}
          >
            <TransferTab />
          </CollapsibleSection>
        </div>
        <div className="min-w-0 space-y-5">
          <CommandSimulator commands={items} />
          <CollapsibleSection
            id="cmd-timers"
            tint="mint"
            title={t("commands.tabs.timers")}
          >
            <TimersTab
              commands={items}
              onEdit={openEdit}
              onCreateTimer={() => openCreate({ timerEnabled: true })}
            />
          </CollapsibleSection>
          <CommandHelp onUseExample={(preset) => openCreate(preset)} />
        </div>
      </div>

      {/* ── Editor-Dialog ──────────────────────────────────────────── */}
      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editing ? t("commands.editTitle") : t("commands.createTitle")}
            </DialogTitle>
            <DialogDescription>
              {t("commands.fields.responseHint", {
                user: "{user}",
                count: "{count}",
                channel: "{channel}",
              })}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <Field>
              <FieldLabel htmlFor="cmd-name">
                {t("commands.fields.name")}
              </FieldLabel>
              <Input
                id="cmd-name"
                value={draft.name}
                onChange={(e) => {
                  setNameTouched(true);
                  setDraft({
                    ...draft,
                    name: e.target.value.replace(/^!+/, ""),
                  });
                }}
                onBlur={() => setNameTouched(true)}
                placeholder="discord"
                maxLength={40}
                invalid={nameTouched && nameError !== null}
              />
              {nameTouched && nameError !== null ? (
                <FieldError>{nameError}</FieldError>
              ) : (
                <FieldHint>{t("commands.fields.nameHint")}</FieldHint>
              )}
            </Field>

            <Field>
              <FieldLabel htmlFor="cmd-response">
                {t("commands.fields.response")}
              </FieldLabel>
              <Textarea
                ref={responseRef}
                id="cmd-response"
                rows={3}
                value={draft.response}
                onChange={(e) =>
                  setDraft({ ...draft, response: e.target.value })
                }
              />
              <div className="space-y-1 pt-1">
                <p className="text-meta text-muted-foreground">
                  {t("commands.fields.placeholdersInsert")}
                </p>
                <div className="flex flex-wrap gap-1">
                  {COMMAND_PLACEHOLDERS.map((token) => (
                    <button
                      key={token}
                      type="button"
                      onClick={() => insertPlaceholder(token)}
                      className="rounded border border-border bg-secondary/40 px-1.5 py-0.5 font-mono text-meta text-foreground transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {token}
                    </button>
                  ))}
                </div>
              </div>
            </Field>

            <div className="grid grid-cols-2 gap-3">
              <Field>
                <FieldLabel>{t("commands.fields.userLevel")}</FieldLabel>
                <Select
                  value={draft.userLevel}
                  onValueChange={(v) =>
                    setDraft({ ...draft, userLevel: v as UserLevel })
                  }
                >
                  <SelectTrigger aria-label={t("commands.fields.userLevel")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {USER_LEVELS.map((lvl) => (
                      <SelectItem key={lvl} value={lvl}>
                        {t(`commands.userLevel.${lvl}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldHint>
                  {t("commands.fields.userLevelHierarchyHint")}
                </FieldHint>
              </Field>
              <Field>
                <FieldLabel htmlFor="cmd-cooldown">
                  {t("commands.fields.cooldownSeconds")}
                </FieldLabel>
                <NumberInput
                  id="cmd-cooldown"
                  min={0}
                  max={MAX_COMMAND_COOLDOWN_SECONDS}
                  value={draft.cooldownSeconds ?? 0}
                  onValueChange={(raw) =>
                    setDraft({ ...draft, cooldownSeconds: Math.min(MAX_COMMAND_COOLDOWN_SECONDS, Math.max(0, Math.trunc(raw))) })
                  }
                />
              </Field>
            </div>

            <div className="flex items-center justify-between rounded-2xl border border-border p-3">
              <FieldLabel htmlFor="cmd-enabled" className="cursor-pointer">
                {t("commands.fields.enabled")}
              </FieldLabel>
              <Switch
                id="cmd-enabled"
                checked={draft.enabled}
                onCheckedChange={(v) => setDraft({ ...draft, enabled: v })}
              />
            </div>

            <TimerFieldsEditor draft={draft} setDraft={setDraft} />
          </div>

          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setEditorOpen(false)}
              disabled={saving}
            >
              {t("common.cancel")}
            </Button>
            <Button
              busy={saving}
              onClick={() => void save()}
              disabled={nameError !== null}
            >
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Löschbestätigung ───────────────────────────────────────── */}
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={t("commands.deleteConfirm", { name: deleteTarget?.name ?? "" })}
        description={t("common.deleteConfirmBody")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        variant="destructive"
        busy={deleting}
        onConfirm={() => void remove()}
      />
    </>
  );
}

/* ── Timer-Feld-Editor (im Dialog) ─────────────────────────────────── */

function TimerFieldsEditor({
  draft,
  setDraft,
}: {
  draft: CommandDraft;
  setDraft: (d: CommandDraft) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="space-y-3 rounded-2xl border border-border p-3">
      <div className="flex items-center justify-between">
        <FieldLabel htmlFor="timer-enabled" className="cursor-pointer">
          {t("commands.timer.enable")}
        </FieldLabel>
        <Switch
          id="timer-enabled"
          checked={draft.timerEnabled}
          onCheckedChange={(v) => setDraft({ ...draft, timerEnabled: v })}
        />
      </div>
      {draft.timerEnabled ? (
        <div className="grid grid-cols-2 gap-3">
          <Field>
            <FieldLabel htmlFor="timer-interval">
              {t("commands.timer.intervalMinutes")}
            </FieldLabel>
            <NumberInput
              id="timer-interval"
              min={1}
              value={draft.timerIntervalMinutes}
              onValueChange={(value) => setDraft({ ...draft, timerIntervalMinutes: Math.max(1, value) })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="timer-initial">
              {t("commands.timer.initialDelayMinutes")}
            </FieldLabel>
            <NumberInput
              id="timer-initial"
              min={0}
              value={draft.timerInitialDelayMinutes}
              onValueChange={(value) => setDraft({ ...draft, timerInitialDelayMinutes: Math.max(0, value) })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="timer-minmsgs">
              {t("commands.timer.chatMessagesMin")}
            </FieldLabel>
            <NumberInput
              id="timer-minmsgs"
              min={0}
              value={draft.timerMinChatMessages}
              onValueChange={(value) => setDraft({ ...draft, timerMinChatMessages: Math.max(0, value) })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="timer-random">
              {t("commands.timer.randomDelayPercent")}
            </FieldLabel>
            <NumberInput
              id="timer-random"
              min={0}
              max={100}
              value={Math.round(
                (draft.timerRandomDelayMinutes /
                  Math.max(1, draft.timerIntervalMinutes)) *
                  100,
              )}
              onValueChange={(value) =>
                setDraft({
                  ...draft,
                  timerRandomDelayMinutes: Math.round((Math.max(0, Math.min(100, value)) / 100) * draft.timerIntervalMinutes),
                })
              }
            />
          </Field>
          <div className="col-span-2 flex items-center justify-between rounded-md bg-muted/50 px-3 py-2">
            <FieldLabel htmlFor="timer-live" className="cursor-pointer">
              {t("commands.timer.onlyWhenLive")}
            </FieldLabel>
            <Switch
              id="timer-live"
              checked={draft.timerOnlyWhenLive}
              onCheckedChange={(v) =>
                setDraft({ ...draft, timerOnlyWhenLive: v })
              }
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}


/* ── Timer-Tab ─────────────────────────────────────────────────────── */

/**
 * Anzeigetick der Timer-Badges — bewusst identisch zum Scheduler-Tick
 * (TIMER_TICK_MS in hooks/use-commands.ts, 15 s): häufiger zu aktualisieren
 * wäre genauer, als die Timer überhaupt ausgewertet werden (Befund 11.11.).
 */
const TIMER_DISPLAY_TICK_MS = 15_000;

function TimersTab({
  commands,
  onEdit,
  onCreateTimer,
}: {
  commands: CommandWithTimer[];
  onEdit: (c: CommandWithTimer) => void;
  onCreateTimer: () => void;
}): React.JSX.Element {
  const { t, lang } = useI18n();
  const withTimers = commands.filter((c) => c.timerEnabled);
  const hasTimers = withTimers.length > 0;

  // Uhr im State statt Date.now() im Render (Befund 11.11.): ohne Re-Render
  // veraltete die Anzeige, und jeder Re-Render rechnete mit einer neuen „Jetzt".
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!hasTimers) return; // ohne Timer keine tickende Anzeige nötig
    // Beim Übergang "kein Timer → Timer aktiv" sofort nachziehen: sonst rechnet
    // timerDue mit der Mount-Zeit und das Badge zeigt bis zu 15 s einen
    // Zeitstempel in der Vergangenheit statt "Jetzt" (Befund 11.11.).
    setNow(Date.now());
    const id = window.setInterval(
      () => setNow(Date.now()),
      TIMER_DISPLAY_TICK_MS,
    );
    return () => window.clearInterval(id);
  }, [hasTimers]);

  if (!hasTimers) {
    return (
      <EmptyState
        icon={Clock}
        title={t("commands.timer.notScheduled")}
        description={t("commands.timer.empty")}
        action={
          <Button size="sm" onClick={onCreateTimer}>
            <Plus aria-hidden="true" className="size-4" />
            {t("commands.timer.newTimer")}
          </Button>
        }
      />
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button size="sm" onClick={onCreateTimer}>
          <Plus aria-hidden="true" className="size-4" />
          {t("commands.timer.newTimer")}
        </Button>
      </div>
      <ul className="space-y-2">
        {withTimers.map((cmd) => {
          const due = getCommandTimerDecision(cmd, now);
          return (
            <li key={cmd.id}>
              <Card>
                <CardContent className="flex flex-wrap items-center gap-3 p-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-label font-semibold">!{cmd.name}</p>
                    <p className="text-meta text-muted-foreground">
                      {t("commands.timer.intervalMinutes")}:{" "}
                      {cmd.timerIntervalMinutes} ·{" "}
                      {t("commands.timer.initialDelayMinutes")}:{" "}
                      {cmd.timerInitialDelayMinutes} ·{" "}
                      {t("commands.timer.chatMessagesMin")}:{" "}
                      {cmd.timerMinChatMessages}
                      {cmd.timerOnlyWhenLive
                        ? ` · ${t("commands.timer.onlyWhenLive")}`
                        : ""}
                    </p>
                    <p className="text-meta text-muted-foreground">
                      {t("commands.timer.lastRun")}:{" "}
                      {cmd.timerLastRunAt === null
                        ? t("common.never")
                        : formatDateTime(cmd.timerLastRunAt, lang)}
                    </p>
                  </div>
                  <div className="text-right">
                    <Badge variant={due.due ? "neutral" : "outline"}>
                      {due.due
                        ? t("common.now")
                        : t(
                            `commands.timer.reasons.${due.reason ?? "interval"}`,
                          )}
                    </Badge>
                    {!due.due && due.nextEarliestMs !== undefined ? (
                      <p className="mt-1 text-meta text-muted-foreground">
                        {t("commands.timer.dueIn", {
                          time: formatDateTime(due.nextEarliestMs, lang),
                        })}
                      </p>
                    ) : null}
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-8"
                    onClick={() => onEdit(cmd)}
                    aria-label={t("common.edit")}
                  >
                    <Pencil aria-hidden="true" className="size-4" />
                  </Button>
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ── Alias-Tab ─────────────────────────────────────────────────────── */

function AliasesTab({
  items,
  aliases,
}: {
  items: CommandWithTimer[];
  aliases: CommandAlias[];
}): React.JSX.Element {
  const { t } = useI18n();
  const [commandId, setCommandId] = React.useState<string>("");
  const [alias, setAlias] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<string | null>(null);

  const effectiveCommandId = commandId || items[0]?.id || "";
  const commandAliases = aliases.filter(
    (a) => a.commandId === effectiveCommandId,
  );
  const allNames = new Set([
    ...items.map((c) => c.name.toLowerCase()),
    ...aliases.map((a) => a.alias.toLowerCase()),
  ]);

  const add = async (): Promise<void> => {
    const clean = alias.trim().replace(/^!+/, "").toLowerCase();
    if (!clean || !effectiveCommandId || allNames.has(clean)) return;
    setBusy(true);
    const ok = await useCommandsStore
      .getState()
      .setAliases(effectiveCommandId, [
        ...aliases
          .filter((a) => a.commandId === effectiveCommandId)
          .map((a) => a.alias),
        clean,
      ]);
    setBusy(false);
    if (ok) {
      setAlias("");
      toast.success(t("common.saved"));
    } else {
      toast.error(
        useCommandsStore.getState().saveError ?? t("errors.saveFailed"),
      );
    }
  };

  const removeAlias = async (name: string): Promise<void> => {
    setBusy(true);
    const ok = await useCommandsStore.getState().setAliases(
      effectiveCommandId,
      aliases
        .filter((a) => a.commandId === effectiveCommandId && a.alias !== name)
        .map((a) => a.alias),
    );
    setBusy(false);
    if (!ok)
      toast.error(
        useCommandsStore.getState().saveError ?? t("errors.saveFailed"),
      );
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>{t("commands.aliases.title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-caption text-muted-foreground">
            {t("commands.aliases.body")}
          </p>
          <Field>
            <FieldLabel>{t("commands.aliases.parent")}</FieldLabel>
            <Select value={effectiveCommandId} onValueChange={setCommandId}>
              <SelectTrigger aria-label={t("commands.aliases.parent")}>
                <SelectValue
                  placeholder={
                    items.length === 0 ? t("commands.empty.title") : undefined
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {items.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    !{c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <div className="flex items-end gap-2">
            <Field className="flex-1">
              <FieldLabel htmlFor="alias-input">
                {t("commands.aliases.add")}
              </FieldLabel>
              <Input
                id="alias-input"
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
                placeholder={t("commands.aliases.placeholder")}
                invalid={
                  alias.trim().length > 0 &&
                  allNames.has(alias.trim().replace(/^!+/, "").toLowerCase())
                }
              />
              {alias.trim().length > 0 &&
              allNames.has(alias.trim().replace(/^!+/, "").toLowerCase()) ? (
                <FieldError>{t("commands.aliases.conflict")}</FieldError>
              ) : null}
            </Field>
            <Button
              busy={busy}
              onClick={() => void add()}
              disabled={!alias.trim() || !effectiveCommandId}
            >
              <Plus aria-hidden="true" className="size-4" />
              {t("common.add")}
            </Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>
            {effectiveCommandId
              ? `!${items.find((c) => c.id === effectiveCommandId)?.name ?? ""}`
              : t("commands.aliases.empty")}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {commandAliases.length === 0 ? (
            <EmptyState title={t("commands.aliases.empty")} compact />
          ) : (
            <ul className="space-y-1">
              {commandAliases.map((a) => (
                <li
                  key={a.id}
                  className="flex items-center justify-between rounded-xl border border-border px-3 py-1.5"
                >
                  <span className="text-label">!{a.alias}</span>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7 text-destructive-text hover:text-destructive-text"
                    onClick={() => setDeleteTarget(a.alias)}
                    disabled={busy}
                    aria-label={`${t("common.remove")}: !${a.alias}`}
                  >
                    <Trash2 aria-hidden="true" className="size-3.5" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={t("commands.aliases.deleteConfirm", {
          name: deleteTarget ?? "",
        })}
        description={t("common.deleteConfirmBody")}
        confirmLabel={t("common.remove")}
        cancelLabel={t("common.cancel")}
        variant="destructive"
        busy={busy}
        onConfirm={async () => {
          if (!deleteTarget) return;
          await removeAlias(deleteTarget);
          setDeleteTarget(null);
        }}
      />
    </div>
  );
}

/* ── Import/Export-Tab ─────────────────────────────────────────────── */

function TransferTab(): React.JSX.Element {
  const { t } = useI18n();
  const exportCommands = useCommandsStore((s) => s.exportCommands);
  const importCommands = useCommandsStore((s) => s.importCommands);

  const [paste, setPaste] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [parseError, setParseError] = React.useState<string | null>(null);
  const fileRef = React.useRef<HTMLInputElement | null>(null);

  const runImport = async (raw: string): Promise<void> => {
    setParseError(null);
    let payload: CommandImportExport;
    try {
      payload = JSON.parse(raw) as CommandImportExport;
      if (!Array.isArray(payload.commands)) throw new Error("commands fehlt");
    } catch {
      setParseError(t("commands.transfer.importInvalid"));
      return;
    }
    setBusy(true);
    const result = await importCommands(payload);
    setBusy(false);
    if (result) {
      toast.success(
        t("commands.transfer.importResult", {
          imported: result.imported,
          skipped: result.skipped,
        }),
      );
      setPaste("");
    } else {
      toast.error(useCommandsStore.getState().saveError ?? t("errors.generic"));
    }
  };

  const onFile = async (file: File): Promise<void> => {
    try {
      const text = await file.text();
      await runImport(text);
    } catch {
      setParseError(t("commands.transfer.importInvalid"));
    }
  };

  const doExportCopy = async (): Promise<void> => {
    const ok = await copyToClipboard(JSON.stringify(exportCommands(), null, 2));
    toast[ok ? "success" : "error"](
      ok ? t("common.copied") : t("common.copyFailed"),
    );
  };

  const doExportDownload = (): void => {
    const blob = new Blob([JSON.stringify(exportCommands(), null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `cactus-commands-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Upload aria-hidden="true" className="size-4" />
            {t("commands.transfer.importTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-caption text-muted-foreground">
            {t("commands.transfer.importBody")}
          </p>
          <Textarea
            rows={6}
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
            placeholder={t("commands.transfer.importPaste")}
            className="text-tech text-caption"
            aria-label={t("commands.transfer.importPaste")}
          />
          {parseError ? (
            <FieldError role="alert">{parseError}</FieldError>
          ) : null}
          <div className="flex gap-2">
            <Button
              busy={busy}
              onClick={() => void runImport(paste)}
              disabled={!paste.trim()}
            >
              {t("commands.transfer.importRun")}
            </Button>
            <Button
              variant="outline"
              onClick={() => fileRef.current?.click()}
              disabled={busy}
            >
              {t("commands.transfer.importFile")}
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void onFile(f);
                e.target.value = "";
              }}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Download aria-hidden="true" className="size-4" />
            {t("commands.transfer.exportTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-caption text-muted-foreground">
            {t("commands.transfer.exportBody")}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => void doExportCopy()}>
              {t("commands.transfer.exportCopy")}
            </Button>
            <Button variant="outline" onClick={doExportDownload}>
              {t("commands.transfer.exportDownload")}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
