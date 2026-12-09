/**
 * SongRequestControls (§16, BigPrompt §3.5): Bedienfläche für die
 * Musik-Wünsche, als eigene Komponentendatei (die Registrierung im
 * Dashboard-Grid übernimmt die Widget-Tabelle).
 *
 * Abgedeckt (V2-Parität, rebuild/08-MUSIK-SONGREQUESTS.md):
 * - Wiedergabe: Play/Pause/Fortsetzen, überspringen, Lautstärke 0–100
 *   (persistierter Settings-Key, Rückmeldung des Players via getVolume()).
 * - Freigabepuffer: Wünsche in `awaiting_approval` je Plattform getrennt,
 *   freigeben oder mit Grund ablehnen (Ablehnung bleibt sichtbar).
 * - Warteschlange: einzelner Wunsch entfernt ⇒ `removed` (nicht `skipped`),
 *   „leeren" entfernt die wartenden Einträge und lässt den laufenden Song
 *   unberührt (Review R04).
 * - Manuelles Hinzufügen per YouTube-URL/Video-ID mit derselben Validierung
 *   wie der Chat-Pfad; jede Ablehnung erscheint erklärbar in der Fläche.
 *
 * §06: Aktionen laufen über den Store (persistiert VOR UI-Update); Meldungen
 * zeigen den echten Grund, Lesefehler sind mit Retry wiederholbar.
 */

import * as React from "react";
import { formatDuration } from "@cactus/core";
import {
  SONGREQUEST_VOLUME_MAX,
  SONGREQUEST_VOLUME_MIN,
  type SongRequest,
  type SongRequestPlaybackTarget,
} from "@cactus/contracts";
import {
  Check,
  Disc3,
  Youtube,
  Link2,
  ListMusic,
  MonitorPlay,
  Music2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Settings,
  SkipForward,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { AppLink } from "@/components/ui/app-link";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  addSongRequestManually,
  isManualRequest,
  type ManualAddOutcome,
} from "@/hooks/use-songrequests";
import { settingsRepo } from "@/services/database/repositories/settings";
import { isStalePairing } from "@/services/gateway";
import { OVERLAY_ROUTE_DIMENSIONS } from "@/services/overlays/dimensions";
import {
  APP_PLAYER_GATEWAY_STOPPED,
  isPlaybackError,
  PLAYER_NOT_READY,
  youtubeErrorCode,
} from "@/services/songrequests/playback-errors";
import { useOverlayStore } from "@/stores/useOverlayStore";
import { toast } from "@/components/ui/toast";
import { copyToClipboard } from "@/lib/utils";
import {
  DEFAULT_SONGREQUEST_REJECT_REASON,
  useSongRequestStore,
} from "@/stores/useSongRequestStore";
import {
  scrollListHeightClass,
  type DashboardWidgetComponentProps,
} from "./widget-height";

type Translate = (
  key: string,
  vars?: Record<string, string | number>,
) => string;

type Feedback = { kind: "success" | "error"; text: string };

/**
 * Bekannte Musik-Fehler (englische Quelltexte aus gateway/obs-player) auf die
 * UI-Sprache abbilden — Unbekanntes bleibt als Rohtext stehen (§06, ehrlich).
 */
function musicErrorText(error: string, target: SongRequestPlaybackTarget, t: Translate): string {
  if (error === "playback-autoplay-blocked")
    return t("songRequests.playback.autoplayBlocked");
  if (error === "playback-not-started" || error === PLAYER_NOT_READY)
    return t("songRequests.playback.startFailed");
  if (youtubeErrorCode(error) === 153)
    return t(`songRequests.playback.${target === "obs" ? "error153Obs" : "error153App"}`);
  if (error === APP_PLAYER_GATEWAY_STOPPED)
    return t("songRequests.playback.gatewayStopped");
  if (error.includes("not paired"))
    return t("songRequests.musicSource.errNotPaired");
  if (error.includes("not connected"))
    return t("songRequests.musicSource.errNotConnected");
  if (
    error.includes("gateway is not running") ||
    error.includes("gateway unreachable") ||
    error.includes("not reachable")
  ) {
    return t("songRequests.musicSource.errGateway");
  }
  return error;
}

/** OBS-Bundle-Text der Musikquelle (gleiches Format wie die Overlays-Seite). */
function musicObsBundle(url: string, t: Translate): string {
  const label = t("overlays.routes.names.music");
  return `Cactus — ${label}\nURL: ${url}\n${t("overlays.routes.obsSize", { size: OVERLAY_ROUTE_DIMENSIONS.music })}`;
}

