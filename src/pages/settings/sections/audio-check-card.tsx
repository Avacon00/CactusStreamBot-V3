import * as React from "react";
import { Music2, Volume2 } from "lucide-react";
import { OBS_TTS_SOURCE_NAME, type AudioSettings } from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { useObsMonitoring } from "@/hooks/use-obs";
import { applyLocalAudioOutput } from "@/services/audio-output";
import { obsClient } from "@/services/obs/client";
import { obsMonitoringService, presentObsMonitoring } from "@/services/obs/monitoring";
import { ttsService } from "@/services/tts";

type TestRoute = "local-preview" | "obs-source";
type TestBlock = "obsDisconnected" | "sourceMissing" | "ttsDisabled" | "engineMissing" | "unsupportedVoice";
type TestStatus =
  | { kind: "checking" | "waiting" | "cancelled" }
  | { kind: "done" | "failed"; route: TestRoute }
  | { kind: "blocked"; reason: TestBlock };

async function checkRequirements(route: TestRoute): Promise<TestBlock | null> {
  if (route === "obs-source") {
    if (!obsClient.isConnected()) return "obsDisconnected";
    const { inputs } = await obsClient.request("GetInputList");
    if (!Array.isArray(inputs)) throw new Error("invalid OBS input list");
    if (!inputs.some((input) =>
      input?.inputName === OBS_TTS_SOURCE_NAME && input.inputKind === "browser_source",
    )) return "sourceMissing";
  }

  const { enabled, provider } = ttsService.getSettings();
  if (!enabled) return "ttsDisabled";
  if (route === "obs-source" && provider === "webspeech") return "unsupportedVoice";
  if (provider === "system" && !(await ttsService.listEngines()).some((engine) => engine.available)) {
    return "engineMissing";
  }
  return null;
}

