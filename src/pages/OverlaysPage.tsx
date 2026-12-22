/**
 * OverlaysPage (§15): lokaler Gateway, Overlay-Routen, Pairing-URLs für OBS.
 * - Tatsächlicher Port wird angezeigt (nie Konstante annehmen).
 * - Pairing-URLs enthalten Tokens → Streamer-Modus maskiert sie.
 * - Nach App-Neustart können Tokens ungültig sein: sichtbarer Hinweis + „Neu
 *   koppeln" statt falscher Erfolgsversprechen (§15).
 * - „Entpaaren" entwertet den Token SERVERSEITIG (`gateway_unpair`, §05/3) und
 *   entfernt den Local-Eintrag erst nach der Bestätigung; ein Fehler bleibt
 *   sichtbar und wiederholbar (§06/§08).
 * - OBS-Audioquelle „Cactus" ist eine klar begrenzte Aktion ohne Szenen-Neben-
 *   effekten (§14).
 */

import * as React from "react";
import { useSearchParams } from "react-router";
import {
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Link2,
  Link2Off,
  MonitorPlay,
  MonitorUp,
  Play,
  Radio,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Square,
  CheckCircle2,
  AlertTriangle,
  Music4,
  Bell,
  Users,
  Gift,
  ClipboardList,
  Volume2,
  ArrowRight,
  Timer,
  TrainFront,
  Info,
  RotateCcw,
  Clock,
  Target,
  BarChart3,
  MessageCircle,
  AudioLines,
  Sparkles,
} from "lucide-react";
import {
  GATEWAY_PORT_RANGE_END,
  GATEWAY_PORT_RANGE_START,
  OVERLAY_ACCENTS,
  OVERLAY_ROUTE_PARAMS,
  OVERLAY_ROUTES,
  REMOTE_ROUTE,
  validateOverlayParams,
  type GatewayInfo,
  type OverlayAccentPreset,
  type OverlayRoute,
} from "@cactus/contracts";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { PageHeader } from "@/components/layout/page-header";
import { AppLink } from "@/components/ui/app-link";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { useOverlayStore, type StoredPairing } from "@/stores/useOverlayStore";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useUiStore } from "@/stores/useUiStore";
import { appService } from "@/services/app";
import { obsAudioService } from "@/services/obs/audio-source";
import { obsOverlayService, type AmbiguousSourceError } from "@/services/obs/overlay-sources";
import type { UnconfirmedSourceError } from "@/services/obs/verify-source";
import {
  buildOverlayQuery,
  buildOverlayUrl,
  gatewayService,
  isStalePairing,
  readOverlayOptions,
  type OverlayUrlOptions,
} from "@/services/gateway";
import {
  triggerEmoteGigantifyOverlay,
  triggerShoutoutOverlay,
} from "@/services/overlays/pub/chat";
import {
  triggerClipReplayOverlay,
  triggerCommercialBreakOverlay,
} from "@/services/overlays/pub/stream";
import { cn, copyToClipboard } from "@/lib/utils";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { ThemeGallery } from "@/components/overlays/theme-gallery";
import { StreamRehearsal } from "@/components/overlays/stream-rehearsal";
import { OverlayPriorityRules } from "@/components/overlays/overlay-priority-rules";
import { ObsSourceStatus, useObsOverlayInventory } from "@/components/overlays/obs-source-status";
import { accentSupport, themeAccentHex } from "@/services/overlays/accent-support";
import { DESIGN_PREVIEW_ROUTES, DURATION_ROUTES } from "@/services/overlays/route-support";
import {
  OVERLAY_ROUTE_DIMENSIONS,
  overlayAspectRatio,
} from "@/services/overlays/dimensions";
import { sendTestAlert } from "@/hooks/use-overlays";
import { triggerHypeTrainOverlayTest } from "@/services/overlays/pub/hype-train";
import { hasOverlayTest, restoresRealState, sendOverlayTest } from "@/services/overlays/test-send";

type Translate = ReturnType<typeof useI18n>["t"];

/**
 * Eine aufgefrischte Quelle, die in der Programmszene nicht vorkommt (zum Beispiel, weil sie in einer Bausteinszene liegt):
 * Hinweis mit Knopf. Erst der Klick fügt sie als Verweis in diese Szene ein; vorher bleibt OBS unberührt.
 */
function offerAddToScene(t: Translate, missing: ReadonlyArray<{ name: string; scene: string }>): void {
  for (const { name, scene } of missing) {
    toast.info(t("overlays.obs.notInScene", { name, scene }), {
      duration: 20_000,
      action: {
        label: t("overlays.obs.addToScene", { scene }),
        onClick: () => {
          void obsOverlayService.addToScene(name, scene).then(
            () => toast.success(t("overlays.obs.addedToScene", { name, scene })),
            (error: unknown) => toast.error(t("overlays.obs.setupFailed", { message: obsErrorText(t, error) })),
          );
        },
      },
    });
  }
}

/** Ursache eines gescheiterten OBS-Exports; bekannte Fälle kommen übersetzt. */
function obsErrorText(t: ReturnType<typeof useI18n>["t"], error: unknown): string {
  const { sources, preferred } = (error ?? {}) as Partial<AmbiguousSourceError>;
  if (sources && preferred) return t("overlays.obs.ambiguousSource", { names: sources, name: preferred });
  const { unconfirmed } = (error ?? {}) as Partial<UnconfirmedSourceError>;
  if (unconfirmed) return t("overlays.obs.unconfirmed", { name: unconfirmed });
  return error instanceof Error ? error.message : String(error);
}

const ACCENT_SWATCH_HEX: Record<OverlayAccentPreset, string> = {
  mint: "#2bb673",
  rosa: "#f472b6",
  blau: "#38bdf8",
  gelb: "#facc15",
  lila: "#a855f7",
};

const ROUTE_ICONS: Record<
  OverlayRoute,
  React.ComponentType<{ className?: string }>
> = {
  "song-queue": Music4,
  alerts: Bell,
  community: Users,
  "channel-points": Gift,
  "session-recap": ClipboardList,
  shoutout: Volume2,
  "raid-outgoing": ArrowRight,
  "commercial-break": Timer,
  "hype-train": TrainFront,
  "stream-info": Info,
  "clip-replay": RotateCcw,
  subathon: Clock,
  goals: Target,
  "poll-prediction": BarChart3,
  "fusion-chat": MessageCircle,
  audio: AudioLines,
  "audio-visualizer": AudioLines,
  "emote-gigantify": Sparkles,
  kofi: Gift,
  music: Music4,
};

export default function OverlaysPage(): React.JSX.Element {
  const { t } = useI18n();
  const gateway = useOverlayStore((state) => state.gateway);
  const loading = useOverlayStore((state) => state.loading);
  const error = useOverlayStore((state) => state.error);
  const refresh = useOverlayStore((state) => state.refresh);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <>
      <PageHeader
        title={t("overlays.title")}
        subtitle={t("overlays.subtitle")}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <span
              role="status"
              className={cn(
                "inline-flex items-center gap-2 rounded-full px-4 py-2.5 font-semibold",
                gateway?.running === true
                  ? "tint-mint bg-[var(--tint-f)] text-[var(--tint-i)]"
                  : "tint-gelb bg-[var(--tint-f)] text-[var(--tint-i)]",
              )}
            >
              {gateway?.running === true ? (
                <CheckCircle2 aria-hidden="true" className="size-5" />
              ) : (
                <AlertTriangle aria-hidden="true" className="size-5" />
              )}
              {gateway?.running === true
                ? t("overlays.gateway.statusRunning")
                : t("overlays.gateway.statusStopped")}
            </span>
            <Button
              variant="outline"
              onClick={() => void refresh()}
              busy={loading}
              aria-label={t("overlays.gateway.recheck")}
            >
              {t("overlays.gateway.recheck")}
            </Button>
          </div>
        }
      />

      {error ? (
        <Alert variant="destructive" className="mb-4">
          {t("errors.loadFailed")}: <span className="break-ids">{error}</span>
        </Alert>
      ) : null}

      <RoutesGrid running={gateway?.running === true} />
      <StreamRehearsal available={gateway?.running === true} />
      <OverlayPriorityRules />

      <CollapsibleSection
        id="ov-more"
        tint="grau"
        title={t("overlays.moreTitle")}
        subtitle={t("overlays.moreSubtitle")}
      >
        <Alert variant="info">
          {t("overlays.routes.tokenNote")} {t("overlays.routes.restartNote")}
        </Alert>
        <GatewayCard />
        <ObsSourceCard />

        <Card className="mt-4">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <SlidersHorizontal aria-hidden="true" className="size-4" />
              {t("overlays.remote.title")}
            </CardTitle>
            <CardDescription>{t("overlays.remote.body")}</CardDescription>
          </CardHeader>
          <CardContent>
            <RemotePairingRow running={gateway?.running === true} />
          </CardContent>
        </Card>

        <p className="mt-4 text-meta text-muted-foreground">
          {t("overlays.gateway.portRangeHint", {
            from: GATEWAY_PORT_RANGE_START,
            to: GATEWAY_PORT_RANGE_END,
          })}
        </p>
      </CollapsibleSection>
    </>
  );
}

