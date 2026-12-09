import * as React from "react";
import { Check, Play, RotateCcw, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useI18n } from "@/i18n";
import {
  REHEARSAL_STEPS, runRehearsalStep, type RehearsalFrame, type RehearsalProblem,
  type RehearsalStep, type RehearsalTarget,
} from "@/services/overlays/rehearsal";

type StepState = { status: "running" | "done" | "skipped" | "failed"; problem?: RehearsalProblem; error?: string };
type FrameState = RehearsalFrame & { key: number };

export function StreamRehearsal({ available }: { available: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const [target, setTarget] = React.useState<RehearsalTarget>("preview");
  const [runState, setRunState] = React.useState<"idle" | "running" | "complete" | "stopped">("idle");
  const [steps, setSteps] = React.useState<Partial<Record<RehearsalStep, StepState>>>({});
  const [frame, setFrame] = React.useState<FrameState | null>(null);
  const controller = React.useRef<AbortController | null>(null);
  const frameKey = React.useRef(0);
  const frameElement = React.useRef<HTMLIFrameElement>(null);
  const running = runState === "running";

  React.useEffect(() => () => controller.current?.abort(), []);

  const sendFrame = React.useCallback((): void => {
    if (!frame) return;
    frameElement.current?.contentWindow?.postMessage(
      { type: "cactus-rehearsal", payload: frame.payload },
      new URL(frame.url).origin,
    );
  }, [frame]);

  React.useEffect(sendFrame, [sendFrame]);

  async function run(selection: readonly RehearsalStep[]): Promise<void> {
    if (controller.current) return;
    const current = new AbortController();
    controller.current = current;
    const { signal } = current;
    setRunState("running");
    setSteps({});
    try {
      for (const step of selection) {
        signal.throwIfAborted();
        setSteps(states => ({ ...states, [step]: { status: "running" } }));
        const key = ++frameKey.current;
        try {
          const problem = await runRehearsalStep(step, target, t(`overlays.rehearsal.steps.${step}`),
            t("overlays.rehearsal.sample"), next => { if (!signal.aborted) setFrame({ ...next, key }); }, signal);
          if (!signal.aborted) setSteps(states => ({ ...states, [step]: problem ? { status: "skipped", problem } : { status: "done" } }));
        } catch (error) {
          if (signal.aborted) throw error;
          setSteps(states => ({ ...states, [step]: { status: "failed", error: error instanceof Error ? error.message : String(error) } }));
        }
        setFrame(null);
      }
      setRunState("complete");
    } catch {
      if (signal.aborted) setRunState("stopped");
    } finally {
      setFrame(null);
      controller.current = null;
    }
  }

  return (
    <CollapsibleSection id="ov-stream-rehearsal" className="mb-4" tint="lila" defaultOpen={false} keepMounted={running}
      title={t("overlays.rehearsal.title")} subtitle={t("overlays.rehearsal.intro")}>
      <div className="space-y-3">
        <ol className="grid gap-2 sm:grid-cols-5">
          {REHEARSAL_STEPS.map(step => {
            const state = steps[step];
            return (
              <li key={step} className="min-w-0">
                <Button type="button" variant="outline" size="sm" className="w-full justify-start" disabled={running || !available}
                  onClick={() => void run([step])} aria-label={t("overlays.rehearsal.repeat", { step: t(`overlays.rehearsal.steps.${step}`) })}>
                  {state?.status === "done" ? <Check aria-hidden="true" className="size-3.5" /> : <RotateCcw aria-hidden="true" className="size-3.5" />}
                  {t(`overlays.rehearsal.steps.${step}`)}
                </Button>
                {state ? <p className="mt-1 text-meta text-muted-foreground" aria-live="polite">
                  {state.problem ? t(`overlays.rehearsal.problems.${state.problem}`) : state.error ?? t(`overlays.rehearsal.status.${state.status}`)}
                </p> : null}
              </li>
            );
          })}
        </ol>
        {frame ? (
          <iframe key={frame.key} ref={frameElement} src={frame.url} onLoad={sendFrame} allow="autoplay"
            title={t("overlays.rehearsal.preview")} className="h-[min(48vh,390px)] w-full rounded-lg border border-border bg-background" />
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {running ? (
            <Button type="button" variant="outline" size="sm" onClick={() => controller.current?.abort()}>
              <Square aria-hidden="true" className="size-3.5" />{t("overlays.rehearsal.stop")}
            </Button>
          ) : (
            <Button type="button" size="sm" disabled={!available} onClick={() => void run(REHEARSAL_STEPS)}>
              <Play aria-hidden="true" className="size-3.5" />{t("overlays.rehearsal.start")}
            </Button>
          )}
          <p className="text-caption text-muted-foreground" role="status">
            {runState === "complete" ? t("overlays.rehearsal.complete")
              : runState === "stopped" ? t("overlays.rehearsal.stopped")
              : !available ? t("overlays.rehearsal.gateway")
              : target === "obs" ? t("overlays.rehearsal.obsHint") : t("overlays.rehearsal.previewHint")}
          </p>
          <div className="ml-auto">
            <SegmentedControl value={target} onChange={setTarget} disabled={running} ariaLabel={t("overlays.rehearsal.target")}
              options={[{ value: "preview", label: t("overlays.rehearsal.preview") }, { value: "obs", label: "OBS" }]} />
          </div>
        </div>
      </div>
    </CollapsibleSection>
  );
}
