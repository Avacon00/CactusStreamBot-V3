/**
 * Aktionen (Automations-Baukasten): Liste, Test-Knopf, Protokoll seit App-Start und Zähler.
 * Der Test-Knopf führt die Kette WIRKLICH aus (auch Chat- und OBS-Schritte); das sagt die Bestätigung vorher.
 */

import * as React from "react";
import { Pencil, Play, Plus, RotateCcw, Trash2, Workflow } from "lucide-react";
import type { ActionDefinition, ActionTrigger } from "@cactus/contracts";
import { PageHeader } from "@/components/layout/page-header";
import { ActionEditor } from "@/components/actions/action-editor";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { runActionManually } from "@/hooks/use-actions";
import { useI18n } from "@/i18n";
import { countersRepo, type Counter } from "@/services/database/repositories/counters";
import { useActionLogStore } from "@/stores/useActionLogStore";
import { useActionsStore } from "@/stores/useActionsStore";
import { statusText } from "@/lib/status-text";

type Translate = ReturnType<typeof useI18n>["t"];

function triggerLabel(trigger: ActionTrigger, t: Translate): string {
  switch (trigger.kind) {
    case "command":
      return `!${trigger.name}`;
    case "event":
      return t(`actions.events.${trigger.event}`);
    case "timer":
      return t("actions.triggerTimer", { minutes: String(trigger.everyMinutes) });
    case "manual":
      return t("actions.triggers.manual");
  }
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export default function ActionsPage(): React.JSX.Element {
  const { t } = useI18n();
  const { items, loading, error } = useActionsStore();
  const log = useActionLogStore((s) => s.entries);
  const [editing, setEditing] = React.useState<ActionDefinition | null>(null);
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<ActionDefinition | null>(null);
  const [testTarget, setTestTarget] = React.useState<ActionDefinition | null>(null);
  const [counters, setCounters] = React.useState<Counter[]>([]);

  const loadCounters = React.useCallback(() => {
    void countersRepo.list().then(setCounters).catch(() => setCounters([]));
  }, []);

  React.useEffect(() => {
    void useActionsStore.getState().load();
    loadCounters();
  }, [loadCounters]);

  // Nach jedem Lauf stehen Zähler und Lauf-Zahlen anders.
  React.useEffect(() => {
    if (log.length === 0) return;
    loadCounters();
    void useActionsStore.getState().load();
  }, [log.length, loadCounters]);

  const toggle = async (action: ActionDefinition, enabled: boolean): Promise<void> => {
    try {
      await useActionsStore.getState().setEnabled(action.id, enabled);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
    }
  };

  const runTest = async (): Promise<void> => {
    const target = testTarget;
    setTestTarget(null);
    if (target === null) return;
    try {
      const result = await runActionManually(target.id);
      if (result.status === "ok") toast.success(t("actions.testDone", { name: target.name }));
      else toast.warning(t("actions.testProblems", { name: target.name }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const remove = async (): Promise<void> => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (target === null) return;
    try {
      await useActionsStore.getState().remove(target.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
    }
  };

  const resetCounter = async (c: Counter): Promise<void> => {
    try {
      await countersRepo.apply(c.name, "reset", 0);
      loadCounters();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const deleteCounter = async (c: Counter): Promise<void> => {
    try {
      await countersRepo.remove(c.name);
      loadCounters();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <>
      <PageHeader
        title={t("actions.title")}
        subtitle={t("actions.subtitle")}
        actions={
          <Button
            size="page"
            onClick={() => {
              setEditing(null);
              setEditorOpen(true);
            }}
          >
            <Plus aria-hidden="true" className="size-4" />
            {t("actions.newAction")}
          </Button>
        }
      />

      {error !== null ? (
        <Alert variant="destructive" onRetry={() => void useActionsStore.getState().load()} retryLabel={t("common.retry")}>
          {t("errors.loadFailed")}: <span className="break-ids">{error}</span>
        </Alert>
      ) : null}

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <CollapsibleSection id="actions-list" tint="gelb" title={t("actions.listTitle")} subtitle={t("actions.listSubtitle")}>
            {items.length === 0 && !loading ? (
              <EmptyState
                icon={Workflow}
                title={t("actions.empty.title")}
                description={t("actions.empty.body")}
                action={
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setEditing(null);
                      setEditorOpen(true);
                    }}
                  >
                    <Plus aria-hidden="true" className="size-4" />
                    {t("actions.newAction")}
                  </Button>
                }
              />
            ) : (
              <ul className="space-y-2.5" aria-label={t("actions.listTitle")}>
                {items.map((action) => (
                  <li key={action.id} data-testid={`action-${action.id}`} className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-background p-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-display text-[length:14px] font-semibold">{action.name}</span>
                        <Badge variant="info">{triggerLabel(action.trigger, t)}</Badge>
                      </div>
                      <p className="mt-1 text-caption text-muted-foreground">
                        {t("actions.stepCount", { count: String(action.steps.length) })} · {action.runCount === 0 ? t("actions.neverRun") : t("actions.runCount", { count: String(action.runCount) })}
                      </p>
                    </div>
                    <Switch checked={action.enabled} onCheckedChange={(v) => void toggle(action, v)} aria-label={t("actions.enabledFor", { name: action.name })} />
                    <Button type="button" size="sm" variant="outline" onClick={() => setTestTarget(action)} aria-label={t("actions.testFor", { name: action.name })}>
                      <Play aria-hidden="true" className="size-3.5" />
                      {t("actions.test")}
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={t("actions.editFor", { name: action.name })}
                      onClick={() => {
                        setEditing(action);
                        setEditorOpen(true);
                      }}
                    >
                      <Pencil aria-hidden="true" className="size-4" />
                    </Button>
                    <Button type="button" size="icon" variant="ghost" aria-label={t("actions.deleteFor", { name: action.name })} onClick={() => setDeleteTarget(action)}>
                      <Trash2 aria-hidden="true" className="size-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </CollapsibleSection>
        </div>

        <div className="min-w-0 space-y-5">
          <CollapsibleSection id="actions-log" tint="blau" title={t("actions.log.title")} subtitle={t("actions.log.hint")}>
            {log.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("actions.log.empty")}</p>
            ) : (
              <>
                <ul className="max-h-96 space-y-2 overflow-y-auto" aria-label={t("actions.log.title")}>
                  {log.map((entry) => (
                    <li key={entry.id} className="rounded-xl border border-border bg-background p-2.5 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={entry.status === "ok" ? "success" : entry.status === "skipped" ? "neutral" : "danger"}>{t(`actions.log.status.${entry.status}`)}</Badge>
                        <span className="font-medium">{entry.actionName}</span>
                        <span className="text-caption text-muted-foreground">
                          {entry.trigger} · {formatTime(entry.startedAtMs)}
                          {entry.test ? ` · ${t("actions.log.test")}` : ""}
                        </span>
                      </div>
                      {entry.skipReason !== undefined ? <p className="text-caption text-muted-foreground">{t(`actions.log.skip.${entry.skipReason}`)}</p> : null}
                      {entry.steps.filter((s) => !s.ok).map((s, i) => (
                        <p key={i} className="text-caption text-destructive-text break-ids">
                          {t(`actions.steps.${s.type}`)}: {statusText(t, s.detail)}
                        </p>
                      ))}
                    </li>
                  ))}
                </ul>
                <Button type="button" size="sm" variant="ghost" className="mt-2" onClick={() => useActionLogStore.getState().clear()}>
                  {t("actions.log.clear")}
                </Button>
              </>
            )}
          </CollapsibleSection>

          <CollapsibleSection id="actions-counters" tint="mint" title={t("actions.counters.title")} subtitle={t("actions.counters.hint")}>
            {counters.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("actions.counters.empty")}</p>
            ) : (
              <ul className="space-y-2" aria-label={t("actions.counters.title")}>
                {counters.map((c) => (
                  <li key={c.name} className="flex items-center gap-2 rounded-xl border border-border bg-background p-2.5">
                    <code className="font-mono text-sm">{`{counter:${c.name}}`}</code>
                    <span className="ml-auto font-display text-[length:15px] font-semibold tabular-nums">{c.value}</span>
                    <Button type="button" size="icon" variant="ghost" aria-label={t("actions.counters.resetFor", { name: c.name })} onClick={() => void resetCounter(c)}>
                      <RotateCcw aria-hidden="true" className="size-4" />
                    </Button>
                    <Button type="button" size="icon" variant="ghost" aria-label={t("actions.counters.deleteFor", { name: c.name })} onClick={() => void deleteCounter(c)}>
                      <Trash2 aria-hidden="true" className="size-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </CollapsibleSection>

          <CollapsibleSection id="actions-help" tint="lila" title={t("actions.help.title")} subtitle={t("actions.help.body")} defaultOpen={false}>
            <p className="text-sm">{t("actions.help.variables")}</p>
            <p className="mt-2 text-sm text-muted-foreground">{t("actions.help.safety")}</p>
          </CollapsibleSection>
        </div>
      </div>

      <ActionEditor open={editorOpen} onOpenChange={setEditorOpen} initial={editing} />

      <ConfirmDialog
        open={testTarget !== null}
        onOpenChange={(open) => {
          if (!open) setTestTarget(null);
        }}
        title={t("actions.testConfirm.title", { name: testTarget?.name ?? "" })}
        description={t("actions.testConfirm.body")}
        confirmLabel={t("actions.test")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => void runTest()}
      />
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={t("actions.deleteConfirm", { name: deleteTarget?.name ?? "" })}
        description={t("common.deleteConfirmBody")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        variant="destructive"
        onConfirm={() => void remove()}
      />
    </>
  );
}
