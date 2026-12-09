/**
 * QuickActionsWidget (§16): 1-Klick-Steuerung für Live-Stream & OBS.
 *
 * Bündelt echte Live-Aktionen (Twitch Clip, Stream-Marker, Shield-Mode,
 * Shoutout/Raid mit Sicherheitsabfrage für Raid, OBS Szenenwechsel &
 * Replay-Buffer sowie optionale konfigurierte Hardware Key Light / Ulanzi).
 * Keine erfundenen Zustände (§06): fehlende Verbindungen sperren die Aktionen
 * mit Link zur Einrichtung; Fehler bleiben sichtbar.
 */

import * as React from "react";
import { Link } from "react-router";
import {
  Bookmark,
  Clapperboard,
  Copy,
  ExternalLink,
  Film,
  Megaphone,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Swords,
} from "lucide-react";
import type { UlanziSettings } from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { appService } from "@/services/app";
import { devicesService } from "@/services/devices";
import { obsClient } from "@/services/obs/client";
import { saveReplayGuarded } from "@/services/obs/replay-buffer";
import { triggerShoutoutOverlay } from "@/services/overlays/pub/chat";
import { triggerClipReplayOverlay } from "@/services/overlays/pub/stream";
import { twitchApi } from "@/services/twitch/api";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useTwitchModerationStore } from "@/stores/useTwitchModerationStore";
import type { DashboardWidgetComponentProps } from "./widget-height";

type TargetActionMode = "shoutout" | "raid";