export function AudioCheckCard({ audio }: { audio: AudioSettings }): React.JSX.Element {
  const { t } = useI18n();
  const monitoring = useObsMonitoring();
  const monitoringShown = presentObsMonitoring(monitoring);
  const [status, setStatus] = React.useState<TestStatus | null>(null);
  const active = React.useRef<{ route: TestRoute; jobId?: string } | null>(null);

  React.useEffect(() => {
    const unsubscribe = ttsService.subscribe(({ jobs }) => {
      const running = active.current;
      if (!running?.jobId) return;
      const job = jobs.find(({ jobId }) => jobId === running.jobId);
      if (job?.state === "done" || job?.state === "failed") {
        active.current = null;
        setStatus({ kind: job.state, route: running.route });
      } else if (job?.state === "aborted") {
        active.current = null;
        setStatus({ kind: "cancelled" });
      }
    });
    return () => {
      unsubscribe();
      const jobId = active.current?.jobId;
      active.current = null;
      if (jobId) void ttsService.cancel(jobId);
    };
  }, []);

  const speakTest = async (route: TestRoute): Promise<void> => {
    if (active.current) return;
    const check: { route: TestRoute; jobId?: string } = { route };
    active.current = check;
    setStatus({ kind: "checking" });

    try {
      const reason = await checkRequirements(route);
      if (active.current !== check) return;
      if (reason) {
        active.current = null;
        setStatus({ kind: "blocked", reason });
        return;
      }

      // The preview job has its own route. The saved audio settings stay intact.
      const job = ttsService.enqueue({ text: "Cactus", source: "preview", route });
      if (!job) {
        active.current = null;
        setStatus({ kind: "failed", route });
        return;
      }
      check.jobId = job.jobId;
      setStatus({ kind: "waiting" });
    } catch {
      if (active.current !== check) return;
      active.current = null;
      setStatus(route === "obs-source" && !obsClient.isConnected()
        ? { kind: "blocked", reason: "obsDisconnected" }
        : { kind: "failed", route });
    }
  };

  const cancelTest = (): void => {
    const jobId = active.current?.jobId;
    active.current = null;
    if (jobId) void ttsService.cancel(jobId);
    setStatus({ kind: "cancelled" });
  };

  const playTestTone = async (): Promise<void> => {
    let ctx: AudioContext | undefined;
    try {
      ctx = new AudioContext();
      const playback = ctx;
      const osc = playback.createOscillator();
      const gain = playback.createGain();
      osc.frequency.value = 440;
      gain.gain.value = audio.previewVolume * 0.3;
      osc.connect(gain).connect(playback.destination);
      await applyLocalAudioOutput(playback, audio.outputDeviceId);
      osc.onended = () => void playback.close();
      osc.start();
      osc.stop(playback.currentTime + 0.5);
    } catch {
      if (ctx && ctx.state !== "closed") await ctx.close().catch(() => undefined);
      toast.error(t("settings.audio.test.localFailed"));
    }
  };

  const busy = status?.kind === "checking" || status?.kind === "waiting";
  const statusKey = (() => {
    switch (status?.kind) {
      case "blocked": return status.reason;
      case "done": return status.route === "obs-source" ? "obsDone" : "localDone";
      case "failed": return status.route === "obs-source" ? "obsFailed" : "localFailed";
      case "checking": return "checking";
      case "waiting": return "waiting";
      case "cancelled": return "cancelled";
      default: return null;
    }
  })();

  return (
    <Card>
      <CardHeader>
        <CardTitle id="audio-check" tabIndex={-1}>{t("settings.audio.test.title")}</CardTitle>
        <CardDescription className="text-label">{t("settings.audio.test.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <ol className="space-y-3">
          <li className="space-y-1 rounded-xl border border-border bg-field p-3">
            <h4 className="text-label font-semibold">{t("settings.audio.test.localTitle")}</h4>
            <p className="text-label text-muted-foreground">{t("settings.audio.test.localHint")}</p>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void playTestTone()}>
                <Music2 aria-hidden="true" className="size-4" />
                {t("settings.audio.test.playTest")}
              </Button>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void speakTest("local-preview")}>
                <Volume2 aria-hidden="true" className="size-4" />
                {t("settings.audio.test.speakTest")}
              </Button>
            </div>
          </li>
          <li className="space-y-1 rounded-xl border border-border bg-field p-3">
            <h4 className="text-label font-semibold">{t("settings.audio.test.obsTitle")}</h4>
            <p className="text-label text-muted-foreground">{t("settings.audio.test.obsHint")}</p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1">
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void speakTest("obs-source")}>
                {t("settings.audio.test.obsTest")}
              </Button>
              <AppLink className="text-label underline underline-offset-2" to="/settings/obs?focus=obs-browser-source">
                {t("settings.obs.browserSourceTitle")}
              </AppLink>
              <AppLink className="text-label underline underline-offset-2" to="/overlays?route=audio">
                {t("settings.audio.test.overlayLink")}
              </AppLink>
              <AppLink className="text-label underline underline-offset-2" to="/settings/tts?focus=tts-settings">
                {t("settings.sections.tts")}
              </AppLink>
            </div>
          </li>
          <li className="space-y-1 rounded-xl border border-border bg-field p-3">
            <h4 className="text-label font-semibold">{t("settings.audio.test.monitoringTitle")}</h4>
            <p className="text-label text-muted-foreground">{t("settings.audio.test.monitoringGuide")}</p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button variant="outline" size="sm" busy={monitoring.state === "reading"} onClick={() => void obsMonitoringService.refresh()}>
                {t("settings.audio.test.readMonitoring")}
              </Button>
              <span className="text-label text-muted-foreground" role="status">{t(monitoringShown.labelKey)}</span>
              {monitoringShown.retryable ? (
                <Button variant="outline" size="sm" onClick={() => void obsMonitoringService.retry()}>
                  {t("common.retry")}
                </Button>
              ) : null}
            </div>
            {monitoringShown.badge === "danger" || monitoringShown.badge === "warning" ? (
              <p className="break-ids text-label text-destructive-text">{monitoringShown.detail}</p>
            ) : null}
          </li>
        </ol>
        {statusKey ? (
          <Alert variant={status?.kind === "blocked" || status?.kind === "failed" ? "destructive" : status?.kind === "done" ? "success" : "info"}>
            {t(`settings.audio.test.${statusKey}`)}
          </Alert>
        ) : null}
        {busy ? (
          <Button variant="ghost" size="sm" onClick={cancelTest}>
            {t("settings.tts.test.cancel")}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
