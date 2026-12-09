/**
 * LiveQueuesWidget (§08/§13): Kompaktes Live-Cockpit für AutoMod/Unbans & TTS-Queue.
 *
 * Vermeidet den Kontextwechsel in Unterseiten während des Streams:
 * - Tab „Moderation": Shield-Mode-Schalter, AutoMod-Hold-Freigabe/Ablehnung, offene Unban-Anfragen.
 * - Tab „TTS-Queue": Laufende/wartende TTS-Jobs inkl. aktive Audio-Route & 1-Klick-Abbruch.
 */

import * as React from "react";
import {
  Check,
  ListChecks,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Volume2,
  X,
} from "lucide-react";
import { formatDateTime } from "@cactus/core";
import { Alert } from "@/components/ui/alert";
import { AppLink } from "@/components/ui/app-link";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useTtsStore } from "@/stores/useTtsStore";
import { useTwitchModerationStore } from "@/stores/useTwitchModerationStore";
import {
  scrollListHeightClass,
  type DashboardWidgetComponentProps,
} from "./widget-height";

export function LiveQueuesWidget({
  widget,
}: DashboardWidgetComponentProps = {}): React.JSX.Element {
  const { t, lang } = useI18n();
  const listHeightClass = scrollListHeightClass(widget?.h);

  const apiConnected = useConnectionStore(
    (s) => s.twitch.api.state === "connected",
  );
  const automodQueue = useTwitchModerationStore((s) => s.automodQueue);
  const unbanRequests = useTwitchModerationStore((s) => s.unbanRequests);
  const shieldActive = useTwitchModerationStore((s) => s.shieldActive);
  const modLoading = useTwitchModerationStore((s) => s.loading);
  const modError = useTwitchModerationStore((s) => s.error);
  const refreshLiveState = useTwitchModerationStore((s) => s.refreshLiveState);
  const decideAutoMod = useTwitchModerationStore((s) => s.decideAutoMod);
  const decideUnbanRequest = useTwitchModerationStore(
    (s) => s.decideUnbanRequest,
  );
  const toggleShieldMode = useTwitchModerationStore((s) => s.toggleShieldMode);

  const ttsQueue = useTtsStore((s) => s.queue);
  const cancelTts = useTtsStore((s) => s.cancel);
  const audio = useSettingsStore((s) => s.settings?.audio);

  const [tab, setTab] = React.useState<"moderation" | "tts">("moderation");
  const [busyKey, setBusyKey] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const loadedOnceRef = React.useRef(false);

  React.useEffect(() => {
    if (!apiConnected || loadedOnceRef.current || shieldActive !== null) return;
    loadedOnceRef.current = true;
    void refreshLiveState();
  }, [apiConnected, shieldActive, refreshLiveState]);

  const heldAutomod = automodQueue.filter((item) => item.status === "held");
  const modPendingCount = heldAutomod.length + unbanRequests.length;
  const activeTtsJobs = ttsQueue.filter(
    (job) => job.state === "queued" || job.state === "speaking",
  );
  const visibleTtsJobs = [
    ...activeTtsJobs,
    ...ttsQueue.filter((job) => job.state === "failed").slice(-3),
  ];

  const routeLabel = React.useMemo(() => {
    const obs = audio?.obsRoutingEnabled ?? false;
    const local = audio?.monitoringEnabled ?? true;
    if (obs && local) return t("dashboard.liveQueues.routeBoth");
    if (obs) return t("dashboard.liveQueues.routeObs");
    if (local) return t("dashboard.liveQueues.routeLocal");
    return t("dashboard.liveQueues.routeNone");
  }, [audio, t]);

  async function runModAction(
    key: string,
    fn: () => Promise<void>,
    successToast?: string,
  ): Promise<void> {
    if (busyKey !== null) return;
    setBusyKey(key);
    setActionError(null);
    try {
      await fn();
      if (successToast) toast.success(successToast);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  const visibleError = actionError ?? modError;

  return (
    <Card className="dashboard-widget-card h-full">
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle>
          <ListChecks
            aria-hidden="true"
            className="size-4 text-muted-foreground"
          />
          {t("dashboard.widgets.live-queues")}
        </CardTitle>
        <div className="flex items-center gap-1.5">
          {modPendingCount > 0 ? (
            <Badge variant="warning">{modPendingCount}</Badge>
          ) : null}
          {apiConnected ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7"
              onClick={() => {
                setActionError(null);
                void refreshLiveState();
              }}
              disabled={modLoading}
              aria-label={t("moderation.live.refresh")}
              title={t("moderation.live.refresh")}
            >
              <RefreshCw
                aria-hidden="true"
                className={cn("size-3.5", modLoading && "animate-spin")}
              />
            </Button>
          ) : null}
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as "moderation" | "tts")}
        >
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="moderation">
              <span>{t("dashboard.liveQueues.tabModeration")}</span>
              {modPendingCount > 0 ? (
                <Badge variant="warning">{modPendingCount}</Badge>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="tts">
              <span>{t("dashboard.liveQueues.tabTts")}</span>
              {activeTtsJobs.length > 0 ? (
                <Badge variant="info">{activeTtsJobs.length}</Badge>
              ) : null}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="moderation" className="space-y-2.5">
            {visibleError ? (
              <Alert variant="destructive">{visibleError}</Alert>
            ) : null}

            {/* Kompakte Shield-Mode-Zeile */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-secondary/25 px-2.5 py-1.5">
              <div className="flex items-center gap-1.5 text-caption">
                {shieldActive === true ? (
                  <ShieldAlert
                    aria-hidden="true"
                    className="size-3.5 text-destructive-text"
                  />
                ) : (
                  <ShieldCheck
                    aria-hidden="true"
                    className="size-3.5 text-success-text"
                  />
                )}
                <span>{t("moderation.live.shieldTitle")}</span>
                <Badge
                  variant={
                    shieldActive === true
                      ? "danger"
                      : shieldActive === false
                        ? "success"
                        : "outline"
                  }
                >
                  {shieldActive === true
                    ? t("moderation.live.shieldActive")
                    : shieldActive === false
                      ? t("moderation.live.shieldInactive")
                      : t("moderation.live.shieldUnknown")}
                </Badge>
              </div>
              <Button
                type="button"
                variant={shieldActive === true ? "outline" : "destructive"}
                size="sm"
                className="h-6 px-2 text-meta"
                busy={busyKey === "shield"}
                disabled={!apiConnected || busyKey !== null}
                onClick={() =>
                  void runModAction(
                    "shield",
                    () => toggleShieldMode(shieldActive !== true),
                    t(
                      shieldActive !== true
                        ? "moderation.live.shieldEnabledToast"
                        : "moderation.live.shieldDisabledToast",
                    ),
                  )
                }
              >
                {shieldActive === true
                  ? t("moderation.live.shieldDisable")
                  : t("moderation.live.shieldEnable")}
              </Button>
            </div>

            {!apiConnected ? (
              <p className="text-caption text-muted-foreground">
                {t("moderation.live.disconnected")}{" "}
                <AppLink
                  to="/settings/accounts"
                  className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
                >
                  {t("settings.sections.accounts")}
                </AppLink>
              </p>
            ) : modPendingCount === 0 ? (
              <EmptyState
                icon={ShieldCheck}
                title={t("dashboard.liveQueues.modEmpty")}
                compact
              />
            ) : (
              <ul
                className={cn(
                  "space-y-2 overflow-y-auto pr-1",
                  listHeightClass,
                )}
                aria-label={t("dashboard.liveQueues.tabModeration")}
              >
                {heldAutomod.map((item) => (
                  <li
                    key={`am-${item.messageId}`}
                    className="space-y-1.5 rounded-2xl border border-border p-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5 text-meta">
                      <span className="font-medium text-foreground">
                        {item.userName || item.userId}
                      </span>
                      <div className="flex items-center gap-1">
                        <Badge variant="warning">
                          {t("moderation.live.automodTitle")}
                        </Badge>
                        {item.reason ? (
                          <Badge variant="outline">{item.reason}</Badge>
                        ) : null}
                      </div>
                    </div>
                    <p className="text-caption break-words">{item.text}</p>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-6 px-2 text-meta"
                        busy={busyKey === `am:${item.messageId}`}
                        disabled={busyKey !== null}
                        onClick={() =>
                          void runModAction(
                            `am:${item.messageId}`,
                            () => decideAutoMod(item.messageId, "ALLOW"),
                            t("moderation.live.actionDone"),
                          )
                        }
                      >
                        <Check aria-hidden="true" className="size-3" />
                        {t("moderation.live.allow")}
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        className="h-6 px-2 text-meta"
                        busy={busyKey === `am:${item.messageId}`}
                        disabled={busyKey !== null}
                        onClick={() =>
                          void runModAction(
                            `am:${item.messageId}`,
                            () => decideAutoMod(item.messageId, "DENY"),
                            t("moderation.live.actionDone"),
                          )
                        }
                      >
                        <X aria-hidden="true" className="size-3" />
                        {t("moderation.live.deny")}
                      </Button>
                    </div>
                  </li>
                ))}

                {unbanRequests.map((req) => (
                  <li
                    key={`ub-${req.id}`}
                    className="space-y-1.5 rounded-2xl border border-border p-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5 text-meta">
                      <span className="font-medium text-foreground">
                        {req.userName || req.userId}
                      </span>
                      <span className="text-tech text-muted-foreground">
                        {formatDateTime(req.createdAtMs, lang)}
                      </span>
                    </div>
                    <p className="text-caption break-words">{req.text}</p>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-6 px-2 text-meta"
                        busy={busyKey === `ub:${req.id}`}
                        disabled={busyKey !== null}
                        onClick={() =>
                          void runModAction(
                            `ub:${req.id}`,
                            () => decideUnbanRequest(req.id, "approved"),
                            t("moderation.live.actionDone"),
                          )
                        }
                      >
                        <Check aria-hidden="true" className="size-3" />
                        {t("moderation.live.approve")}
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        className="h-6 px-2 text-meta"
                        busy={busyKey === `ub:${req.id}`}
                        disabled={busyKey !== null}
                        onClick={() =>
                          void runModAction(
                            `ub:${req.id}`,
                            () => decideUnbanRequest(req.id, "denied"),
                            t("moderation.live.actionDone"),
                          )
                        }
                      >
                        <X aria-hidden="true" className="size-3" />
                        {t("moderation.live.reject")}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </TabsContent>

          <TabsContent value="tts" className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-border bg-secondary/25 px-2.5 py-1.5 text-meta">
              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                <Volume2 aria-hidden="true" className="size-3.5" />
                {t("dashboard.liveQueues.audioRoute")}
              </span>
              <div className="flex items-center gap-1.5">
                <Badge variant="outline">{routeLabel}</Badge>
                <AppLink
                  to="/settings/tts"
                  aria-label={t("settings.tts.title")}
                  title={t("settings.tts.title")}
                  className={cn(buttonVariants("ghost", "icon"), "size-6")}
                >
                  <Settings aria-hidden="true" className="size-3.5" />
                </AppLink>
              </div>
            </div>

            {visibleTtsJobs.length === 0 ? (
              <EmptyState
                icon={Volume2}
                title={t("dashboard.liveQueues.ttsEmpty")}
                compact
              />
            ) : (
              <ul
                className={cn(
                  "space-y-1.5 overflow-y-auto pr-1",
                  listHeightClass,
                )}
                aria-label={t("dashboard.liveQueues.tabTts")}
              >
                {visibleTtsJobs.map((job) => {
                  const cancellable =
                    job.state === "queued" || job.state === "speaking";
                  return (
                    <li
                      key={job.jobId}
                      className="flex items-start justify-between gap-2 rounded-2xl border border-border px-2.5 py-2"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5 text-meta">
                          <Badge
                            variant={
                              job.state === "speaking"
                                ? "info"
                                : job.state === "failed"
                                  ? "danger"
                                  : "outline"
                            }
                          >
                            {t(`dashboard.liveQueues.ttsState.${job.state}`)}
                          </Badge>
                          <span className="text-muted-foreground">
                            {job.providerId}
                          </span>
                          {job.requestedBy?.displayName ? (
                            <span className="font-medium text-foreground">
                              {job.requestedBy.displayName}
                            </span>
                          ) : null}
                        </div>
                        <p className="truncate text-caption" title={job.text}>
                          {job.text}
                        </p>
                        {job.state === "failed" && job.error ? (
                          <p className="text-meta text-destructive-text">
                            {job.error}
                          </p>
                        ) : null}
                      </div>
                      {cancellable ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7 shrink-0"
                          aria-label={t("dashboard.liveQueues.cancelTts")}
                          title={t("dashboard.liveQueues.cancelTts")}
                          onClick={() => void cancelTts(job.jobId)}
                        >
                          <X aria-hidden="true" className="size-3.5" />
                        </Button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
