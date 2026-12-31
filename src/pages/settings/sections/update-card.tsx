import { securityService } from "@/services/security";
import { VaultUnlockForm } from "@/components/settings/vault-unlock-form";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { preference, remember } from "@/services/updates";
import { useLiveStreamStore } from "@/stores/useLiveStreamStore";
import * as React from "react";
import { Download, RefreshCw } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useI18n } from "@/i18n";
import { appService } from "@/services/app";
import {
  RELEASES_URL,
  updateErrorKind,
  updatesService,
  type UpdateInfo,
  type UpdateProgress,
  type UpdateStatus,
} from "@/services/updates";

const manualCheck = "cactus:manual-update-check";

async function vaultLocked(): Promise<boolean> {
  const vault = await securityService.status();
  return vault.enabled && vault.locked;
}

type Phase =
  | { kind: "unlock" }
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "current" }
  | { kind: "available"; info: UpdateInfo }
  | { kind: "installing"; info: UpdateInfo }
  | { kind: "installed"; info: UpdateInfo }
  | { kind: "error"; error: string };

export function UpdateCard({ startup = false }: { startup?: boolean }): React.JSX.Element | null {
  const [auto, setAuto] = React.useState(() => preference("auto", "yes") === "yes");
  const [alpha, setAlpha] = React.useState(() => preference("alpha", "yes") === "yes");
  const live = useLiveStreamStore((s) => s.live);
  const { t } = useI18n();
  const [status, setStatus] = React.useState<UpdateStatus | null>(null);
  const [phase, setPhase] = React.useState<Phase>({ kind: "idle" });
  const [confirming, setConfirming] = React.useState(false);
  const [progress, setProgress] = React.useState<UpdateProgress | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    if (startup && !auto) return;
    void updatesService.status().then((s) => !cancelled && setStatus(s)).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [auto, startup]);

  React.useEffect(() => {
    if (!startup || !auto || !status?.configured) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let generation = 0;
    const stop = () => {
      cancelled = true;
      clearTimeout(timer);
    };
    const schedule = () => {
      clearTimeout(timer);
      const attempt = ++generation;
      if (!cancelled) timer = setTimeout(() => void run(attempt), 3500);
    };
    const run = async (attempt: number) => {
      if (await vaultLocked().catch(() => true) || cancelled || attempt !== generation) return;
      unsubscribe();
      void updatesService.check(alpha).then((info) => {
        if (!cancelled && info && preference("auto") !== "no" && preference("skip") !== info.version &&
            (preference("alpha", "yes") === "yes") === alpha) setPhase({ kind: "available", info });
      }).catch(() => undefined);
    };
    const unsubscribe = securityService.onAvailable(schedule);
    window.addEventListener(manualCheck, stop);
    schedule();
    return () => {
      stop();
      unsubscribe();
      window.removeEventListener(manualCheck, stop);
    };
  }, [startup, auto, alpha, status]);

  const check = async (): Promise<void> => {
    window.dispatchEvent(new Event(manualCheck));
    setPhase({ kind: "checking" });
    try {
      if (await vaultLocked()) {
        setPhase({ kind: "unlock" });
        return;
      }
      const info = await updatesService.check(alpha);
      setPhase(info === null ? { kind: "current" } : { kind: "available", info });
    } catch (err) {
      setPhase({ kind: "error", error: updateErrorKind(err) });
    }
  };

  const install = async (info: UpdateInfo): Promise<void> => {
    setConfirming(false);
    setProgress(null);
    setPhase({ kind: "installing", info });
    let stop: (() => void) | null = null;
    try {
      stop = await updatesService.onProgress(setProgress);
      await updatesService.install(info.version);
      setPhase({ kind: "installed", info });
      if (!status?.portable) await updatesService.restart();
    } catch (err) {
      setPhase({ kind: "error", error: updateErrorKind(err) });
    } finally {
      stop?.();
    }
  };

  const openReleases = (): void => {
    void appService.openExternalUrl(RELEASES_URL).catch(() => undefined);
  };

  const percent = progress && progress.total ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100)) : null;
  const busy = phase.kind === "checking" || phase.kind === "installing";
  const info = phase.kind === "available" || phase.kind === "installing" || phase.kind === "installed" ? phase.info : null;

  const dismiss = () => setPhase({ kind: "idle" });
  if (startup && (phase.kind === "idle" || (live && !busy))) return null;
  const card = (
    <Card>
      <CardHeader>
        <CardTitle>{t("settings.supportPage.updates.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-caption text-muted-foreground">{t("settings.supportPage.updates.intro")}</p>

        {!startup && <fieldset disabled={busy} className="grid gap-2 text-sm">
          <label><input type="checkbox" checked={auto} onChange={(e) => {
            remember("auto", e.target.checked ? "yes" : "no"); setAuto(e.target.checked);
          }} /> {t("settings.supportPage.updates.auto")}</label>
          <label><input type="checkbox" checked={alpha} onChange={(e) => {
            remember("alpha", e.target.checked ? "yes" : "no"); setAlpha(e.target.checked); dismiss();
          }} /> {t("settings.supportPage.updates.alpha")}</label>
        </fieldset>}
        {live && <Alert variant="info">{t("settings.supportPage.updates.errors.busy")}</Alert>}
        {status !== null && !status.configured ? (
          <Alert variant="info">{t("settings.supportPage.updates.notConfigured")}</Alert>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" onClick={() => void check()} disabled={busy || status === null}>
              <RefreshCw aria-hidden="true" className="size-4" />
              {t("settings.supportPage.updates.check")}
            </Button>
            {status ? <span className="text-caption text-muted-foreground">{t("settings.supportPage.updates.current", { version: status.currentVersion })}</span> : null}
          </div>
        )}

        {phase.kind === "unlock" && (
          <VaultUnlockForm inputId={startup ? "startup-update-password" : "update-password"} autoFocus onUnlocked={() => void check()} />
        )}
        <div role="status" aria-live="polite" className="space-y-2">
          {phase.kind === "checking" ? <p className="text-caption">{t("settings.supportPage.updates.checking")}</p> : null}
          {phase.kind === "current" ? <p className="text-caption">{t("settings.supportPage.updates.upToDate")}</p> : null}
          {info && phase.kind === "available" ? (
            <div className="space-y-2 rounded-2xl border border-border bg-field p-3">
              <p className="text-sm font-medium">{t("settings.supportPage.updates.available", { version: info.version })}</p>
              {info.notes ? <p className="whitespace-pre-line text-caption text-muted-foreground">{info.notes}</p> : null}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={dismiss}>{t("settings.supportPage.updates.later")}</Button>
                <Button variant="outline" onClick={() => { remember("skip", info.version); dismiss(); }}>{t("settings.supportPage.updates.skip")}</Button>
              </div>
              {status?.canSelfInstall ? (
                <Button type="button" disabled={live} onClick={() => setConfirming(true)}>
                  <Download aria-hidden="true" className="size-4" />
                  {t("settings.supportPage.updates.install")}
                </Button>
              ) : (
                <div className="space-y-2">
                  <p className="text-caption text-muted-foreground">{t(status?.portable ? "settings.supportPage.updates.manualPortable" : "settings.supportPage.updates.manualOnly")}</p>
                  <Button type="button" variant="outline" onClick={openReleases}>
                    {t("settings.supportPage.updates.openReleases")}
                  </Button>
                </div>
              )}
            </div>
          ) : null}
          {phase.kind === "installing" ? (
            <p className="text-caption">
              {percent === null ? t("settings.supportPage.updates.installing") : t("settings.supportPage.updates.installingPercent", { percent: String(percent) })}
            </p>
          ) : null}
          {phase.kind === "installed" ? (
            <div className="space-y-2">
              <p className="text-caption">{t("settings.supportPage.updates.installed", { version: phase.info.version })}</p>
              <Button type="button" onClick={() => void updatesService.restart()}>
                {t("settings.supportPage.updates.restart")}
              </Button>
            </div>
          ) : null}
          {phase.kind === "error" ? (
            <Alert variant={phase.error === "no-release" ? "info" : "destructive"}>{t(`settings.supportPage.updates.errors.${phase.error}`)}</Alert>
          ) : null}
        </div>
      </CardContent>

      <ConfirmDialog
        open={confirming && info !== null}
        onOpenChange={setConfirming}
        title={t("settings.supportPage.updates.confirmTitle", { version: info?.version ?? "" })}
        description={t("settings.supportPage.updates.confirmBody")}
        confirmLabel={t("settings.supportPage.updates.confirmInstall")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => (info ? void install(info) : undefined)}
      />
    </Card>
  );
  return startup ? <Dialog open onOpenChange={(open) => { if (!open && !busy) dismiss(); }}>
    <DialogContent aria-describedby={undefined} className="max-h-[85vh] overflow-y-auto">
      <DialogTitle>{t("settings.supportPage.updates.title")}</DialogTitle>{card}
    </DialogContent>
  </Dialog> : card;
}