/** Spieluhr MM:SS bzw. H:MM:SS (formatDuration aus core ist für Texte, nicht für eine Player-Uhr). */
function formatClock(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const ss = String(sec % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Fortschritt aus der letzten bestätigten Player-Position. */
function PlaybackProgress({
  current,
}: {
  current: SongRequest;
}): React.JSX.Element {
  const { t } = useI18n();
  const progress = useSongRequestStore((s) => s.progress);
  const rawElapsed =
    progress?.requestId === current.id ? progress.positionSec : null;
  const durationSec = current.durationSec;
  const elapsedSec =
    rawElapsed === null
      ? null
      : durationSec !== undefined
        ? Math.min(rawElapsed, durationSec)
        : rawElapsed;
  const percent =
    durationSec !== undefined && durationSec > 0 && elapsedSec !== null
      ? Math.min(100, (elapsedSec / durationSec) * 100)
      : 0;

  return (
    <div className="space-y-1" data-testid="sr-progress">
      <Progress
        value={percent}
        className={cn("h-1.5", durationSec === undefined && "opacity-40")}
        aria-label={t("songRequests.playback.progressAria")}
      />
      <div className="flex items-baseline justify-between text-meta text-tech text-muted-foreground">
        <span data-testid="sr-progress-elapsed">
          {elapsedSec === null ? "–:––" : formatClock(elapsedSec)}
        </span>
        <span>
          {durationSec !== undefined
            ? formatClock(durationSec)
            : t("songRequests.playback.durationUnknown")}
        </span>
      </div>
    </div>
  );
}

type MusicSourceState = "unpaired" | "disconnected" | "playing" | "ready";

/**
 * Status + 1-Klick-Einrichtung der OBS-Musikquelle (16.11.2026, Generalprobe):
 * Vorher stand bei fehlender Kopplung nur ein englischer Fehler — der nötige
 * Schritt (Route koppeln, URL in OBS eintragen) war nicht erkennbar.
 */
function MusicSourceChip({
  playing,
  waitingError,
}: {
  playing: boolean;
  waitingError: string | null;
}): React.JSX.Element {
  const { t } = useI18n();
  const pairings = useOverlayStore((s) => s.pairings);
  const gateway = useOverlayStore((s) => s.gateway);
  const [busy, setBusy] = React.useState(false);

  const pairing = pairings.find((p) => p.route === "music");
  const paired = pairing !== undefined && !isStalePairing(pairing, gateway);
  const state: MusicSourceState = !paired
    ? "unpaired"
    : waitingError !== null
      ? "disconnected"
      : playing
        ? "playing"
        : "ready";

  /** Gateway starten (falls aus) → Route koppeln → OBS-Daten kopieren. */
  async function setup(): Promise<void> {
    setBusy(true);
    try {
      const store = useOverlayStore.getState();
      if (!(store.gateway?.running ?? false)) {
        await store.start();
        if (!(useOverlayStore.getState().gateway?.running ?? false)) {
          throw new Error(
            useOverlayStore.getState().saveError ??
              t("songRequests.musicSource.errGateway"),
          );
        }
      }
      const fresh = await store.pair("music");
      if (fresh === null)
        throw new Error(
          useOverlayStore.getState().saveError ?? t("errors.generic"),
        );
      const ok = await copyToClipboard(musicObsBundle(fresh.url, t));
      toast[ok ? "success" : "warning"](
        ok ? t("songRequests.musicSource.setupDone") : t("common.copyFailed"),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function copyBundle(): Promise<void> {
    if (!pairing) return;
    const ok = await copyToClipboard(musicObsBundle(pairing.url, t));
    toast[ok ? "success" : "error"](
      ok ? t("overlays.routes.obsBundleCopied") : t("common.copyFailed"),
    );
  }

  const chip = (
    tone: "ok" | "warn" | "muted",
    label: string,
  ): React.JSX.Element => (
    <span
      data-testid="music-source-chip"
      data-state={state}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-meta",
        tone === "ok" && "border-success/40 bg-success/10 text-success-text",
        tone === "warn" && "border-warning/50 bg-warning/10 text-warning-text",
        tone === "muted" &&
          "border-border bg-secondary/40 text-muted-foreground",
      )}
    >
      <MonitorPlay aria-hidden="true" className="size-3" />
      {label}
    </span>
  );

  if (state === "unpaired") {
    return (
      <span className="flex flex-wrap items-center gap-1.5">
        {chip("warn", t("songRequests.musicSource.notPaired"))}
        <Button
          size="sm"
          variant="default"
          busy={busy}
          onClick={() => void setup()}
          data-testid="music-source-setup"
        >
          <Link2 aria-hidden="true" className="size-3.5" />
          {t("songRequests.musicSource.setup")}
        </Button>
      </span>
    );
  }
  if (state === "disconnected") {
    return (
      <span className="flex flex-wrap items-center gap-1.5">
        {chip("warn", t("songRequests.musicSource.notConnected"))}
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void copyBundle()}
        >
          {t("songRequests.musicSource.copyBundle")}
        </Button>
        <AppLink
          to="/overlays?route=music"
          className={cn(buttonVariants("ghost", "sm"))}
        >
          {t("songRequests.musicSource.guide")}
        </AppLink>
      </span>
    );
  }
  if (state === "playing")
    return chip("ok", t("songRequests.musicSource.playingInObs"));
  return chip("muted", t("songRequests.musicSource.ready"));
}

/** So lange bleibt die Bestätigung nach dem Hinzufügen oder Leeren stehen. */
const SUCCESS_VISIBLE_MS = 5000;

/** Plattform-Label des Freigabepuffers (pro Plattform getrennt, §3.5). */
function providerLabel(
  provider: SongRequest["provider"],
  t: Translate,
): string {
  return provider === "youtube"
    ? t("songRequests.approval.providers.youtube")
    : provider;
}

/**
 * Anzeigegrund einer Ablehnung. Ohne getippten Grund persistiert der Store das
 * Schema-Schlüsselwort „rejected" — hier wird es übersetzt, damit die Oberfläche
 * nie rohe Bestandswerte zeigt und der Bestand selbst sprachunabhängig bleibt
 * (sonst stünde eine deutsche Ablehnung im Englischem Recap).
 */
function rejectReasonText(reason: string | undefined, t: Translate): string {
  if (
    reason === undefined ||
    reason === "" ||
    reason === DEFAULT_SONGREQUEST_REJECT_REASON
  ) {
    return t("songRequests.approval.reasonDefault");
  }
  return reason;
}

function outcomeFeedback(
  result: ManualAddOutcome,
  t: Translate,
  maxQueue: number,
): Feedback {
  if (result.ok) {
    return {
      kind: "success",
      text:
        result.state === "awaiting_approval"
          ? t("songRequests.add.awaiting", { title: result.title })
          : t("songRequests.add.queued", { title: result.title }),
    };
  }
  const text =
    result.reason === "empty"
      ? t("songRequests.add.empty")
      : result.reason === "invalid-link"
        ? t("songRequests.add.invalid")
        : result.reason === "lookup-failed"
          ? t("songRequests.add.lookupFailed")
          : result.reason === "duplicate"
            ? t("songRequests.add.duplicate")
            : result.reason === "queue-full"
              ? t("songRequests.add.queueFull", { max: maxQueue })
              : t("songRequests.add.saveFailed");
  return { kind: "error", text };
}

export function SongRequestControls({
  widget,
}: DashboardWidgetComponentProps = {}): React.JSX.Element {
  const { t, lang } = useI18n();
  const listHeightClass = scrollListHeightClass(widget?.h);
  const queue = useSongRequestStore((s) => s.queue);
  const awaiting = useSongRequestStore((s) => s.awaiting);
  const rejected = useSongRequestStore((s) => s.rejected);
  const history = useSongRequestStore((s) => s.history);
  const current = useSongRequestStore((s) => s.current);
  const isPlaying = useSongRequestStore((s) => s.isPlaying);
  const volume = useSongRequestStore((s) => s.volume);
  const playerVolume = useSongRequestStore((s) => s.playerVolume);
  const policy = useSongRequestStore((s) => s.policy);
  const error = useSongRequestStore((s) => s.error);

  const load = useSongRequestStore((s) => s.load);
  const loadPolicy = useSongRequestStore((s) => s.loadPolicy);
  const play = useSongRequestStore((s) => s.play);
  const pause = useSongRequestStore((s) => s.pause);
  const skip = useSongRequestStore((s) => s.skip);
  const approve = useSongRequestStore((s) => s.approve);
  const reject = useSongRequestStore((s) => s.reject);
  const remove = useSongRequestStore((s) => s.remove);
  const clearQueue = useSongRequestStore((s) => s.clearQueue);
  const setVolume = useSongRequestStore((s) => s.setVolume);

  const [draft, setDraft] = React.useState("");
  const [adding, setAdding] = React.useState(false);
  const [feedback, setFeedback] = React.useState<Feedback | null>(null);
  const [rejectReason, setRejectReason] = React.useState("");
  const [confirmClear, setConfirmClear] = React.useState(false);
  const [musicMode, setMusicMode] = React.useState<"youtube" | "lastfm">(
    "youtube",
  );
  const [lastfmUser, setLastfmUser] = React.useState("");
  const [lastfmApiKey, setLastfmApiKey] = React.useState("");
  const [lastfmTrack, setLastfmTrack] = React.useState<{
    artist: string;
    name: string;
    nowPlaying: boolean;
  } | null>(null);
  const [lastfmError, setLastfmError] = React.useState<string | null>(null);
  const [lastfmBusy, setLastfmBusy] = React.useState(false);
  const shown: SongRequest | null = current ?? queue[0] ?? null;
  const activeMode: "youtube" | "lastfm" | "off" = policy.enabled ? musicMode : "off";

  const saveSongSetting = async (key: string, value: boolean | string): Promise<void> => {
    try {
      await settingsRepo.setMany([[key, value]]);
      await loadPolicy();
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  };

  const chooseMode = async (mode: "youtube" | "lastfm" | "off"): Promise<void> => {
    if (mode === "off") {
      await saveSongSetting("songrequests.enabled", false);
      return;
    }
    setMusicMode(mode);
    try {
      await settingsRepo.setMany([
        ["songrequests.musicMode", mode],
        ["songrequests.enabled", true],
      ]);
      await loadPolicy();
      if (mode === "lastfm" && lastfmUser && lastfmApiKey) void refreshLastfm(lastfmUser, lastfmApiKey);
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  };

  const refreshLastfm = React.useCallback(
    async (user: string, apiKey: string) => {
      if (!user.trim() || !apiKey.trim()) return;
      setLastfmBusy(true);
      setLastfmError(null);
      try {
        const url = `https://ws.audioscrobbler.com/2.0/?method=user.getrecenttracks&user=${encodeURIComponent(user.trim())}&api_key=${encodeURIComponent(apiKey.trim())}&format=json&limit=1`;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as {
          recenttracks?: {
            track?: Array<{
              name?: string;
              artist?: { "#text"?: string };
              "@attr"?: { nowplaying?: string };
            }>;
          };
        };
        const first = json.recenttracks?.track?.[0];
        if (!first?.name) {
          setLastfmTrack(null);
        } else {
          setLastfmTrack({
            artist: first.artist?.["#text"] ?? "",
            name: first.name,
            nowPlaying: first["@attr"]?.nowplaying === "true",
          });
        }
      } catch (err) {
        setLastfmError(err instanceof Error ? err.message : String(err));
      } finally {
        setLastfmBusy(false);
      }
    },
    [],
  );

  React.useEffect(() => {
    void load();
    void loadPolicy();
    Promise.resolve(settingsRepo.getAll?.() ?? {})
      .then((all) => {
        if (!all || typeof all !== "object") return;
        const map = all as Record<string, unknown>;
        const mode =
          map["songrequests.musicMode"] === "lastfm" ? "lastfm" : "youtube";
        const user =
          typeof map["songrequests.lastfmUser"] === "string"
            ? map["songrequests.lastfmUser"]
            : "";
        const apiKey =
          typeof map["songrequests.lastfmApiKey"] === "string"
            ? map["songrequests.lastfmApiKey"]
            : "";
        setMusicMode(mode);
        setLastfmUser(user);
        setLastfmApiKey(apiKey);
        if (mode === "lastfm" && user && apiKey) {
          void refreshLastfm(user, apiKey);
        }
      })
      .catch(() => undefined);
  }, [load, loadPolicy, refreshLastfm]);

  // Zweistufig: „leeren" ist destructiv — ein Versehen soll die Queue nicht
  // still auflösen (§08: destructive Aktionen brauchen eine Bestätigung).
  React.useEffect(() => {
    if (!confirmClear) return;
    const timer = setTimeout(() => setConfirmClear(false), 5000);
    return () => clearTimeout(timer);
  }, [confirmClear]);

  // Eine Erfolgsmeldung ist nur die kurze Bestätigung; danach stünde sie über dem laufenden Titel und sähe wie
  // dessen Zustand aus. Fehler bleiben stehen, bis eine neue Meldung sie ablöst.
  React.useEffect(() => {
    if (feedback?.kind !== "success") return;
    const timer = setTimeout(() => setFeedback(null), SUCCESS_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [feedback]);

  const openCount = queue.length + awaiting.length;

  const submitDraft = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (adding) return;
    setAdding(true);
    const result = await addSongRequestManually(draft);
    setFeedback(outcomeFeedback(result, t, policy.maxQueueLength));
    if (result.ok) setDraft("");
    setAdding(false);
  };

  const onClear = async (): Promise<void> => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    const removed = await clearQueue();
    // 0 = nichts zu leeren (kein Fehler) — dann bleibt die Meldung weg.
    setFeedback(
      removed > 0
        ? {
            kind: "success",
            text: t("songRequests.queue.removed", { count: removed }),
          }
        : null,
    );
  };

  const approvalGroups = React.useMemo(() => {
    const groups = new Map<SongRequest["provider"], SongRequest[]>();
    for (const sr of awaiting) {
      const list = groups.get(sr.provider);
      if (list) list.push(sr);
      else groups.set(sr.provider, [sr]);
    }
    return [...groups.entries()];
  }, [awaiting]);

  return (
    <Card className="dashboard-widget-card">
      <CardHeader className="flex flex-row items-baseline justify-between gap-2">
        <CardTitle>
          {t("dashboard.widgets.song-queue")}
        </CardTitle>
        <div className="flex items-center gap-1.5">
          <span className="inline-flex size-8 items-center justify-center rounded-full bg-card" aria-hidden="true">
            <Youtube className="size-4 text-[var(--brand-youtube)]" />
          </span>
          <span className="inline-flex size-8 items-center justify-center rounded-full bg-card text-meta font-bold text-[var(--brand-youtube)]" aria-hidden="true">
            as
          </span>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? (
          <Alert
            variant="destructive"
            onRetry={() =>
              void (current && isPlaybackError(error) ? play() : load())
            }
            retryLabel={t("common.retry")}
          >
            <span className="whitespace-pre-line">{musicErrorText(error, policy.playbackTarget, t)}</span>
          </Alert>
        ) : null}
        {feedback ? (
          <Alert
            variant={feedback.kind === "success" ? "success" : "destructive"}
          >
            {feedback.text}
          </Alert>
        ) : null}

        <div className="sr-mode grid grid-cols-3 gap-1 rounded-xl bg-[var(--tint-f)] p-1" role="group" aria-label={t("songRequests.mode.label")}>
          {(["youtube", "lastfm", "off"] as const).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={activeMode === key}
              onClick={() => void chooseMode(key)}
              className={cn(
                "truncate rounded-lg px-1 py-1.5 text-meta font-semibold transition-colors",
                activeMode === key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-card",
              )}
            >
              {t(`songRequests.mode.${key}`)}
            </button>
          ))}
        </div>
        <div className="space-y-4">
            {musicMode === "lastfm" ? (
              <section
                className="space-y-1.5 rounded-xl border border-border bg-muted/40 p-2.5"
                aria-labelledby="sr-lastfm"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 id="sr-lastfm" className="text-label font-medium">
                    {t("songRequests.lastfm.title")}
                  </h3>
                  <Button
                    variant="ghost"
                    size="sm"
                    busy={lastfmBusy}
                    disabled={!lastfmUser.trim() || !lastfmApiKey.trim()}
                    onClick={() => void refreshLastfm(lastfmUser, lastfmApiKey)}
                    aria-label={t("common.retry")}
                  >
                    <RefreshCw aria-hidden="true" className="size-3.5" />
                  </Button>
                </div>
                {!lastfmUser.trim() || !lastfmApiKey.trim() ? (
                  <p className="text-meta text-muted-foreground">
                    {t("songRequests.lastfm.unconfigured")}{" "}
                    <AppLink
                      to="/settings/songRequests"
                      className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
                    >
                      {t("settings.sections.songRequests")}
                    </AppLink>
                  </p>
                ) : lastfmError ? (
                  <p className="text-meta text-destructive-text">
                    {lastfmError}
                  </p>
                ) : lastfmTrack ? (
                  <p className="truncate text-caption">
                    <span className="font-medium">
                      {lastfmTrack.artist ? `${lastfmTrack.artist} — ` : ""}
                      {lastfmTrack.name}
                    </span>
                    {lastfmTrack.nowPlaying ? (
                      <span className="ml-2 text-meta text-muted-foreground">
                        ({t("songRequests.lastfm.nowPlaying")})
                      </span>
                    ) : null}
                  </p>
                ) : (
                  <p className="text-meta text-muted-foreground">
                    {t("songRequests.lastfm.empty")}
                  </p>
                )}
              </section>
            ) : null}

            {/* ── Wiedergabe (Prototyp: eine Karte, auch im Leerlauf) ─────── */}
            {musicMode === "youtube" || !policy.enabled ? (
            <section className="sr-now space-y-3" aria-labelledby="sr-playback" data-testid="sr-player">
              <div className="flex items-center justify-between gap-2">
                <h3 id="sr-playback" className="sr-label">
                  {t("songRequests.nowLabel")}
                </h3>
                <span className="inline-flex items-center gap-1.5 text-meta text-muted-foreground">
                  {t("songRequests.waitlist", { open: openCount, max: policy.maxQueueLength })}
                  <AppLink
                    to="/settings/songRequests"
                    aria-label={t("settings.sections.songRequests")}
                    title={t("settings.sections.songRequests")}
                    className="inline-flex size-7 items-center justify-center rounded-md border border-[var(--tint-b)] bg-[var(--tint-s)] text-[var(--tint-i)]"
                  >
                    <Settings aria-hidden="true" className="size-3.5" />
                  </AppLink>
                </span>
              </div>
              {policy.playbackTarget === "obs" ? (
                <MusicSourceChip
                  playing={current !== null && isPlaying && error === null}
                  waitingError={
                    error !== null &&
                    (error.includes("not paired") ||
                      error.includes("not connected") ||
                      error.includes("not reachable") ||
                      error.includes("gateway"))
                      ? error
                      : null
                  }
                />
              ) : null}
              {shown ? (
                <>
                  <p className="line-clamp-2 text-body font-semibold leading-snug" title={shown.title}>
                    <Music2 aria-hidden="true" className="mr-1 inline size-4 text-[var(--tint-i)]" />
                    {shown.title}
                  </p>
                  <p className="truncate text-meta text-muted-foreground">
                    {t("songRequests.requestedByLabel")}{" "}
                    <span className="font-medium text-[var(--tint-i)]">
                      {isManualRequest(shown) ? t("songRequests.playback.manual") : shown.requestedBy.displayName}
                    </span>
                  </p>
                </>
              ) : (
                <p className="text-caption text-muted-foreground">{t("songRequests.playback.idle")}</p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  disabled={shown === null}
                  onClick={() => (current && isPlaying ? pause() : void play())}
                  aria-label={current && isPlaying ? t("songRequests.playback.pause") : t("songRequests.playback.play")}
                >
                  {current && isPlaying ? (
                    <Pause aria-hidden="true" className="size-4" />
                  ) : (
                    <Play aria-hidden="true" className="size-4" />
                  )}
                  {current && isPlaying ? t("songRequests.playback.pause") : t("songRequests.playback.play")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={current === null}
                  onClick={() => void skip()}
                  aria-label={t("songRequests.playback.skip")}
                >
                  <SkipForward aria-hidden="true" className="size-4" />
                  {t("songRequests.playback.skipShort")}
                </Button>
                <span
                  className="ml-auto inline-flex min-w-24 flex-1 items-center gap-1.5"
                  title={t(
                    policy.playbackTarget === "obs"
                      ? "songRequests.playback.volumeHintObs"
                      : "songRequests.playback.volumeHintApp",
                  )}
                >
                  <Volume2 aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  <input
                    id="sr-volume"
                    type="range"
                    min={SONGREQUEST_VOLUME_MIN}
                    max={SONGREQUEST_VOLUME_MAX}
                    step={1}
                    value={volume}
                    onChange={(e) => void setVolume(Number(e.target.value))}
                    className="min-w-0 flex-1 accent-primary"
                    aria-label={t("songRequests.playback.volume", { volume })}
                    aria-valuetext={t("songRequests.playback.volumeValue", { volume })}
                  />
                </span>
                {current ? (
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-8 shrink-0 text-destructive-text"
                    onClick={() => void remove(current.id)}
                    aria-label={t("songRequests.playback.remove")}
                    title={t("songRequests.playback.remove")}
                  >
                    <X aria-hidden="true" className="size-4" />
                  </Button>
                ) : null}
              </div>
              {current ? <PlaybackProgress current={current} /> : null}
              {playerVolume !== null && playerVolume !== volume ? (
                <p className="text-meta text-muted-foreground">
                  {t("songRequests.playback.volumeActual", { volume: playerVolume })}
                </p>
              ) : null}
              <div
                data-song-video-slot={current && policy.playbackTarget === "app" ? "" : undefined}
                className="relative h-32 w-full overflow-hidden rounded-xl bg-gradient-to-b from-[var(--tint-s)] to-background"
              >
                {shown ? (
                  <img
                    alt=""
                    className="size-full object-cover"
                    src={`https://i.ytimg.com/vi/${encodeURIComponent(shown.videoId)}/hqdefault.jpg`}
                  />
                ) : (
                  <span className="absolute inset-0 flex items-center justify-center text-[var(--tint-i)]">
                    <Disc3 aria-hidden="true" className="size-8" />
                  </span>
                )}
              </div>
            </section>
            ) : null}

            {/* ── Manuell hinzufügen (Prototyp: Feld + Plus) ─────────────── */}
            <section aria-labelledby="sr-add">
              <h3 id="sr-add" className="sr-only">
                {t("songRequests.add.title")}
              </h3>
              <form className="flex items-center gap-2" onSubmit={(e) => void submitDraft(e)}>
                <label htmlFor="sr-add-input" className="sr-only">
                  {t("songRequests.add.title")}
                </label>
                <Input
                  id="sr-add-input"
                  className="min-w-0 flex-1"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={t("songRequests.add.placeholder")}
                  title={t("songRequests.add.hint")}
                  disabled={adding}
                />
                <Button
                  size="icon"
                  variant="outline"
                  type="submit"
                  busy={adding}
                  disabled={draft.trim() === ""}
                  aria-label={t("songRequests.add.submit")}
                  title={t("songRequests.add.submit")}
                >
                  <Plus aria-hidden="true" className="size-4" />
                </Button>
              </form>
            </section>

            {/* ── Freigabe ───────────────────────────────────────────────── */}
            <section className="space-y-2" aria-labelledby="sr-approval">
              <div className="flex items-start justify-between gap-3 rounded-xl border border-border/70 bg-[var(--tint-f)] p-3">
                <div className="min-w-0">
                  <h3 id="sr-approval" className="text-caption font-semibold">
                    {t("songRequests.approval.toggleTitle")}
                  </h3>
                  <p className="mt-1 text-meta text-muted-foreground">
                    {t("songRequests.approval.toggleHint")}
                  </p>
                </div>
                <Switch
                  checked={policy.approvalRequired}
                  onCheckedChange={(next) => void saveSongSetting("songrequests.approvalRequired", next)}
                  aria-labelledby="sr-approval"
                />
              </div>
              {awaiting.length > 0 ? (
                <div className="space-y-2 rounded-xl border border-warning/50 bg-warning/10 p-3">
                  <p className="text-meta font-semibold uppercase tracking-wide text-warning-text">
                    {t("songRequests.approval.pendingTitle", { count: awaiting.length })}
                  </p>
                  <div className="space-y-2">
                    {approvalGroups.map(([provider, items]) => (
                      <div key={provider} className="space-y-1">
                        <p className="text-meta text-muted-foreground">
                          {providerLabel(provider, t)} ·{" "}
                          {t("songRequests.queue.count", { count: items.length })}
                        </p>
                        <ul className={cn("space-y-1 overflow-y-auto pr-1", listHeightClass)}>
                          {items.map((sr) => (
                            <li
                              key={sr.id}
                              className="flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-card px-3 py-2"
                            >
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-caption font-medium" title={sr.title}>
                                  {sr.title}
                                </p>
                                <p className="truncate text-meta text-muted-foreground">
                                  {isManualRequest(sr) ? t("songRequests.playback.manual") : t("songRequests.fromBy", { name: sr.requestedBy.displayName })}
                                </p>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => void approve(sr.id)}
                                  aria-label={t("songRequests.approval.approve")}
                                >
                                  <Check aria-hidden="true" className="size-4" />
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="text-destructive-text"
                                  onClick={() => void reject(sr.id, rejectReason)}
                                  aria-label={t("songRequests.approval.reject")}
                                >
                                  <X aria-hidden="true" className="size-4" />
                                </Button>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                    <Field>
                      <FieldLabel htmlFor="sr-reject-reason">
                        {t("songRequests.approval.reasonLabel")}
                      </FieldLabel>
                      <Input
                        id="sr-reject-reason"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder={t("songRequests.approval.reasonPlaceholder")}
                      />
                      <FieldHint>{t("songRequests.approval.reasonHint")}</FieldHint>
                    </Field>
                  </div>
                </div>
              ) : null}
            </section>

            {/* ── Warteschlange ──────────────────────────────────────────── */}
            <section className="space-y-2" aria-labelledby="sr-queue">
              <div className="flex items-baseline justify-between gap-2">
                <h3 id="sr-queue" className="sr-label">
                  {t("songRequests.queue.nextTitle")}
                </h3>
                <Button
                  size="sm"
                  variant={confirmClear ? "destructive" : "ghost"}
                  onClick={() => void onClear()}
                  disabled={openCount === 0}
                >
                  <Trash2 aria-hidden="true" className="size-4" />
                  {confirmClear
                    ? t("songRequests.queue.clearConfirm")
                    : t("songRequests.queue.clear")}
                </Button>
              </div>
              {queue.length === 0 ? (
                <EmptyState
                  icon={ListMusic}
                  title={t("songRequests.queue.empty")}
                  compact
                />
              ) : (
                <ul
                  className={cn(
                    "space-y-1 overflow-y-auto pr-1",
                    listHeightClass,
                  )}
                >
                  {queue.map((sr, index) => (
                    <li
                      key={sr.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-[var(--tint-f)] px-3 py-2"
                    >
                      <span
                        aria-hidden="true"
                        className="sr-only"
                      >
                        {index + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p
                          className="truncate text-caption font-medium"
                          title={sr.title}
                        >
                          {index + 1}. {sr.title}
                        </p>
                        <p className="truncate text-meta text-muted-foreground">
                          {isManualRequest(sr) ? t("songRequests.playback.manual") : t("songRequests.fromBy", { name: sr.requestedBy.displayName })}
                          {sr.durationSec !== undefined
                            ? ` · ${formatDuration(sr.durationSec * 1000, lang)}`
                            : ""}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="shrink-0 text-destructive-text"
                        onClick={() => void remove(sr.id)}
                        aria-label={t("songRequests.queue.remove", {
                          title: sr.title,
                        })}
                      >
                        <Trash2 aria-hidden="true" className="size-4" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <details className="rounded-xl border border-border/70 bg-[var(--tint-f)] px-3 py-2">
              <summary className="cursor-pointer text-caption font-semibold">
                {t("songRequests.historyToggle")}
              </summary>
              <div className="mt-2 space-y-3">
            {/* ── Zuletzt abgelehnt (Grund bleibt nachvollziehbar) ───────── */}
            <section className="space-y-1" aria-labelledby="sr-history">
              <h3 id="sr-history" className="text-label font-medium">
                {t("songRequests.history.title")}
              </h3>
              <ul className="space-y-1">
                {history.map((song) => (
                  <li
                    key={song.id}
                    className="flex items-center gap-2 text-caption"
                  >
                    {song.state === "played" ? (
                      <Check aria-hidden="true" className="size-4 shrink-0" />
                    ) : null}
                    <span
                      className="min-w-0 flex-1 truncate"
                      title={song.title}
                    >
                      {song.title}
                    </span>
                    <Badge variant="outline">
                      {t(`songRequests.history.${song.state}`)}
                    </Badge>
                  </li>
                ))}
              </ul>
            </section>
            <section className="space-y-1" aria-labelledby="sr-rejected">
              <h3 id="sr-rejected" className="text-label font-medium">
                {t("songRequests.rejected.title")}
              </h3>
              {rejected.length === 0 ? (
                <p className="text-meta text-muted-foreground">
                  {t("songRequests.rejected.empty")}
                </p>
              ) : (
                <ul
                  className={cn(
                    "space-y-1 overflow-y-auto pr-1",
                    listHeightClass,
                  )}
                >
                  {rejected.map((sr) => (
                    <li
                      key={sr.id}
                      className="rounded-xl border border-border px-2 py-1"
                    >
                      <p className="truncate text-caption" title={sr.title}>
                        {sr.title}
                      </p>
                      <p className="truncate text-meta text-muted-foreground">
                        {t("songRequests.rejected.reason", {
                          reason: rejectReasonText(sr.errorReason, t),
                        })}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
              </div>
            </details>
        </div>
      </CardContent>
    </Card>
  );
}