/* ── Gateway-Status ─────────────────────────────────────────────────── */

function GatewayCard(): React.JSX.Element {
  const { t } = useI18n();
  const gateway = useOverlayStore((state) => state.gateway);
  const start = useOverlayStore((state) => state.start);
  const stop = useOverlayStore((state) => state.stop);
  const [busy, setBusy] = React.useState(false);

  const act = async (fn: typeof start): Promise<void> => {
    setBusy(true);
    const ok = await fn();
    setBusy(false);
    if (!ok)
      toast.error(useOverlayStore.getState().saveError ?? t("errors.generic"));
  };

  const gatewayUrl = gateway?.baseUrl;

  const copyGatewayUrl = async (url: string): Promise<void> => {
    const ok = await copyToClipboard(url);
    toast[ok ? "success" : "error"](
      ok ? t("common.copied") : t("common.copyFailed"),
    );
  };

  const running = gateway?.running === true;

  return (
    <Card
      className={cn(
        "mb-4 overflow-hidden",
        running ? "tint-mint" : "tint-gelb",
      )}
      data-testid="gateway-bar"
      data-state={running ? "running" : "stopped"}
    >
      <CardHeader className="gateway-bar-head">
        <CardTitle className="flex items-center gap-2 font-display">
          <span
            aria-hidden="true"
            className={cn(
              "size-2.5 shrink-0 rounded-full",
              running ? "bg-[var(--tint-p)]" : "bg-[var(--tint-p)] opacity-60",
            )}
          />
          <Radio aria-hidden="true" className="size-4" />
          {t("overlays.gateway.title")}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-3 pt-4">
        <Badge variant={running ? "neutral" : "outline"}>
          {gateway?.running
            ? t("overlays.gateway.running", { port: gateway.port ?? "?" })
            : t("overlays.gateway.notRunning")}
        </Badge>
        {!running ? (
          <span className="text-caption text-muted-foreground">
            {t("overlays.gateway.stoppedHint")}
          </span>
        ) : null}
        {gatewayUrl ? (
          <code
            onClick={() => void copyGatewayUrl(gatewayUrl)}
            title={t("overlays.routes.copyUrl")}
            className="cursor-pointer select-all rounded bg-muted px-2 py-1 text-meta text-tech break-ids hover:bg-secondary"
          >
            {gatewayUrl}
          </code>
        ) : null}
        <div className="ml-auto flex gap-2">
          {gateway?.running ? (
            <Button
              variant="outline"
              size="sm"
              busy={busy}
              onClick={() => void act(stop)}
            >
              <Square aria-hidden="true" className="size-4" />
              {t("overlays.gateway.stop")}
            </Button>
          ) : (
            <Button size="sm" busy={busy} onClick={() => void act(start)}>
              <Play aria-hidden="true" className="size-4" />
              {t("overlays.gateway.start")}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/* ── Routen-Raster ──────────────────────────────────────────────────── */

// The reference gives polls and predictions separate rows. Both use the same
// browser source here, so they share one row and one signed pairing.
const REFERENCE_SOURCE_TINTS: Partial<Record<OverlayRoute, string>> = {
  alerts: "rosa",
  "hype-train": "lila",
  shoutout: "lila",
  "raid-outgoing": "mint",
  "stream-info": "blau",
  goals: "gelb",
  subathon: "rosa",
  "poll-prediction": "lila",
  "fusion-chat": "blau",
  "session-recap": "gelb",
  "clip-replay": "rosa",
  "audio-visualizer": "lila",
  "song-queue": "rosa",
  community: "mint",
  "channel-points": "gelb",
  "commercial-break": "gelb",
  audio: "mint",
  "emote-gigantify": "lila",
  kofi: "rosa",
  music: "blau",
};

const SOURCE_ORDER = [
  ...(Object.keys(REFERENCE_SOURCE_TINTS) as OverlayRoute[]),
  ...OVERLAY_ROUTES.filter((route) => !Object.hasOwn(REFERENCE_SOURCE_TINTS, route)),
];

function sourceTint(route: OverlayRoute): string {
  return `tint-${REFERENCE_SOURCE_TINTS[route] ?? "grau"}`;
}

/** Verbindungsstatus der OBS-Musikquelle im Detailbereich (Poll alle 5 s). */
function MusicRouteStatus({
  paired,
  running,
}: {
  paired: boolean;
  running: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const [connected, setConnected] = React.useState<boolean | null>(null);

  React.useEffect(() => {
    if (!paired || !running) {
      setConnected(null);
      return;
    }
    let cancelled = false;
    const check = (): void => {
      void gatewayService
        .musicStatus()
        .then((status) => {
          if (!cancelled) setConnected(status.connected);
        })
        .catch(() => {
          if (!cancelled) setConnected(false);
        });
    };
    check();
    const timer = setInterval(check, 5_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [paired, running]);

  return (
    <div className="space-y-2 rounded-xl border border-border/60 bg-muted/30 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-label font-medium">
          {t("overlays.detail.musicTitle")}
        </p>
        {connected !== null ? (
          <Badge
            variant={connected ? "neutral" : "warning"}
            data-testid="music-source-status"
          >
            {t(
              connected
                ? "overlays.detail.musicConnected"
                : "overlays.detail.musicDisconnected",
            )}
          </Badge>
        ) : null}
      </div>
      <p className="text-caption text-muted-foreground">
        {t("overlays.detail.musicHint")}
      </p>
      <AppLink
        to="/settings/songRequests"
        className="text-caption font-medium text-foreground underline underline-offset-2 hover:text-primary"
      >
        {t("settings.sections.songRequests")}
      </AppLink>
    </div>
  );
}

/**
 * Test-Auslöser der gewählten Route im Detailbereich (vorher eigene Karte
 * „Overlay-Trigger" — dort musste man erst suchen, zu welcher Quelle ein
 * Auslöser gehört; 16.11.2026).
 */
function HypeTrainControls({ ready, sourceSound }: { ready: boolean; sourceSound: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const widgetSound = useUiStore((state) => state.hypeTrainWidgetSoundEnabled);
  const obsSound = useUiStore((state) => state.hypeTrainObsSoundEnabled);
  const setWidgetSound = useUiStore((state) => state.setHypeTrainWidgetSoundEnabled);
  const setObsSound = useUiStore((state) => state.setHypeTrainObsSoundEnabled);
  const [busy, setBusy] = React.useState(false);

  const test = async (): Promise<void> => {
    setBusy(true);
    try {
      const result = await triggerHypeTrainOverlayTest();
      if (result === "started") toast.success(t("overlays.hypeTrain.started"));
      else if (result === "live") toast.info(t("overlays.hypeTrain.live"));
      else if (result === "already-running") toast.info(t("overlays.hypeTrain.alreadyRunning"));
      else toast.error(t("overlays.hypeTrain.unavailable"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("errors.generic"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-3 rounded-2xl border border-border/60 bg-muted/30 p-3" aria-labelledby="hype-train-controls">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="hype-train-controls" className="text-label font-semibold">{t("overlays.hypeTrain.title")}</h3>
        <Button variant="outline" size="sm" busy={busy} disabled={!ready} onClick={() => void test()}>
          {t("overlays.hypeTrain.test")}
        </Button>
      </div>
      <p className="text-caption text-muted-foreground">{t("overlays.hypeTrain.hint")}</p>
      <div className="flex flex-wrap gap-x-6 gap-y-3">
        <label className="flex items-center gap-2 text-label">
          <Switch checked={widgetSound} onCheckedChange={setWidgetSound} />
          {t("overlays.hypeTrain.widgetSound")}
        </label>
        <label className="flex items-center gap-2 text-label">
          <Switch checked={obsSound ?? sourceSound} onCheckedChange={setObsSound} />
          {t("overlays.hypeTrain.obsSound")}
        </label>
      </div>
    </section>
  );
}

/** Overlays, bei denen man zusätzlich ein eigenes Ziel eintippen kann (echter Kanal, echter Clip, eigenes Emote). */
const MANUAL_TRIGGER_ROUTES: readonly OverlayRoute[] = ["shoutout", "commercial-break", "clip-replay", "emote-gigantify"];

function RouteTestControls({
  route,
  running,
}: {
  route: OverlayRoute;
  running: boolean;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const [value, setValue] = React.useState("");
  const [extra, setExtra] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [testBusy, setTestBusy] = React.useState(false);

  if (route !== "alerts" && !hasOverlayTest(route)) return null;
  const manual = MANUAL_TRIGGER_ROUTES.includes(route);

  /** Ein Klick: Beispieldaten an das Overlay in OBS. Zustands-Overlays zeigen danach wieder die echten Werte. */
  const sendTest = async (): Promise<void> => {
    setTestBusy(true);
    try {
      if (route === "alerts") {
        await sendTestAlert("follow", t("settings.alerts.kinds.follow"), t("settings.alerts.testMessage"));
        toast.success(t("overlays.triggers.sent"));
        return;
      }
      const result = await sendOverlayTest(route);
      if (result === "unpaired") toast.warning(t("overlays.triggers.testUnpaired"));
      else toast.success(t(result === "sent-restoring" ? "overlays.triggers.testSentRestoring" : "overlays.triggers.sent"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setTestBusy(false);
    }
  };

  /** Eigenes Ziel eintippen (nur Shoutout, Werbepause, Clip-Replay, Emote Gigantify). */
  const sendManual = async (): Promise<void> => {
    setBusy(true);
    try {
      switch (route) {
        case "shoutout":
          triggerShoutoutOverlay(value);
          break;
        case "commercial-break":
          triggerCommercialBreakOverlay(Number.parseInt(value, 10) || 90);
          break;
        case "clip-replay":
          triggerClipReplayOverlay(value);
          break;
        case "emote-gigantify":
          triggerEmoteGigantifyOverlay(value, extra);
          break;
        default:
          return;
      }
      toast.success(t("overlays.triggers.sent"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const needsValue = route === "shoutout" || route === "clip-replay";
  const label =
    route === "shoutout"
      ? t("overlays.triggers.shoutout")
      : route === "commercial-break"
        ? t("overlays.triggers.commercialBreak")
        : route === "clip-replay"
          ? t("overlays.triggers.clipReplay")
          : route === "emote-gigantify"
            ? t("overlays.triggers.emoteGigantify")
            : "";

  return (
    <div
      className="basis-full space-y-2 rounded-2xl border border-border/60 bg-muted/30 p-3"
      data-testid="route-test-controls"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-label font-medium">{t("overlays.detail.testTitle")}</p>
        <Button variant="outline" size="sm" busy={testBusy} disabled={!running} onClick={() => void sendTest()}>
          {t("overlays.detail.testAlert")}
        </Button>
      </div>
      {route === "alerts" ? null : (
        <p className="text-caption text-muted-foreground">
          {t(restoresRealState(route) ? "overlays.triggers.testHintRestoring" : "overlays.triggers.testHint")}
        </p>
      )}
      {manual ? (
        <div className="flex flex-wrap items-end gap-2">
          <Field className="min-w-40 flex-1">
            <FieldLabel htmlFor={`route-test-${route}`}>{label}</FieldLabel>
            <Input
              id={`route-test-${route}`}
              type={route === "commercial-break" ? "number" : "text"}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={
                route === "shoutout"
                  ? "StreamerName"
                  : route === "commercial-break"
                    ? "90"
                    : route === "clip-replay"
                      ? "https://clips.twitch.tv/..."
                      : "https://static-cdn.jtvnw.net/..."
              }
            />
          </Field>
          {route === "emote-gigantify" ? (
            <Field className="w-32">
              <FieldLabel htmlFor="route-test-emote-text">{t("overlays.triggers.emoteText")}</FieldLabel>
              <Input
                id="route-test-emote-text"
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
                placeholder="Hype!"
              />
            </Field>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            busy={busy}
            disabled={
              !running ||
              (needsValue && !value.trim()) ||
              (route === "emote-gigantify" && !value.trim() && !extra.trim())
            }
            onClick={() => void sendManual()}
          >
            {t("overlays.triggers.send")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function RoutesGrid({ running }: { running: boolean }): React.JSX.Element {
  const inventory = useObsOverlayInventory();
  const { t } = useI18n();
  const pairings = useOverlayStore((s) => s.pairings);
  const gateway = useOverlayStore((s) => s.gateway);
  const [busyRoute, setBusyRoute] = React.useState<string | null>(null);
  const [repairingAll, setRepairingAll] = React.useState(false);
  const [search, setSearch] = React.useState("");
  // Deep-Link /overlays?route=<id> (z. B. „Zur Anleitung" aus dem Song-Player);
  // ungültige Werte fallen auf die erste Route zurück.
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get("route") ?? "";
  const selected: OverlayRoute = (OVERLAY_ROUTES as readonly string[]).includes(
    requested,
  )
    ? (requested as OverlayRoute)
    : "alerts";
  const select = (route: OverlayRoute): void => {
    setSearchParams(
      (params) => {
        const next = new URLSearchParams(params);
        next.set("route", route);
        return next;
      },
      { replace: true },
    );
  };

  const pairingFor = (route: string): StoredPairing | undefined =>
    pairings.find((p) => p.route === route);

  const staleRoutes = OVERLAY_ROUTES.filter((route) => {
    const p = pairingFor(route);
    return p !== undefined && isStalePairing(p, gateway);
  });

  const filteredRoutes = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return SOURCE_ORDER.filter((route) => {
      if (!q) return true;
      return (
        route.toLowerCase().includes(q) ||
        t(`overlays.routes.names.${route}`).toLowerCase().includes(q) ||
        t(`overlays.routes.descriptions.${route}`).toLowerCase().includes(q)
      );
    });
  }, [search, t]);

  /**
   * Koppelt (neu) und erzeugt dabei einen frischen Token. Mit `options` bleiben die gewählten
   * Darstellungs-Optionen in der neuen URL erhalten und gelten als zuletzt kopiert.
   */
  const pair = async (
    route: OverlayRoute,
    options?: OverlayUrlOptions,
  ): Promise<void> => {
    setBusyRoute(route);
    const result = await useOverlayStore.getState().pair(route);
    if (result && options && Object.keys(options).length > 0) {
      const baseUrl = useOverlayStore.getState().gateway?.baseUrl ?? new URL(result.url).origin;
      try {
        useOverlayStore
          .getState()
          .rememberUrl(route, buildOverlayUrl(baseUrl, route, result.token, options).url);
      } catch {
        /* Die frische URL ohne Optionen bleibt stehen; die Seite zeigt sie als geändert an. */
      }
    }
    setBusyRoute(null);
    if (result) toast.success(t("overlays.routes.paired"));
    else
      toast.error(useOverlayStore.getState().saveError ?? t("errors.generic"));
  };

  const pairAllStale = async (): Promise<void> => {
    if (staleRoutes.length === 0) return;
    setRepairingAll(true);
    let ok = true;
    for (const route of staleRoutes) {
      const result = await useOverlayStore.getState().pair(route);
      if (!result) {
        ok = false;
        break;
      }
    }
    setRepairingAll(false);
    if (ok) toast.success(t("overlays.routes.paired"));
    else
      toast.error(useOverlayStore.getState().saveError ?? t("errors.generic"));
  };

  /**
   * Entpaaren — der Weg führt über `gateway_unpair` nach Rust, der Local-
   * eintrag fällt erst nach der Bestätigung des Gateways (§05/3, §06).
   * Absicht OHNE `disabled={!running}`: Pairings überleben einen Gateway-Stop
   * (nur ein App-Neustart leert sie), und Entziehen will man auch im
   * gestoppten Zustand können.
   */
  const unpair = async (route: string, overlayId: string): Promise<void> => {
    setBusyRoute(route);
    const outcome = await useOverlayStore.getState().unpair(overlayId);
    setBusyRoute(null);
    switch (outcome.status) {
      case "unpaired":
        toast.success(t("overlays.routes.unpaired"));
        break;
      case "staleRemoved":
        toast.warning(t("overlays.routes.unpairStale"));
        break;
      case "failed":
        toast.error(`${t("overlays.routes.unpairFailed")}: ${outcome.error}`);
        break;
    }
  };

  const useUrl = async (
    route: OverlayRoute,
    pairing: StoredPairing,
    copy: boolean,
    options?: OverlayUrlOptions,
  ): Promise<void> => {
    setBusyRoute(route);
    try {
      await openOrCopyPairingUrl(route, pairing, gateway, running, copy, t, options);
    } finally {
      setBusyRoute(null);
    }
  };

  const copyObsBundle = async (
    route: OverlayRoute,
    pairing: StoredPairing,
    options?: OverlayUrlOptions,
  ): Promise<void> => {
    setBusyRoute(route);
    try {
      const activeUrl = await resolveActivePairingUrl(
        route,
        pairing,
        gateway,
        running,
        options,
      );
      if (!activeUrl) {
        toast.warning(t("overlays.routes.expired"));
        return;
      }
      const label = t(`overlays.routes.names.${route}`);
      const size = OVERLAY_ROUTE_DIMENSIONS[route];
      const bundle = `Cactus — ${label}\nURL: ${activeUrl}\n${t("overlays.routes.obsSize", { size })}`;
      const ok = await copyToClipboard(bundle);
      if (ok && options) useOverlayStore.getState().rememberUrl(route, activeUrl);
      toast[ok ? "success" : "error"](
        ok ? t("overlays.routes.obsBundleCopied") : t("common.copyFailed"),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("errors.generic"));
    } finally {
      setBusyRoute(null);
    }
  };

  const pairedCount = OVERLAY_ROUTES.filter((route) => {
    const p = pairingFor(route);
    return p !== undefined && !isStalePairing(p, gateway);
  }).length;

  const selectedPairing = pairingFor(selected);
  const selectedStale =
    selectedPairing !== undefined && isStalePairing(selectedPairing, gateway);

  const statusFor = (route: OverlayRoute): "paired" | "stale" | "unpaired" => {
    const p = pairingFor(route);
    if (p === undefined) return "unpaired";
    return isStalePairing(p, gateway) ? "stale" : "paired";
  };

  const obsState = useConnectionStore((state) => state.obs.state);
  const setupObs = async (
    route: OverlayRoute,
    pairing: StoredPairing,
    options?: OverlayUrlOptions,
  ): Promise<void> => {
    setBusyRoute(route);
    try {
      // Exportiert wird, was die Seite zeigt: die URL mit dem gerade gewählten Aussehen, nicht die zuletzt kopierte.
      const url = options === undefined
        ? undefined
        : await resolveActivePairingUrl(route, pairing, gateway, running, options);
      if (url === null) {
        toast.warning(t("overlays.routes.expired"));
        return;
      }
      const result = await obsOverlayService.ensure(route, t(`overlays.routes.names.${route}`), url);
      if (url !== undefined) useOverlayStore.getState().rememberUrl(route, url);
      toast.success(
        t(result.created ? "overlays.obs.sourceCreatedNamed" : "overlays.obs.sourceUpdatedNamed", { name: result.name, scene: result.scene ?? "" }),
      );
      if (result.missingInScene !== undefined) offerAddToScene(t, [{ name: result.name, scene: result.missingInScene }]);
    } catch (error) {
      toast.error(t("overlays.obs.setupFailed", { message: obsErrorText(t, error) }));
    } finally {
      setBusyRoute(null);
    }
  };

  const busy = busyRoute === selected || repairingAll;
  const urlActions: UrlActions | null = selectedPairing
    ? {
        running,
        busy,
        stale: selectedStale,
        copy: (options) => useUrl(selected, selectedPairing, true, options),
        open: (options) => useUrl(selected, selectedPairing, false, options),
        bundle: (options) => copyObsBundle(selected, selectedPairing, options),
        renew: (options) => pair(selected, options),
        unpair: () => unpair(selected, selectedPairing.overlayId),
        obsReady: obsState === "connected",
        obsSetup: (options) => setupObs(selected, selectedPairing, options),
      }
    : null;

  return (
    <div className="mb-4 @container">
      <div className="grid items-start gap-4 @min-[54rem]:grid-cols-[minmax(0,min(34%,440px))_minmax(0,1fr)]">
        <section
          aria-label={t("overlays.routes.title")}
          className="min-w-0 rounded-xl bg-card p-2.5 shadow-[0_0_0_1px_var(--border)]"
        >
          <div className="mb-2.5 flex flex-wrap items-start justify-between gap-2 px-1.5 pt-0.5">
            <div>
              <h2 className="font-display text-[length:15px] font-semibold">
                {t("overlays.routes.title")}
              </h2>
              <p className="text-caption text-muted-foreground">
                {t("overlays.routes.pairedCount", {
                  paired: pairedCount,
                  total: OVERLAY_ROUTES.length,
                })}
              </p>
            </div>
            {running && staleRoutes.length > 0 ? (
              <Button
                size="sm"
                busy={repairingAll}
                onClick={() => void pairAllStale()}
              >
                <RefreshCw aria-hidden="true" className="size-3.5" />
                {t("overlays.routes.repairStale", {
                  count: staleRoutes.length,
                })}
              </Button>
            ) : null}
          </div>
          <div className="min-w-0 space-y-2">
            <div className="relative mx-1.5">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("overlays.routes.searchPlaceholder")}
                className="h-9 rounded-lg pl-9"
                aria-label={t("overlays.routes.searchPlaceholder")}
              />
            </div>
            {filteredRoutes.length === 0 ? (
              <EmptyState
                icon={Search}
                title={t("overlays.routes.searchEmpty")}
                compact
              />
            ) : (
              <ul
                className="max-h-64 space-y-0.5 overflow-y-auto p-1 @min-[54rem]:max-h-[70vh]"
                aria-label={t("overlays.routes.title")}
              >
                {filteredRoutes.map((route) => {
                  const status = statusFor(route);
                  const active = route === selected;
                  const RouteIcon = ROUTE_ICONS[route];
                  return (
                    <li key={route}>
                      <button
                        type="button"
                        onClick={() => select(route)}
                        aria-current={active ? "true" : undefined}
                        data-testid={`route-item-${route}`}
                        data-status={status}
                        className={cn(
                          "route-list-item flex min-h-12 w-full items-center gap-2.5 rounded-xl py-1.5 pr-2.5 pl-2 text-left transition-colors",
                          sourceTint(route),
                          active
                            ? "bg-[var(--tint-f)] shadow-[inset_0_0_0_1.5px_var(--tint-b)]"
                            : "hover:bg-background",
                        )}
                      >
                        <span
                          className="relative inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--tint-s)] text-[var(--tint-i)]"
                          aria-hidden="true"
                        >
                          <RouteIcon className="size-4" />
                          <span
                            className={cn(
                              "absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-card",
                              status === "paired" && "bg-success",
                              status === "stale" && "bg-warning",
                              status === "unpaired" && "bg-muted-foreground/50",
                            )}
                          />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[length:13.5px] font-semibold leading-tight">
                            {t(`overlays.routes.names.${route}`)}
                          </span>
                          <span className="block text-xs leading-snug text-muted-foreground">
                            {t(`overlays.routes.descriptions.${route}`)}
                          </span>
                        </span>
                        <span className="sr-only">
                          {t(`overlays.routes.status.${status}`)}
                        </span>
                        {inventory.sources[route]?.some(source => source.scenes.some(scene => scene.program && scene.visible)) ? (
                          <span className="rounded-md border border-border px-1.5 py-0.5 text-meta text-muted-foreground">
                            {t("overlays.obsStatus.inObs")}
                          </span>
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>

        <section
          aria-labelledby="overlay-detail-title"
          className={cn(
            "route-detail min-w-0 space-y-3.5 rounded-xl bg-card p-4 shadow-[0_0_0_1px_var(--border)]",
            sourceTint(selected),
          )}
          data-testid="route-detail"
        >
          <div className="-mx-4 -mt-4 flex flex-wrap items-center justify-between gap-2 rounded-t-[inherit] bg-[var(--tint-f)] px-4 py-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2
                id="overlay-detail-title"
                className="route-detail-title font-display text-[length:16px] font-semibold leading-tight"
              >
                {t(`overlays.routes.names.${selected}`)}
              </h2>
              <Badge
                variant={
                  statusFor(selected) === "paired"
                    ? "neutral"
                    : statusFor(selected) === "stale"
                      ? "warning"
                      : "outline"
                }
                data-testid="route-detail-status"
                title={t(`overlays.routes.statusHints.${statusFor(selected)}`)}
                className="rounded-full bg-card"
              >
                {t(`overlays.routes.status.${statusFor(selected)}`)}
              </Badge>
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-caption text-[var(--tint-i)]">
              <span>/{selected}</span>
              <span className="whitespace-nowrap">
                {t("overlays.routes.obsSize", {
                  size: OVERLAY_ROUTE_DIMENSIONS[selected],
                })}
              </span>
            </div>
          </div>

          <ObsSourceStatus route={selected} inventory={inventory} />

          {selected === "hype-train" ? (
            <HypeTrainControls
              ready={Boolean(selectedPairing) && running && !selectedStale}
              sourceSound={selectedPairing ? readOverlayOptions(selectedPairing.url).sound !== "off" : true}
            />
          ) : null}

          {selectedPairing && urlActions ? (
            OVERLAY_ROUTE_PARAMS[selected] !== undefined ? (
              <VisualRouteDetail
                key={selected}
                route={selected}
                pairing={selectedPairing}
                disabled={selectedStale || !running}
                actions={urlActions}
              />
            ) : (
              <>
                <OverlayUrlSection
                  route={selected}
                  url={selectedPairing.url}
                  options={undefined}
                  changed={false}
                  actions={urlActions}
                />
                {selected === "music" ? (
                  <MusicRouteStatus paired={!selectedStale} running={running} />
                ) : selected === "audio" ? (
                  <div className="space-y-2 rounded-xl border border-border/60 bg-muted/30 p-3">
                    <p className="text-caption text-muted-foreground">
                      {t("overlays.detail.audioHint")}
                    </p>
                    <AppLink
                      to="/settings/audio?focus=audio-check"
                      className="text-label font-medium text-foreground underline underline-offset-2 hover:text-primary"
                    >
                      {t("settings.audio.test.title")}
                    </AppLink>
                  </div>
                ) : null}
              </>
            )
          ) : (
            <div className="space-y-2.5">
              <p className="text-caption text-muted-foreground">
                {t(`overlays.routes.descriptions.${selected}`)}
              </p>
              <p className="text-caption text-muted-foreground">
                {t("overlays.detail.unpairedHint")}
              </p>
              <Button
                variant="default"
                size="sm"
                busy={busyRoute === selected}
                disabled={!running}
                onClick={() => void pair(selected)}
              >
                <Link2 aria-hidden="true" className="size-3.5" />
                {t("overlays.routes.pair")}
              </Button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

/**
 * Liefert eine aktuell gültige URL für Kopieren / Browser-Öffnen.
 * Abgelaufene Pairings (z. B. nach App-Neustart) werden bei laufendem Gateway
 * automatisch neu gekoppelt, damit alte Query-Optionen erhalten bleiben.
 */
async function resolveActivePairingUrl(
  route: OverlayRoute | typeof REMOTE_ROUTE,
  pairing: StoredPairing,
  gateway: GatewayInfo | null,
  running: boolean,
  options?: OverlayUrlOptions,
): Promise<string | null> {
  const valid =
    !isStalePairing(pairing, gateway) &&
    (await gatewayService.checkPairing(pairing));
  if (valid) {
    // Mit gewählten Optionen: genau die URL, die die Vorschau zeigt (Token bleibt der des Pairings).
    if (options && route !== REMOTE_ROUTE && gateway?.baseUrl) {
      return buildOverlayUrl(gateway.baseUrl, route, pairing.token, options).url;
    }
    return pairing.url;
  }
  if (!running) return null;
  const repaired = await useOverlayStore.getState().pair(route);
  if (!repaired) return null;
  const existingOptions =
    route === REMOTE_ROUTE ? {} : (options ?? readOverlayOptions(pairing.url));
  if (Object.keys(existingOptions).length > 0) {
    const baseUrl =
      useOverlayStore.getState().gateway?.baseUrl ??
      new URL(repaired.url).origin;
    return buildOverlayUrl(baseUrl, route, repaired.token, existingOptions).url;
  }
  return repaired.url;
}

/** Kopiert oder öffnet die Pairing-URL im Systembrowser (inkl. automatischem Re-Pair bei Bedarf). */
async function openOrCopyPairingUrl(
  route: OverlayRoute | typeof REMOTE_ROUTE,
  pairing: StoredPairing,
  gateway: GatewayInfo | null,
  running: boolean,
  copy: boolean,
  t: (key: string) => string,
  options?: OverlayUrlOptions,
): Promise<void> {
  try {
    const activeUrl = await resolveActivePairingUrl(
      route,
      pairing,
      gateway,
      running,
      options,
    );
    if (!activeUrl) {
      toast.warning(t("overlays.routes.expired"));
      return;
    }
    if (copy) {
      const ok = await copyToClipboard(activeUrl);
      // Die zuletzt kopierte/geöffnete URL gilt als die in OBS verwendete (Hinweis „geändert“ vergleicht damit).
      if (ok && options) useOverlayStore.getState().rememberUrl(route, activeUrl);
      toast[ok ? "success" : "error"](
        ok ? t("common.copied") : t("common.copyFailed"),
      );
    } else {
      await appService.openExternalUrl(activeUrl);
      if (options) useOverlayStore.getState().rememberUrl(route, activeUrl);
    }
  } catch (error) {
    toast.error(error instanceof Error ? error.message : t("errors.generic"));
  }
}

/** Token-Anteil der URL maskieren (Streamer-Modus, §07). */
/** Streamer-Modus: nur das Token ist geheim; die Darstellungs-Optionen bleiben lesbar. */
function maskUrl(url: string): string {
  return url.replace(/([?&]token=)[^&#]*/g, "$1••••");
}

/* ── Detailbereich einer Quelle ─────────────────────────────────────── */

/** Aktionen des URL-Blocks; die Seite besitzt Kopplungs-Zustand und Gateway. */
interface UrlActions {
  running: boolean;
  busy: boolean;
  stale: boolean;
  copy: (options?: OverlayUrlOptions) => Promise<void>;
  open: (options?: OverlayUrlOptions) => Promise<void>;
  bundle: (options?: OverlayUrlOptions) => Promise<void>;
  renew: (options?: OverlayUrlOptions) => Promise<void>;
  unpair: () => Promise<void>;
  /** OBS ist verbunden: die Quelle lässt sich per Klick anlegen/auffrischen. */
  obsReady: boolean;
  obsSetup: (options?: OverlayUrlOptions) => Promise<void>;
}

/**
 * „In OBS einfügen“: die eine URL (immer mit den gewählten Einstellungen), kopieren, OBS-Hinweis,
 * Test-Auslöser und die weiteren Aktionen. Gilt für alle gekoppelten Quellen.
 */
function OverlayUrlSection({
  route,
  url,
  options,
  changed,
  actions,
}: {
  route: OverlayRoute;
  /** Anzuzeigende URL (bei Quellen mit Optionen: inklusive der gewählten Einstellungen). */
  url: string;
  /** Gewählte Optionen für Kopieren/Öffnen; `undefined` bei Quellen ohne Einstellungen. */
  options: OverlayUrlOptions | undefined;
  /** Die Einstellungen weichen von der zuletzt kopierten URL ab. */
  changed: boolean;
  actions: UrlActions;
}): React.JSX.Element {
  const { t } = useI18n();
  const streamerMode = useUiStore((s) => s.streamerMode);
  const [confirmUnpair, setConfirmUnpair] = React.useState(false);
  const { running, busy, stale } = actions;
  const locked = !running || busy;

  return (
    <section aria-labelledby="overlay-url-title" className="space-y-3">
      <h3
        id="overlay-url-title"
        className="flex items-center gap-1.5 text-label font-semibold"
      >
        <MonitorPlay aria-hidden="true" className="size-3.5" />
        {t("overlays.detail.urlTitle")}
      </h3>
      {stale ? (
        <Alert variant="warning">{t("overlays.routes.expired")}</Alert>
      ) : null}
      <div className="space-y-1.5">
        <p className="text-sm font-semibold">{t("overlays.detail.urlLabel")}</p>
        <div className="flex flex-wrap items-center gap-2.5">
          <code
            onClick={() => {
              if (!locked) void actions.copy(options);
            }}
            title={running ? t("overlays.routes.copyUrl") : undefined}
            className={cn(
              "block min-w-0 flex-1 basis-60 truncate rounded-2xl border-2 border-input bg-field px-4 py-2.5 font-mono text-sm",
              running && "cursor-pointer",
              stale && "line-through opacity-45 select-none",
            )}
          >
            {streamerMode ? maskUrl(url) : url}
          </code>
          <Button disabled={locked} onClick={() => void actions.copy(options)}>
            <Copy aria-hidden="true" className="size-4" />
            {t("overlays.routes.copyUrl")}
          </Button>
        </div>
      </div>
      {changed && !stale ? (
        <Alert variant="info" data-testid="overlay-url-changed">
          {t("overlays.detail.urlChanged")}
        </Alert>
      ) : null}
      <p
        className="tint-blau flex items-center gap-3 rounded-2xl bg-[var(--tint-f)] px-4 py-3 text-sm text-[var(--tint-i)]"
        data-testid="obs-howto"
      >
        <MonitorPlay aria-hidden="true" className="size-5 shrink-0" />
        <span>
          {t("overlays.detail.obsHowTo", {
            size: OVERLAY_ROUTE_DIMENSIONS[route],
          })}
        </span>
      </p>
      <RouteTestControls route={route} running={running} />
      <div className="flex flex-wrap items-center gap-1">
        <Button
          variant="outline"
          size="sm"
          disabled={locked || !actions.obsReady}
          title={actions.obsReady ? undefined : t("overlays.obs.setupNeedsObs")}
          onClick={() => void actions.obsSetup(options)}
        >
          <MonitorUp aria-hidden="true" className="size-3.5" />
          {t("overlays.obs.setupSource")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={locked}
          onClick={() => void actions.open(options)}
        >
          <ExternalLink aria-hidden="true" className="size-3.5" />
          {t("overlays.routes.open")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={locked}
          onClick={() => void actions.bundle(options)}
        >
          <MonitorPlay aria-hidden="true" className="size-3.5" />
          {t("overlays.routes.copyObsBundle")}
        </Button>
        <Button
          variant={stale ? "default" : "ghost"}
          size="sm"
          busy={busy}
          disabled={!running}
          onClick={() => void actions.renew(options)}
        >
          <RefreshCw aria-hidden="true" className="size-3.5" />
          {t(stale ? "overlays.routes.pair" : "overlays.routes.renew")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="text-destructive-text hover:text-destructive-text"
          busy={busy}
          onClick={() => setConfirmUnpair(true)}
        >
          <Link2Off aria-hidden="true" className="size-3.5" />
          {t("overlays.routes.unpairSource")}
        </Button>
      </div>
      <p className="text-caption text-muted-foreground">
        {t("overlays.detail.renewHint")}
      </p>
      <ConfirmDialog
        open={confirmUnpair}
        onOpenChange={setConfirmUnpair}
        title={t("overlays.detail.unpairTitle", {
          name: t(`overlays.routes.names.${route}`),
        })}
        description={t("overlays.detail.unpairBody")}
        confirmLabel={t("overlays.detail.unpairConfirm")}
        cancelLabel={t("common.cancel")}
        variant="destructive"
        onConfirm={async () => {
          await actions.unpair();
          setConfirmUnpair(false);
        }}
      />
    </section>
  );
}

/**
 * Detailbereich einer Quelle mit Einstellungen: links die Vorschau, rechts „Aussehen“ und „Verhalten“,
 * darunter „In OBS einfügen“. Vorschau UND URL folgen immer dem Entwurf — es gibt kein „Übernehmen“.
 * Optionen werden bewusst nicht in den Einstellungen gespeichert: die URL ist das Ergebnis. Als
 * „zuletzt in OBS verwendet“ gilt die zuletzt kopierte/geöffnete URL (am Pairing gemerkt); der Entwurf
 * startet daraus und der Hinweis „geändert“ vergleicht damit. `buildOverlayUrl` verwirft ungültige
 * Eingaben; sie werden hier sichtbar benannt.
 */
function VisualRouteDetail({
  route,
  pairing,
  disabled,
  actions,
}: {
  route: OverlayRoute;
  pairing: StoredPairing;
  disabled: boolean;
  actions: UrlActions;
}): React.JSX.Element {
  const { t } = useI18n();
  const gateway = useOverlayStore((s) => s.gateway);
  const streamerMode = useUiStore((s) => s.streamerMode);
  const spec = OVERLAY_ROUTE_PARAMS[route] ?? {};
  const { duration, position, sound, ...appearance } = spec;
  const [draft, setDraft] = React.useState<Record<string, string>>(() =>
    readOverlayOptions(pairing.url),
  );
  // Pairing rotiert oder die zuletzt kopierte URL ändert sich → der Entwurf folgt ihr.
  React.useEffect(() => {
    setDraft(readOverlayOptions(pairing.url));
  }, [pairing.url]);

  const set = (key: string, value: string): void => {
    setDraft((current) => {
      const next: Record<string, string> = { ...current, [key]: value };
      if (key === "theme" && value !== "cactus-seasonal") {
        delete next.season;
      }
      return next;
    });
  };

  const effectiveTheme = draft.theme ?? spec.theme?.default ?? "";
  const accentMode = accentSupport(route, effectiveTheme);
  // Parameter ohne Wirkung gehören nicht in die URL: die Saison nur beim Saison-Theme, der Akzent nur
  // dort, wo das Theme und das Overlay ihn zeichnen.
  const effectiveDraft = React.useMemo(() => {
    const next = { ...draft };
    if (effectiveTheme !== "cactus-seasonal") delete next.season;
    if (accentMode !== "applies") delete next.accent;
    return next;
  }, [draft, effectiveTheme, accentMode]);

  // Eine URL, immer aktuell: Vorschau, Anzeige, Kopieren und Öffnen nutzen denselben Aufbau.
  const built = React.useMemo(() => {
    if (!gateway?.baseUrl) return null;
    try {
      return buildOverlayUrl(
        gateway.baseUrl,
        route,
        pairing.token,
        effectiveDraft,
      );
    } catch {
      return null;
    }
  }, [effectiveDraft, gateway?.baseUrl, pairing.token, route]);
  // Bei abgelaufener Kopplung bleibt die gespeicherte URL (durchgestrichen) stehen.
  const effectiveUrl = disabled ? pairing.url : (built?.url ?? pairing.url);
  const validation = validateOverlayParams(route, effectiveDraft);
  const changed =
    built !== null &&
    JSON.stringify(Object.entries(built.applied)) !==
      JSON.stringify(
        Object.entries(buildOverlayQuery(route, readOverlayOptions(pairing.url))),
      );
  const hasChoices = Object.keys(built?.applied ?? {}).length > 0;
  const previewAvailable = !disabled && !streamerMode;

  // Design-Vorschau eines Themes mit den übrigen gewählten Einstellungen (für die Galerie).
  const themePreviewUrl = (theme: string): string | null => {
    if (!DESIGN_PREVIEW_ROUTES.has(route) || !gateway?.baseUrl) return null;
    const next: Record<string, string> = { ...draft, theme };
    if (theme !== "cactus-seasonal") delete next.season;
    if (accentSupport(route, theme) !== "applies") delete next.accent;
    try {
      return `${buildOverlayUrl(gateway.baseUrl, route, pairing.token, next).url}#design-preview`;
    } catch {
      return null;
    }
  };

  const renderParam = (
    key: string,
    rule: NonNullable<(typeof spec)[string]> | undefined,
  ): React.JSX.Element | null => {
    if (!rule) return null;
    const label = t(`overlays.params.${key}`);
    const id = `overlay-param-${route}-${key}`;
    const value = draft[key] ?? rule.default;
    if (key === "theme") {
      // Theme: Galerie mit Mini-Vorschauen statt Auswahlliste.
      return (
        <Field key={key} className="min-w-0">
          <FieldLabel id={`${id}-label`}>{label}</FieldLabel>
          <ThemeGallery
            route={route}
            value={value}
            themes={rule.values ?? []}
            previewUrl={previewAvailable ? themePreviewUrl : null}
            hiddenByStreamerMode={streamerMode}
            disabled={disabled}
            onSelect={(next) => set(key, next)}
          />
          {route === "alerts" ? (
            // Eigene Bilder, Videos und Sounds liegen bei den Alert-Einstellungen.
            <>
              <Button asChild variant="outline" className="w-full justify-between px-3">
                <AppLink to="/settings/alerts?focus=alert-types">
                  <span className="flex min-w-0 items-center gap-2">
                    <SlidersHorizontal aria-hidden="true" className="size-4 shrink-0" />
                    <span className="truncate">{t("overlays.params.alertCustomizer")}</span>
                  </span>
                  <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
                </AppLink>
              </Button>
              <FieldHint>{t("overlays.params.alertCustomizerHint")}</FieldHint>
            </>
          ) : null}
        </Field>
      );
    }
    if (rule.kind === "enum") {
      return (
        <Field key={key} className="min-w-0">
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <Select
            value={value}
            onValueChange={(next) => set(key, next)}
            disabled={
              disabled ||
              (key === "season" && effectiveTheme !== "cactus-seasonal")
            }
          >
            <SelectTrigger
              id={id}
              aria-label={label}
              className="w-full min-w-0 px-3"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(rule.values ?? []).map((option) => (
                <SelectItem key={option} value={option}>
                  {t(
                    `overlays.params.${key === "mode" ? "modes" : `${key}s`}.${option}`,
                  )}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {key === "season" && effectiveTheme !== "cactus-seasonal" ? (
            <FieldHint>{t("overlays.params.seasonHint")}</FieldHint>
          ) : null}
        </Field>
      );
    }
    if (rule.kind === "accent") {
      // Nur anbieten, wo die Auswahl etwas färbt (siehe accent-support.ts).
      if (accentMode === "unused") return null;
      // „Standard“ = Eigenfarbe des Themes (kein ?accent= in der URL); die Presets setzen sie ausdrücklich.
      const chosen = (OVERLAY_ACCENTS as readonly string[]).includes(draft[key] ?? "")
        ? (draft[key] as OverlayAccentPreset)
        : null;
      return (
        <Field key={key} className="min-w-0">
          <FieldLabel id={`${id}-label`}>{label}</FieldLabel>
          <SegmentedControl
            compact
            ariaLabel={label}
            disabled={disabled || accentMode === "own-palette"}
            value={chosen ?? "theme"}
            onChange={(next) => {
              if (next === "theme") {
                setDraft((current) => {
                  const { accent: _accent, ...rest } = current;
                  return rest;
                });
              } else {
                set(key, next);
              }
            }}
            options={[
              {
                value: "theme" as const,
                label: t("overlays.params.accentTheme"),
                swatch: themeAccentHex(effectiveTheme, draft.season),
              },
              ...OVERLAY_ACCENTS.map((option) => ({
                value: option,
                label: t(`overlays.params.accents.${option}`).split(" ")[0] ?? option,
                swatch: ACCENT_SWATCH_HEX[option],
              })),
            ]}
          />
          {accentMode === "own-palette" ? (
            <FieldHint>{t("overlays.params.accentOwnPalette")}</FieldHint>
          ) : null}
        </Field>
      );
    }
    const hint = t(`overlays.params.ranges.${key}`, {
      min: rule.min ?? 0,
      max: rule.max ?? 0,
    });
    return (
      <Field key={key} className="min-w-0">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <Input
          id={id}
          type="number"
          inputMode="decimal"
          min={rule.min}
          max={rule.max}
          step={rule.kind === "int" ? 1 : 0.05}
          value={value}
          className="px-3"
          disabled={disabled}
          invalid={validation.issues.some((issue) => issue.key === key)}
          onChange={(event) => set(key, event.target.value)}
        />
        <FieldHint>{hint}</FieldHint>
      </Field>
    );
  };

  const appearanceEntries = Object.entries(appearance);
  // Die Anzeigedauer nur dort, wo das Overlay sie auswertet (siehe route-support.ts).
  const behaviourEntries = Object.entries({
    duration: DURATION_ROUTES.has(route) ? duration : undefined,
    sound: route === "hype-train" ? undefined : sound,
  });

  return (
    <>
      <div className="@container">
        <div
          className={cn(
            "grid items-start gap-4",
            !disabled && "@min-[48rem]:grid-cols-[minmax(0,1fr)_17rem]",
          )}
        >
          {streamerMode && !disabled ? (
            <div
              className="grid aspect-video max-h-[30rem] place-content-center justify-items-center gap-2 rounded-[20px] border border-dashed border-border p-4 text-center text-label text-muted-foreground"
              data-testid="overlay-preview-hidden"
            >
              <EyeOff aria-hidden="true" className="size-5" />
              <p>{t("overlays.params.previewStreamerHidden")}</p>
            </div>
          ) : (
            <OverlayPreview
              route={route}
              url={effectiveUrl}
              available={previewAvailable}
            />
          )}
          <section
            aria-labelledby="overlay-appearance-title"
            className="min-w-0 space-y-3 rounded-2xl border border-border/60 bg-field p-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <h3
                id="overlay-appearance-title"
                className="flex items-center gap-1.5 text-label font-semibold"
              >
                <SlidersHorizontal aria-hidden="true" className="size-3.5" />
                {t("overlays.params.appearance")}
              </h3>
              {hasChoices ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  onClick={() => setDraft({})}
                >
                  <RefreshCw aria-hidden="true" className="size-3.5" />
                  {t("overlays.params.reset")}
                </Button>
              ) : null}
            </div>
            <div className="grid items-start gap-x-3 gap-y-2.5">
              {appearanceEntries.map(([key, rule]) => renderParam(key, rule))}
            </div>
            {behaviourEntries.some(([, rule]) => rule) ? (
              <>
                <h3
                  id="overlay-behaviour-title"
                  className="border-t border-border/60 pt-3 text-label font-semibold"
                >
                  {t("overlays.params.behaviour")}
                </h3>
                <div
                  role="group"
                  aria-labelledby="overlay-behaviour-title"
                  className="grid items-start gap-x-3 gap-y-2.5"
                >
                  {behaviourEntries.map(([key, rule]) => renderParam(key, rule))}
                </div>
              </>
            ) : null}
            {validation.issues.length > 0 ? (
              <Alert variant="warning">
                <span className="block">
                  {t("overlays.params.rejected", {
                    count: validation.issues.length,
                  })}
                </span>
                <ul className="mt-1 list-disc pl-4 text-caption">
                  {validation.issues.map((issue) => (
                    <li key={`${issue.key}-${issue.value}`}>
                      {t("overlays.params.rejectedDetail", {
                        key: issue.key,
                        value: issue.value,
                        reason: t(`overlays.params.reasons.${issue.reason}`),
                      })}
                    </li>
                  ))}
                </ul>
              </Alert>
            ) : null}
          </section>
        </div>
      </div>
      <OverlayUrlSection
        route={route}
        url={effectiveUrl}
        options={effectiveDraft}
        changed={changed}
        actions={actions}
      />
    </>
  );
}

function OverlayPreview({
  route,
  url,
  available,
}: {
  route: OverlayRoute;
  url: string;
  available: boolean;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const [showPreview, setShowPreview] = React.useState(true);
  const [previewMode, setPreviewMode] = React.useState<"design" | "live">(
    "design",
  );
  const hasDesignPreview = DESIGN_PREVIEW_ROUTES.has(route);
  const [previewRevision, replayPreview] = React.useReducer(
    (value: number) => value + 1,
    0,
  );
  if (!available) return null;

  const aspectRatio = overlayAspectRatio(route);
  const designMode = hasDesignPreview && previewMode === "design";

  return (
    <div className="space-y-1.5">
      {showPreview ? (
        <div
          className="overlay-preview-frame grid aspect-video max-h-[30rem] place-items-center overflow-hidden rounded-[20px] border border-border [container-type:size]"
          data-testid="overlay-preview"
        >
          <iframe
            key={`${previewMode}:${previewRevision}`}
            src={`${url}#${designMode ? "design-preview" : "live-preview"}`}
            title={t("overlays.params.previewTitle", {
              route: t(`overlays.routes.names.${route}`),
            })}
            style={{
              colorScheme: "dark",
              backgroundColor: "transparent",
              aspectRatio,
              width: `min(100%, ${100 * aspectRatio}cqh)`,
            }}
            className="block border-0"
          />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {showPreview ? (
          <p className="text-caption text-muted-foreground">
            {t("overlays.params.previewCaption")}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-1">
          {showPreview && hasDesignPreview ? (
            <>
              <Button
                size="sm"
                variant={designMode ? "outline" : "ghost"}
                aria-pressed={designMode}
                onClick={() => setPreviewMode("design")}
              >
                {t("overlays.params.designPreview")}
              </Button>
              <Button
                size="sm"
                variant={designMode ? "ghost" : "outline"}
                aria-pressed={!designMode}
                onClick={() => setPreviewMode("live")}
              >
                {t("overlays.params.livePreview")}
              </Button>
              {designMode ? (
                <Button size="sm" variant="ghost" onClick={replayPreview}>
                  {t("overlays.params.replayPreview")}
                </Button>
              ) : null}
            </>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={showPreview}
            onClick={() => setShowPreview((prev) => !prev)}
          >
            {showPreview ? (
              <EyeOff aria-hidden="true" className="size-3.5" />
            ) : (
              <Eye aria-hidden="true" className="size-3.5" />
            )}
            {t(
              showPreview
                ? "overlays.params.hidePreview"
                : "overlays.params.togglePreview",
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ── Remote-Pairing (eigene Route) ──────────────────────────────────── */

function RemotePairingRow({
  running,
}: {
  running: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const pairings = useOverlayStore((s) => s.pairings);
  const gateway = useOverlayStore((s) => s.gateway);
  const streamerMode = useUiStore((s) => s.streamerMode);
  const [busy, setBusy] = React.useState(false);
  const pairing = pairings.find((p) => p.route === REMOTE_ROUTE);

  const pair = async (): Promise<void> => {
    setBusy(true);
    const result = await useOverlayStore.getState().pair(REMOTE_ROUTE);
    setBusy(false);
    if (!result)
      toast.error(useOverlayStore.getState().saveError ?? t("errors.generic"));
  };

  // Wie bei den Overlay-Routen: Rust entwertet den Token, der Local-Eintrag
  // fällt erst danach; ein Fehler bleibt stehen und ist wiederholbar (§06/§08).
  const unpair = async (overlayId: string): Promise<void> => {
    setBusy(true);
    const outcome = await useOverlayStore.getState().unpair(overlayId);
    setBusy(false);
    switch (outcome.status) {
      case "unpaired":
        toast.success(t("overlays.routes.unpaired"));
        break;
      case "staleRemoved":
        toast.warning(t("overlays.routes.unpairStale"));
        break;
      case "failed":
        toast.error(`${t("overlays.routes.unpairFailed")}: ${outcome.error}`);
        break;
    }
  };

  const useRemoteUrl = async (copy: boolean): Promise<void> => {
    if (!pairing) return;
    setBusy(true);
    try {
      await openOrCopyPairingUrl(
        REMOTE_ROUTE,
        pairing,
        gateway,
        running,
        copy,
        t,
      );
    } finally {
      setBusy(false);
    }
  };

  if (!pairing) {
    return (
      <Button
        variant="outline"
        size="sm"
        busy={busy}
        disabled={!running}
        onClick={() => void pair()}
      >
        {t("overlays.routes.pair")}
      </Button>
    );
  }

  const stale = isStalePairing(pairing, gateway);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {stale ? (
        <Alert variant="warning">{t("overlays.routes.expired")}</Alert>
      ) : null}
      <code
        onClick={() => {
          if (running && !busy) void useRemoteUrl(true);
        }}
        title={running ? t("overlays.routes.copyUrl") : undefined}
        className={cn(
          "max-w-full truncate rounded bg-muted px-2 py-1 text-meta text-tech break-ids",
          running && "cursor-pointer hover:bg-secondary",
          stale && "opacity-45 line-through select-none",
        )}
      >
        {streamerMode ? maskUrl(pairing.url) : pairing.url}
      </code>
      <Button
        variant="ghost"
        size="sm"
        disabled={!running || busy}
        onClick={() => void useRemoteUrl(true)}
      >
        <Copy aria-hidden="true" className="size-3.5" />
        {t("overlays.routes.copyUrl")}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={!running || busy}
        onClick={() => void useRemoteUrl(false)}
      >
        <ExternalLink aria-hidden="true" className="size-3.5" />
        {t("overlays.routes.open")}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        busy={busy}
        disabled={!running}
        onClick={() => void pair()}
      >
        {t("overlays.routes.pair")}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        busy={busy}
        onClick={() => void unpair(pairing.overlayId)}
      >
        <Link2Off aria-hidden="true" className="size-3.5" />
        {t("overlays.routes.unpair")}
      </Button>
    </div>
  );
}

/* ── OBS-Browser-Audioquelle „Cactus" ───────────────────────────────── */

function ObsSourceCard(): React.JSX.Element {
  const { t } = useI18n();
  const obsState = useConnectionStore((s) => s.obs.state);
  const [busy, setBusy] = React.useState(false);

  const ensure = async (): Promise<void> => {
    setBusy(true);
    try {
      await obsAudioService.ensureCactusAudioSource();
      toast.success(t("overlays.obs.sourceCreated"));
    } catch (err) {
      toast.error(
        `${t("overlays.obs.sourceFailed")}: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy(false);
    }
  };

  /** Alerts und Musik, die beiden Quellen für den ersten Stream, in einem Zug anlegen oder auffrischen. */
  const setupBoth = async (): Promise<void> => {
    setBusy(true);
    try {
      const done: string[] = [];
      const missing: Array<{ name: string; scene: string }> = [];
      let scene = "";
      for (const route of ["alerts", "music"] as const) {
        const result = await obsOverlayService.ensure(route, t(`overlays.routes.names.${route}`));
        done.push(`${result.name} (${t(result.created ? "overlays.obs.createdShort" : "overlays.obs.updatedShort")})`);
        scene = result.scene ?? scene;
        if (result.missingInScene !== undefined) missing.push({ name: result.name, scene: result.missingInScene });
      }
      const summary = t("overlays.obs.setupBothDone", { list: done.join(", ") });
      toast.success(scene === "" ? summary : `${summary} ${t("overlays.obs.sceneHint", { scene })}`);
      offerAddToScene(t, missing);
    } catch (err) {
      toast.error(t("overlays.obs.setupFailed", { message: obsErrorText(t, err) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle>{t("overlays.obs.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-caption text-muted-foreground">
          {t("overlays.obs.step3")}
        </p>
        {obsState !== "connected" ? (
          <Alert variant="warning">
            {t("overlays.obs.obsNotConnected")} ({t(`states.${obsState}`)})
          </Alert>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            busy={busy}
            disabled={obsState !== "connected"}
            onClick={() => void ensure()}
          >
            {t("overlays.obs.createCactusSource")}
          </Button>
          <Button
            variant="outline"
            busy={busy}
            disabled={obsState !== "connected"}
            onClick={() => void setupBoth()}
          >
            <MonitorUp aria-hidden="true" className="size-4" />
            {t("overlays.obs.setupBoth")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