export function QuickActionsWidget(
  _props: DashboardWidgetComponentProps = {},
): React.JSX.Element {
  const { t } = useI18n();
  const twitchApiConnected = useConnectionStore(
    (s) => s.twitch.api.state === "connected",
  );
  const obsConnected = useConnectionStore((s) => s.obs.state === "connected");

  const shieldActive = useTwitchModerationStore((s) => s.shieldActive);
  const toggleShieldMode = useTwitchModerationStore((s) => s.toggleShieldMode);
  const refreshModeration = useTwitchModerationStore((s) => s.refreshLiveState);

  const [busyKey, setBusyKey] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const [lastClipUrl, setLastClipUrl] = React.useState<string | null>(null);
  const [markerDesc, setMarkerDesc] = React.useState("");
  const [targetChannel, setTargetChannel] = React.useState("");
  const [targetMode, setTargetMode] =
    React.useState<TargetActionMode>("shoutout");
  const [confirmRaidTarget, setConfirmRaidTarget] = React.useState<
    string | null
  >(null);

  const [scenes, setScenes] = React.useState<string[]>([]);
  const [currentScene, setCurrentScene] = React.useState<string>("");
  const [scenesLoading, setScenesLoading] = React.useState(false);

  const [ulanziConfig, setUlanziConfig] = React.useState<UlanziSettings | null>(
    null,
  );
  const [ulanziText, setUlanziText] = React.useState("");

  const loadScenes = React.useCallback(async () => {
    if (!obsConnected) {
      setScenes([]);
      setCurrentScene("");
      return;
    }
    setScenesLoading(true);
    try {
      const res = await obsClient.listScenes();
      setScenes(res.scenes);
      setCurrentScene(res.currentProgramSceneName);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScenesLoading(false);
    }
  }, [obsConnected]);

  React.useEffect(() => {
    void loadScenes();
  }, [loadScenes]);

  React.useEffect(() => {
    if (twitchApiConnected && shieldActive === null) {
      void refreshModeration();
    }
  }, [twitchApiConnected, shieldActive, refreshModeration]);

  React.useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const ulanzi = await devicesService.getUlanzi().catch(() => null);
        if (!active) return;
        setUlanziConfig(
          ulanzi && ulanzi.host.trim() !== "" && ulanzi.enabled ? ulanzi : null,
        );
      } catch {
        // Optional-Hardware bleibt ehrlich still, falls nicht konfiguriert
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  async function runAction(
    key: string,
    fn: () => Promise<void>,
  ): Promise<void> {
    if (busyKey !== null) return;
    setBusyKey(key);
    setError(null);
    try {
      await fn();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleClip(): Promise<void> {
    await runAction("clip", async () => {
      const clip = await twitchApi.createClip();
      triggerClipReplayOverlay(clip.url);
      setLastClipUrl(clip.editUrl);
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard
          .writeText(clip.editUrl)
          .catch(() => undefined);
      }
      toast.success(t("dashboard.quickActions.clipCreated"));
    });
  }

  async function handleMarker(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    await runAction("marker", async () => {
      const marker = await twitchApi.createStreamMarker(
        markerDesc.trim() || undefined,
      );
      setMarkerDesc("");
      toast.success(
        t("dashboard.quickActions.markerSaved", {
          seconds: marker.positionSeconds,
        }),
      );
    });
  }

  async function handleToggleShield(): Promise<void> {
    const next = shieldActive !== true;
    await runAction("shield", async () => {
      await toggleShieldMode(next);
      toast.success(
        t(
          next
            ? "moderation.live.shieldEnabledToast"
            : "moderation.live.shieldDisabledToast",
        ),
      );
    });
  }

  async function handleReplayBuffer(): Promise<void> {
    await runAction("replay", async () => {
      await saveReplayGuarded("operator");
      toast.success(t("dashboard.quickActions.replaySaved"));
    });
  }

  async function handleSelectScene(sceneName: string): Promise<void> {
    await runAction(`scene:${sceneName}`, async () => {
      await obsClient.setCurrentScene(sceneName);
      setCurrentScene(sceneName);
    });
  }

  function normalizedTarget(): string {
    return targetChannel.trim().replace(/^@+/, "");
  }

  async function handleTargetSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const target = normalizedTarget();
    if (!target) return;
    if (targetMode === "raid") {
      setConfirmRaidTarget(target);
      return;
    }
    await runAction("shoutout", async () => {
      triggerShoutoutOverlay(target);
      await twitchApi.sendShoutout(target);
      setTargetChannel("");
      toast.success(
        t("dashboard.quickActions.shoutoutSent", { channel: target }),
      );
    });
  }

  async function handleConfirmRaid(): Promise<void> {
    const target = confirmRaidTarget;
    if (!target) return;
    await runAction("raid", async () => {
      await twitchApi.startRaid(target);
      setConfirmRaidTarget(null);
      setTargetChannel("");
      toast.success(
        t("dashboard.quickActions.raidStarted", { channel: target }),
      );
    });
  }

  async function handleCancelRaid(): Promise<void> {
    await runAction("unraid", async () => {
      await twitchApi.cancelRaid();
      setConfirmRaidTarget(null);
      toast.success(t("dashboard.quickActions.raidCancelled"));
    });
  }

  async function handleUlanziSend(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const text = ulanziText.trim();
    if (!text) return;
    await runAction("ulanzi", async () => {
      await devicesService.ulanziSendNotify({ text, duration: 5 });
      setUlanziText("");
      toast.success(t("dashboard.quickActions.ulanziSent"));
    });
  }

  const busy = busyKey !== null;

  return (
    <Card className="dashboard-widget-card h-full">
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle>
          {t("dashboard.widgets.quick-actions")}
        </CardTitle>
        {obsConnected ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={() => void loadScenes()}
            disabled={scenesLoading}
            aria-label={t("dashboard.quickActions.refreshObs")}
            title={t("dashboard.quickActions.refreshObs")}
          >
            <RefreshCw
              aria-hidden="true"
              className={`size-3.5 ${scenesLoading ? "animate-spin" : ""}`}
            />
          </Button>
        ) : null}
      </CardHeader>

      <CardContent className="space-y-3">
        {error ? <Alert variant="destructive">{error}</Alert> : null}

        {!twitchApiConnected && !obsConnected ? (
          <div className="space-y-2 rounded-2xl border border-border bg-secondary/25 p-3">
            <p className="text-caption text-muted-foreground">
              {t("dashboard.quickActions.noConnections")}
            </p>
            <div className="flex flex-wrap gap-2">
              <Link
                to="/settings/accounts"
                className={buttonVariants("outline", "sm")}
              >
                {t("dashboard.chat.openAccounts")}
              </Link>
              <Link
                to="/settings/obs"
                className={buttonVariants("outline", "sm")}
              >
                {t("dashboard.connections.openObs")}
              </Link>
            </div>
          </div>
        ) : null}

        {/* Primäre 1-Klick-Knöpfe (Container-fähig, ohne Horizontal-Überlauf bei 1100px) */}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            busy={busyKey === "clip"}
            disabled={!twitchApiConnected || busy}
            onClick={() => void handleClip()}
            className="min-w-0 justify-start"
          >
            <Clapperboard aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="truncate">{t("dashboard.quickActions.clip")}</span>
          </Button>

          <Button
            type="button"
            variant={shieldActive === true ? "destructive" : "outline"}
            size="sm"
            busy={busyKey === "shield"}
            disabled={!twitchApiConnected || busy}
            onClick={() => void handleToggleShield()}
            className="min-w-0 justify-start"
          >
            {shieldActive === true ? (
              <ShieldAlert aria-hidden="true" className="size-3.5 shrink-0" />
            ) : (
              <ShieldCheck aria-hidden="true" className="size-3.5 shrink-0" />
            )}
            <span className="truncate">
              {shieldActive === true
                ? t("dashboard.quickActions.shieldOff")
                : t("dashboard.quickActions.shieldOn")}
            </span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            busy={busyKey === "replay"}
            disabled={!obsConnected || busy}
            onClick={() => void handleReplayBuffer()}
            className="min-w-0 justify-start"
          >
            <Film aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="truncate">
              {t("dashboard.quickActions.replay")}
            </span>
          </Button>
        </div>

        {/* Zuletzt erzeugter Clip (mit Kopieren & Extern öffnen) */}
        {lastClipUrl ? (
          <div className="flex items-center gap-2 rounded-2xl border border-border bg-secondary/30 px-2.5 py-1.5 text-meta">
            <span className="min-w-0 flex-1 truncate font-mono">
              {lastClipUrl}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-6 shrink-0"
              aria-label={t("dashboard.quickActions.copyClip")}
              title={t("dashboard.quickActions.copyClip")}
              onClick={() => {
                void navigator.clipboard?.writeText(lastClipUrl);
                toast.success(t("dashboard.quickActions.clipCopied"));
              }}
            >
              <Copy aria-hidden="true" className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-6 shrink-0"
              aria-label={t("dashboard.quickActions.openClip")}
              title={t("dashboard.quickActions.openClip")}
              onClick={() =>
                void appService
                  .openExternalUrl(lastClipUrl)
                  .catch((e: unknown) => setError(String(e)))
              }
            >
              <ExternalLink aria-hidden="true" className="size-3.5" />
            </Button>
          </div>
        ) : null}

        {/* Stream-Marker */}
        <form
          onSubmit={(e) => void handleMarker(e)}
          className="flex items-center gap-1.5"
        >
          <Input
            value={markerDesc}
            onChange={(e) => setMarkerDesc(e.target.value)}
            maxLength={140}
            placeholder={t("dashboard.quickActions.markerPlaceholder")}
            aria-label={t("dashboard.quickActions.markerPlaceholder")}
            disabled={!twitchApiConnected || busy}
            className="h-8 text-caption"
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            busy={busyKey === "marker"}
            disabled={!twitchApiConnected || busy}
          >
            <Bookmark aria-hidden="true" className="size-3.5" />
            {t("dashboard.quickActions.marker")}
          </Button>
        </form>

        {/* Shoutout & Raid */}
        <div className="space-y-1.5">
          <form
            onSubmit={(e) => void handleTargetSubmit(e)}
            className="flex flex-wrap items-center gap-1.5"
          >
            <div
              className="inline-flex rounded-xl border border-border bg-muted/60 p-0.5"
              role="group"
              aria-label={t("dashboard.quickActions.targetMode")}
            >
              <button
                type="button"
                aria-pressed={targetMode === "shoutout"}
                onClick={() => {
                  setTargetMode("shoutout");
                  setConfirmRaidTarget(null);
                }}
                className={`rounded px-2 py-0.5 text-meta transition-colors ${
                  targetMode === "shoutout"
                    ? "bg-card font-medium text-foreground shadow-xs"
                    : "text-muted-foreground"
                }`}
              >
                {t("dashboard.quickActions.shoutout")}
              </button>
              <button
                type="button"
                aria-pressed={targetMode === "raid"}
                onClick={() => setTargetMode("raid")}
                className={`rounded px-2 py-0.5 text-meta transition-colors ${
                  targetMode === "raid"
                    ? "bg-card font-medium text-foreground shadow-xs"
                    : "text-muted-foreground"
                }`}
              >
                {t("dashboard.quickActions.raid")}
              </button>
            </div>
            <Input
              value={targetChannel}
              onChange={(e) => {
                setTargetChannel(e.target.value);
                setConfirmRaidTarget(null);
              }}
              placeholder={t("dashboard.quickActions.channelPlaceholder")}
              aria-label={t("dashboard.quickActions.channelPlaceholder")}
              disabled={!twitchApiConnected || busy}
              className="h-8 min-w-28 flex-1 text-caption"
            />
            <Button
              type="submit"
              size="sm"
              variant={targetMode === "raid" ? "secondary" : "outline"}
              busy={busyKey === "shoutout"}
              disabled={
                !twitchApiConnected || busy || normalizedTarget() === ""
              }
            >
              {targetMode === "shoutout" ? (
                <>
                  <Megaphone aria-hidden="true" className="size-3.5" />
                  {t("dashboard.quickActions.sendShoutout")}
                </>
              ) : (
                <>
                  <Swords aria-hidden="true" className="size-3.5" />
                  {t("dashboard.quickActions.raid")}
                </>
              )}
            </Button>
          </form>

          {confirmRaidTarget ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-warning/40 bg-warning/10 px-2.5 py-1.5">
              <span className="text-caption font-medium text-warning-text">
                {t("dashboard.quickActions.confirmRaid", {
                  channel: confirmRaidTarget,
                })}
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  busy={busyKey === "raid"}
                  disabled={busy}
                  onClick={() => void handleConfirmRaid()}
                >
                  {t("dashboard.quickActions.raidStart")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setConfirmRaidTarget(null)}
                >
                  {t("common.cancel")}
                </Button>
              </div>
            </div>
          ) : null}

          {twitchApiConnected ? (
            <div className="flex justify-end">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-meta text-muted-foreground"
                busy={busyKey === "unraid"}
                disabled={busy}
                onClick={() => void handleCancelRaid()}
              >
                {t("dashboard.quickActions.raidCancel")}
              </Button>
            </div>
          ) : null}
        </div>

        {/* OBS-Szenenwechsel */}
        {obsConnected ? (
          <div className="space-y-1.5 border-t border-border/70 pt-2">
            <div className="flex items-center justify-between">
              <span className="text-meta font-semibold uppercase tracking-wide text-muted-foreground">
                {t("dashboard.quickActions.obsScenes")}
              </span>
              {currentScene ? (
                <Badge variant="info">{currentScene}</Badge>
              ) : null}
            </div>
            {scenes.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {scenes.map((scene) => {
                  const active = scene === currentScene;
                  return (
                    <Button
                      key={scene}
                      type="button"
                      size="sm"
                      variant={active ? "default" : "outline"}
                      aria-pressed={active}
                      busy={busyKey === `scene:${scene}`}
                      disabled={busy}
                      onClick={() => void handleSelectScene(scene)}
                      className="h-7 px-2.5 text-meta"
                    >
                      {scene}
                    </Button>
                  );
                })}
              </div>
            ) : (
              <p className="text-meta text-muted-foreground">
                {t("dashboard.quickActions.noScenes")}
              </p>
            )}
          </div>
        ) : null}

        {/* Optionale Hardware (nur sichtbar wenn konfiguriert) */}
        {ulanziConfig ? (
          <div className="space-y-2 border-t border-border/70 pt-2">
            {ulanziConfig ? (
              <form
                onSubmit={(e) => void handleUlanziSend(e)}
                className="flex items-center gap-1.5"
              >
                <Input
                  value={ulanziText}
                  onChange={(e) => setUlanziText(e.target.value)}
                  maxLength={80}
                  placeholder={t("dashboard.quickActions.ulanziPlaceholder")}
                  aria-label={t("dashboard.quickActions.ulanziPlaceholder")}
                  disabled={busy}
                  className="h-7 text-caption"
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-meta"
                  busy={busyKey === "ulanzi"}
                  disabled={busy || ulanziText.trim() === ""}
                >
                  <Send aria-hidden="true" className="size-3" />
                  {t("dashboard.quickActions.ulanziSend")}
                </Button>
              </form>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
