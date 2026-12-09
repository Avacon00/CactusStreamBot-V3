/**
 * Live-Ansicht für Twitch-Moderation (Shield Mode, AutoMod-Hold-Queue, Unban-Anfragen).
 * Empfängt Live-Events über useTwitchModerationStore und führt Aktionen über Helix aus.
 */

import * as React from "react";
import { Check, ExternalLink, RefreshCw, ShieldAlert, ShieldCheck, ShieldOff, UserCheck, X } from "lucide-react";
import { formatDateTime } from "@cactus/core";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { automodReasonLabel } from "@/lib/automod-label";
import { twitchErrorText } from "@/services/twitch/error-text";
import { AppLink } from "@/components/ui/app-link";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { appService } from "@/services/app";
import { useUiStore } from "@/stores/useUiStore";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useTwitchModerationStore } from "@/stores/useTwitchModerationStore";

export function TwitchLivePanel({ view = "all" }: { view?: "all" | "queues" | "unbans" }): React.JSX.Element {
  const { t, lang } = useI18n();
  const apiConnected = useConnectionStore((s) => s.twitch.api.state === "connected");

  const streamerMode = useUiStore((s) => s.streamerMode);
  const unbanStatus = useTwitchModerationStore((s) => s.unbanStatus);
  const unbanError = useTwitchModerationStore((s) => s.unbanError);

  const automodQueue = useTwitchModerationStore((s) => s.automodQueue);
  const unbanRequests = useTwitchModerationStore((s) => s.unbanRequests);
  const shieldActive = useTwitchModerationStore((s) => s.shieldActive);
  const shieldModerator = useTwitchModerationStore((s) => s.shieldModerator);
  const loading = useTwitchModerationStore((s) => s.loading);
  const storeError = useTwitchModerationStore((s) => s.error);
  const refreshLiveState = useTwitchModerationStore((s) => s.refreshLiveState);
  const decideAutoMod = useTwitchModerationStore((s) => s.decideAutoMod);
  const decideUnbanRequest = useTwitchModerationStore((s) => s.decideUnbanRequest);
  const toggleShieldMode = useTwitchModerationStore((s) => s.toggleShieldMode);

  const [actionError, setActionError] = React.useState<string | null>(null);
  const [busyKey, setBusyKey] = React.useState<string | null>(null);
  const [unbanNotes, setUnbanNotes] = React.useState<Record<string, string>>({});

  const visibleError = actionError ?? (view === "unbans" ? unbanError : storeError ?? (view === "all" ? unbanError : null));
  const refresh = () => {
    setActionError(null);
    void refreshLiveState();
  };
  const errorNotice = visibleError ? (
    <Alert variant="destructive" onRetry={apiConnected ? refresh : undefined}>
      {streamerMode ? t("moderation.live.actionError") : visibleError}
    </Alert>
  ) : null;

  const handleToggleShield = async (): Promise<void> => {
    const next = shieldActive !== true;
    setBusyKey("shield");
    setActionError(null);
    try {
      await toggleShieldMode(next);
      toast.success(t(next ? "moderation.live.shieldEnabledToast" : "moderation.live.shieldDisabledToast"));
    } catch (err) {
      setActionError(twitchErrorText(err, t));
    } finally {
      setBusyKey(null);
    }
  };

  const handleAutoMod = async (messageId: string, action: "ALLOW" | "DENY"): Promise<void> => {
    setBusyKey(`automod:${messageId}`);
    setActionError(null);
    try {
      await decideAutoMod(messageId, action);
      toast.success(t("moderation.live.actionDone"));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleUnban = async (requestId: string, status: "approved" | "denied"): Promise<void> => {
    setBusyKey(`unban:${requestId}`);
    setActionError(null);
    try {
      await decideUnbanRequest(requestId, status, unbanNotes[requestId]);
      toast.success(t("moderation.live.actionDone"));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-4">
      {view !== "unbans" ? <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!apiConnected ? (
          <Alert variant="warning" className="flex-1">
            {t("moderation.live.disconnected")}{" "}
            <AppLink to="/settings/accounts" className="font-medium text-foreground underline underline-offset-2 hover:text-primary">
              {t("settings.sections.accounts")}
            </AppLink>
          </Alert>
        ) : (
          <span className="text-caption text-muted-foreground">{t("moderation.live.automodHint")}</span>
        )}
        <Button
          variant="outline"
          size="sm"
          busy={loading}
          disabled={!apiConnected}
          onClick={refresh}
        >
          <RefreshCw aria-hidden="true" className="size-3.5" />
          {t("moderation.live.refresh")}
        </Button>
      </div>

      {errorNotice}

      {/* Shield Mode */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <div className="flex items-center gap-2">
            {shieldActive === true ? (
              <ShieldAlert aria-hidden="true" className="size-4 text-destructive-text" />
            ) : (
              <ShieldCheck aria-hidden="true" className="size-4 text-success-text" />
            )}
            <CardTitle>{t("moderation.live.shieldTitle")}</CardTitle>
            <Badge
              variant={shieldActive === true ? "danger" : shieldActive === false ? "success" : "outline"}
            >
              {shieldActive === true
                ? t("moderation.live.shieldActive")
                : shieldActive === false
                  ? t("moderation.live.shieldInactive")
                  : t("moderation.live.shieldUnknown")}
            </Badge>
          </div>
          <Button
            variant={shieldActive === true ? "outline" : "destructive"}
            size="sm"
            busy={busyKey === "shield"}
            disabled={!apiConnected || busyKey !== null}
            onClick={() => void handleToggleShield()}
          >
            {shieldActive === true ? (
              <>
                <ShieldOff aria-hidden="true" className="size-3.5" />
                {t("moderation.live.shieldDisable")}
              </>
            ) : (
              <>
                <ShieldAlert aria-hidden="true" className="size-3.5" />
                {t("moderation.live.shieldEnable")}
              </>
            )}
          </Button>
        </CardHeader>
        {shieldModerator ? (
          <CardContent className="pt-0 text-caption text-muted-foreground">
            {t("moderation.live.shieldBy", { name: shieldModerator })}
          </CardContent>
        ) : null}
      </Card>

      {/* AutoMod Queue */}
      <Card>
        <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
          <CardTitle>{t("moderation.live.automodTitle")}</CardTitle>
          <Badge variant="outline">{automodQueue.length}</Badge>
        </CardHeader>
        <CardContent>
          {automodQueue.length === 0 ? (
            <EmptyState
              icon={ShieldCheck}
              title={t("moderation.live.automodEmpty")}
              description={t("moderation.live.automodHint")}
            />
          ) : (
            <ul className="space-y-2">
              {automodQueue.map((item) => (
                <li
                  key={item.messageId}
                  className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border p-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-caption">
                      <span className="font-medium">{item.userName || item.userId}</span>
                      {item.reason ? <Badge variant="warning">{automodReasonLabel(t, item.reason, item.level)}</Badge> : null}
                      <Badge variant="outline">{t(`moderation.live.automodStatus.${item.status}`)}</Badge>
                      <span className="text-tech text-muted-foreground">{formatDateTime(item.atMs, lang)}</span>
                    </div>
                    <p className="text-body break-words">{item.text}</p>
                  </div>
                  {item.status === "held" ? (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        variant="outline"
                        size="sm"
                        busy={busyKey === `automod:${item.messageId}`}
                        disabled={!apiConnected || busyKey !== null}
                        onClick={() => void handleAutoMod(item.messageId, "ALLOW")}
                      >
                        <Check aria-hidden="true" className="size-3.5" />
                        {t("moderation.live.allow")}
                      </Button>
                      <Button
                        variant="destructive"
                        size="sm"
                        busy={busyKey === `automod:${item.messageId}`}
                        disabled={!apiConnected || busyKey !== null}
                        onClick={() => void handleAutoMod(item.messageId, "DENY")}
                      >
                        <X aria-hidden="true" className="size-3.5" />
                        {t("moderation.live.deny")}
                      </Button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      </> : null}

      {view !== "queues" ? (
        <CollapsibleSection id="mod-unban" tint="blau" title={t("moderation.live.unbanTitle")}
          subtitle={t("moderation.live.unbanSubtitle")}>
          {view === "unbans" ? errorNotice : null}
          {!apiConnected ? (
            <Alert variant="info">{t("moderation.live.unbanOffline")}</Alert>
          ) : loading && unbanRequests.length === 0 ? (
            <p role="status" className="text-caption text-muted-foreground">{t("common.loading")}</p>
          ) : unbanRequests.length === 0 ? (
            unbanStatus === "available" ? (
              <EmptyState icon={UserCheck} title={t("moderation.live.unbanDone")}
                description={t("moderation.live.unbanEmpty")} />
            ) : null
          ) : (
            <ul className="space-y-3">
              {unbanRequests.map((req) => (
                <li key={req.id} className="space-y-2 rounded-lg border border-border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-caption">
                      <span className="font-medium">{req.userName || req.userId}</span>
                      <Badge variant="outline">{["pending", "approved", "denied", "acknowledged", "canceled"].includes(req.status) ? t(`moderation.live.unbanStatus.${req.status}`) : req.status}</Badge>
                    </div>
                    <span className="text-tech text-muted-foreground">{formatDateTime(req.createdAtMs, lang)}</span>
                  </div>
                  <p className="text-body break-words">{req.text}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      className="min-w-48 flex-1"
                      maxLength={500}
                      value={unbanNotes[req.id] ?? ""}
                      onChange={(e) =>
                        setUnbanNotes((prev) => ({ ...prev, [req.id]: e.target.value }))
                      }
                      placeholder={t("moderation.live.unbanNotePlaceholder")}
                      disabled={!apiConnected || busyKey !== null}
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      busy={busyKey === `unban:${req.id}`}
                      disabled={!apiConnected || busyKey !== null}
                      onClick={() => void handleUnban(req.id, "approved")}
                    >
                      <Check aria-hidden="true" className="size-3.5" />
                      {t("moderation.live.approve")}
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      busy={busyKey === `unban:${req.id}`}
                      disabled={!apiConnected || busyKey !== null}
                      onClick={() => void handleUnban(req.id, "denied")}
                    >
                      <X aria-hidden="true" className="size-3.5" />
                      {t("moderation.live.reject")}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {view === "unbans" ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" busy={loading} disabled={!apiConnected} onClick={refresh}>
                <RefreshCw aria-hidden="true" className="size-4" />
                {t("moderation.live.refresh")}
              </Button>
              <Button variant="outline" size="sm" onClick={() => void appService.openExternalUrl("https://www.twitch.tv/moderator")
                .catch(() => toast.error(t("moderation.live.openFailed")))}>
                <ExternalLink aria-hidden="true" className="size-4" />
                {t("moderation.live.openTwitch")}
              </Button>
            </div>
          ) : null}
        </CollapsibleSection>
      ) : null}
    </div>
  );
}
