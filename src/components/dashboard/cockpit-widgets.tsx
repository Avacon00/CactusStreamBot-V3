import * as React from "react";
import { Link } from "react-router";
import {
  Activity,
  BellRing,
  Coins,
  Disc3,
  Gift,
  Heart,
  Sparkles,
  Square,
  Users,
} from "lucide-react";
import type { SessionRecapEvent, Sound } from "@cactus/contracts";
import { REMOTE_ROUTE } from "@cactus/contracts";
import { formatNumber } from "@cactus/core";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { formatSoundDuration } from "@/lib/format-sound-duration";
import {
  eventsRepo,
  type RecentActivity,
} from "@/services/database/repositories/events";
import { gatewayService, isStalePairing } from "@/services/gateway";
import { soundboardService } from "@/services/soundboard";
import { useOverlayStore } from "@/stores/useOverlayStore";
import { useSoundsStore } from "@/stores/useSoundsStore";
import {
  scrollListHeightClass,
  type DashboardWidgetComponentProps,
} from "./widget-height";

function describeActivity(
  event: SessionRecapEvent,
  { t, lang }: ReturnType<typeof useI18n>,
): string {
  const name =
    "displayName" in event && event.displayName.trim()
      ? event.displayName
      : t("dashboard.activity.viewer");
  switch (event.kind) {
    case "follow":
    case "sub":
    case "resub":
      return t(`dashboard.activity.events.${event.kind}`, { name });
    case "giftsub":
      return t("dashboard.activity.events.giftsub", {
        name,
        count: formatNumber(event.count, lang),
      });
    case "raid":
      return t("dashboard.activity.events.raid", {
        name,
        count: formatNumber(event.viewers, lang),
      });
    case "bits":
      return t("dashboard.activity.events.bits", {
        name,
        count: formatNumber(event.amount, lang),
      });
    case "reward-redemption":
      return t("dashboard.activity.events.reward-redemption", {
        title: event.rewardTitle || t("dashboard.activity.reward"),
      });
    case "song-played":
      return t("dashboard.activity.events.song-played", { title: event.title });
    case "poll-created":
    case "giveaway-drawn":
      return t(`dashboard.activity.events.${event.kind}`);
    default:
      return t("dashboard.activity.event");
  }
}

/** „vor 4 Min" / „4 min ago" — grob, für die Aktivitätsliste. */
function formatRelativeTime(atMs: number, lang: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - atMs) / 60_000));
  const rtf = new Intl.RelativeTimeFormat(lang, {
    numeric: "always",
    style: "short",
  });
  if (minutes < 60) return rtf.format(-Math.max(1, minutes), "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 48) return rtf.format(-hours, "hour");
  return rtf.format(-Math.round(hours / 24), "day");
}

/** Beschreibungstext mit fett gesetztem Namen (Prototyp: „stillwasser folgt dir jetzt"). */
function renderActivityText(
  event: SessionRecapEvent,
  language: ReturnType<typeof useI18n>,
): React.ReactNode {
  const text = describeActivity(event, language);
  const name = "displayName" in event ? event.displayName.trim() : "";
  if (name && text.startsWith(name)) {
    return (
      <>
        <strong className="font-semibold">{name}</strong>
        {text.slice(name.length)}
      </>
    );
  }
  return text;
}

type ActivityFilter = "all" | "support" | "rewardsRaids" | "communityMusic";

function matchesActivityFilter(
  kind: SessionRecapEvent["kind"],
  filter: ActivityFilter,
): boolean {
  if (filter === "all") return true;
  if (filter === "support")
    return (
      kind === "sub" ||
      kind === "resub" ||
      kind === "giftsub" ||
      kind === "bits"
    );
  if (filter === "rewardsRaids")
    return kind === "follow" || kind === "raid" || kind === "reward-redemption";
  return (
    kind === "song-played" ||
    kind === "poll-created" ||
    kind === "giveaway-drawn"
  );
}

function replayAlertKind(
  kind: SessionRecapEvent["kind"],
): "follow" | "sub" | "bits" | null {
  switch (kind) {
    case "follow":
      return "follow";
    case "sub":
    case "resub":
    case "giftsub":
      return "sub";
    case "bits":
      return "bits";
    default:
      return null;
  }
}

function activityAccent(kind: SessionRecapEvent["kind"]): {
  Icon: React.ComponentType<{ className?: string }>;
  badgeClass: string;
} {
  switch (kind) {
    case "follow":
      return {
        Icon: Heart,
        badgeClass:
          "bg-destructive/15 text-destructive-text border-destructive/30",
      };
    case "sub":
    case "resub":
    case "giftsub":
      return {
        Icon: Sparkles,
        badgeClass: "bg-warning/15 text-warning-text border-warning/30",
      };
    case "raid":
      return {
        Icon: Users,
        badgeClass: "bg-chart-4/15 text-chart-4-text border-chart-4/30",
      };
    case "bits":
      return {
        Icon: Coins,
        badgeClass: "bg-warning/15 text-warning-text border-warning/30",
      };
    case "reward-redemption":
      return {
        Icon: Gift,
        badgeClass: "bg-success/15 text-success-text border-success/30",
      };
    case "song-played":
      return {
        Icon: Disc3,
        badgeClass: "bg-chart-2/15 text-foreground border-chart-2/30",
      };
    default:
      return {
        Icon: Activity,
        badgeClass: "bg-secondary text-muted-foreground border-border",
      };
  }
}

export function ActivityFeedWidget({
  widget,
}: DashboardWidgetComponentProps = {}): React.JSX.Element {
  const language = useI18n();
  const { t, lang } = language;
  const gateway = useOverlayStore((s) => s.gateway);
  const pairings = useOverlayStore((s) => s.pairings);
  const alertsPaired = Boolean(
    gateway?.running &&
    pairings.some(
      (pairing) =>
        pairing &&
        (pairing.route === "alerts" || pairing.route === REMOTE_ROUTE) &&
        !isStalePairing(pairing, gateway),
    ),
  );
  const [entries, setEntries] = React.useState<RecentActivity[] | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);
  const [filter, setFilter] = React.useState<ActivityFilter>("all");
  const [replayingId, setReplayingId] = React.useState<number | null>(null);
  const retry = React.useRef<() => void>(() => undefined);

  React.useEffect(() => {
    let disposed = false;
    let reading = false;
    let refreshPending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function schedule(): void {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void read();
      }, 250);
    }

    async function read(): Promise<void> {
      if (disposed) return;
      if (reading) {
        refreshPending = true;
        return;
      }
      reading = true;
      setLoading(true);
      try {
        const recent = await eventsRepo.listRecentActivity();
        if (disposed) return;
        setEntries(recent);
        setFailed(false);
      } catch {
        if (!disposed) setFailed(true);
      } finally {
        reading = false;
        if (!disposed) {
          setLoading(false);
          if (refreshPending) {
            refreshPending = false;
            schedule();
          }
        }
      }
    }

    const unsubscribe = eventsRepo.subscribeRecentActivity(schedule);
    retry.current = () => {
      void read();
    };
    void read();
    return () => {
      disposed = true;
      clearTimeout(timer);
      unsubscribe();
    };
  }, []);

  const visibleEntries = React.useMemo(
    () =>
      entries
        ? entries.filter((entry) =>
            matchesActivityFilter(entry.event.kind, filter),
          )
        : [],
    [entries, filter],
  );

  async function handleReplayAlert(
    id: number,
    kind: "follow" | "sub" | "bits",
  ): Promise<void> {
    if (replayingId !== null) return;
    setReplayingId(id);
    try {
      await gatewayService.sendTestAlert(kind);
      toast.success(t("dashboard.activity.replaySent"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setReplayingId(null);
    }
  }

  return (
    <Card className="dashboard-widget-card">
      <CardHeader>
        <CardTitle>
          {t("dashboard.widgets.activity-feed")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {failed ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <p className="text-caption text-destructive-text">
              {t("dashboard.activity.loadFailed")}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              busy={loading}
              onClick={() => retry.current()}
            >
              {t("common.retry")}
            </Button>
          </div>
        ) : entries === null ? (
          <p role="status" className="text-caption text-muted-foreground">
            {t("common.loading")}
          </p>
        ) : entries.length === 0 ? (
          <p className="text-caption text-muted-foreground">
            {t("dashboard.activity.empty")}
          </p>
        ) : null}
        {entries?.length ? (
          <>
            <div
              className="flex flex-wrap gap-1"
              role="group"
              aria-label={t("dashboard.activity.filterAria")}
            >
              {(
                ["all", "support", "rewardsRaids", "communityMusic"] as const
              ).map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={filter === key}
                  onClick={() => setFilter(key)}
                  className={cn(
                    "rounded-md border px-2 py-0.5 text-meta transition-colors",
                    filter === key
                      ? "border-primary/40 bg-primary/10 font-medium text-foreground"
                      : "border-border bg-secondary/30 text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t(`dashboard.activity.filters.${key}`)}
                </button>
              ))}
            </div>
            {visibleEntries.length === 0 ? (
              <p className="text-caption text-muted-foreground">
                {t("dashboard.activity.filterEmpty")}
              </p>
            ) : (
              <ul
                className={cn(
                  "space-y-1.5 overflow-y-auto pr-1",
                  scrollListHeightClass(widget?.h),
                )}
                tabIndex={0}
                aria-label={t("dashboard.widgets.activity-feed")}
              >
                {visibleEntries.map(({ id, event }) => {
                  const { Icon } = activityAccent(event.kind);
                  const replayKind = alertsPaired
                    ? replayAlertKind(event.kind)
                    : null;
                  return (
                    <li key={id} className="flex items-center gap-2.5 py-1">
                      <span
                        className="tint-grau inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--tint-f)] text-[var(--tint-i)]"
                        aria-hidden="true"
                      >
                        <Icon className="size-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-[length:13.5px] font-normal leading-snug">
                          {renderActivityText(event, language)}
                        </p>
                        <p className="text-xs font-medium text-muted-foreground">
                          {t(`dashboard.activity.kinds.${event.kind}`)}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {replayKind !== null ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-7"
                            busy={replayingId === id}
                            disabled={replayingId !== null}
                            aria-label={t("dashboard.activity.replayAlert")}
                            title={t("dashboard.activity.replayAlert")}
                            onClick={() =>
                              void handleReplayAlert(id, replayKind)
                            }
                          >
                            <BellRing aria-hidden="true" className="size-3.5" />
                          </Button>
                        ) : null}
                        <time
                          dateTime={new Date(event.atMs).toISOString()}
                          className="text-xs text-muted-foreground tabular-nums"
                        >
                          {formatRelativeTime(event.atMs, lang)}
                        </time>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

type PlaybackState = "loading" | "playing" | "failed";

/** Gesamtlautstärke des Soundboards (Prototyp: „Lautstärke … %“ am Kartenende). */
function SoundboardVolume(): React.JSX.Element {
  const { t } = useI18n();
  const [volume, setVolume] = React.useState<number | null>(null);
  React.useEffect(() => {
    let cancelled = false;
    void soundboardService.getMasterVolume().then((v) => {
      if (!cancelled) setVolume(v);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const percent = Math.round((volume ?? 1) * 100);
  return (
    <div className="flex items-center gap-3">
      <label htmlFor="sb-master-volume" className="text-caption font-semibold">
        {t("dashboard.soundboard.volume")}
      </label>
      <input
        id="sb-master-volume"
        type="range"
        min={0}
        max={100}
        step={1}
        value={percent}
        disabled={volume === null}
        onChange={(e) => {
          const next = Number(e.target.value) / 100;
          setVolume(next);
          void soundboardService.setMasterVolume(next);
        }}
        className="min-w-0 flex-1 accent-primary"
        aria-valuetext={`${percent} %`}
      />
      <span className="w-10 text-right font-mono text-meta text-muted-foreground">{percent} %</span>
    </div>
  );
}

export function SoundboardQuickWidget({
  widget,
}: DashboardWidgetComponentProps = {}): React.JSX.Element {
  const { t, lang } = useI18n();
  const items = useSoundsStore((state) => state.items);
  const loading = useSoundsStore((state) => state.loading);
  const loadError = useSoundsStore((state) => state.error);
  const load = useSoundsStore((state) => state.load);
  const ensureDurations = useSoundsStore((state) => state.ensureDurations);
  // Fehlende Pad-Dauern einmalig aus den Dateien nachtragen (bestehende Sounds vor Migration 5).
  const missingDurations = items.some((sound) => sound.durationMs === undefined);
  React.useEffect(() => {
    if (missingDurations) void ensureDurations();
  }, [missingDurations, ensureDurations]);
  const [playback, setPlayback] = React.useState<Record<string, PlaybackState>>(
    {},
  );
  const [search, setSearch] = React.useState("");
  const active = React.useRef(new Set<string>());

  const sounds = React.useMemo(() => {
    const collator = new Intl.Collator(lang, { numeric: true });
    return items
      .filter((sound) => sound.enabled)
      .sort((a, b) => collator.compare(a.name, b.name));
  }, [items, lang]);

  const showSearch = sounds.length > 6;
  const filteredSounds = React.useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query || !showSearch) return sounds;
    return sounds.filter((sound) => sound.name.toLowerCase().includes(query));
  }, [sounds, search, showSearch]);

  async function play(sound: Sound): Promise<void> {
    if (active.current.has(sound.id)) return;
    active.current.add(sound.id);
    setPlayback((previous) => ({ ...previous, [sound.id]: "loading" }));
    let failed = false;
    try {
      await soundboardService.play(sound, () =>
        setPlayback((previous) => ({ ...previous, [sound.id]: "playing" })),
      );
    } catch {
      failed = true;
    } finally {
      active.current.delete(sound.id);
      setPlayback((previous) => {
        const next = { ...previous };
        if (failed) next[sound.id] = "failed";
        else delete next[sound.id];
        return next;
      });
    }
  }

  return (
    <Card className="dashboard-widget-card">
      <CardHeader>
        <CardTitle>
          {t("dashboard.widgets.soundboard-quick")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {loadError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <p className="text-caption text-destructive-text">
              {t("dashboard.soundboard.loadFailed")}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              busy={loading}
              onClick={() => void load()}
            >
              {t("common.retry")}
            </Button>
          </div>
        ) : loading && !sounds.length ? (
          <p role="status" className="text-caption text-muted-foreground">
            {t("common.loading")}
          </p>
        ) : !sounds.length ? (
          <p className="text-caption text-muted-foreground">
            {t("dashboard.soundboard.empty")}
          </p>
        ) : null}
        {showSearch ? (
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("dashboard.soundboard.searchPlaceholder")}
            aria-label={t("dashboard.soundboard.searchPlaceholder")}
            className="h-8 text-caption"
          />
        ) : null}
        {sounds.length && filteredSounds.length === 0 ? (
          <p className="text-caption text-muted-foreground">
            {t("dashboard.soundboard.searchEmpty")}
          </p>
        ) : null}
        {filteredSounds.length ? (
          <ul
            className={cn(
              "grid grid-cols-1 gap-2 overflow-y-auto p-1",
              scrollListHeightClass(widget?.h),
            )}
          >
            {filteredSounds.map((sound) => {
              const status = playback[sound.id];
              const playing = status === "playing";
              return (
                <li key={sound.id}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={cn(
                      "sound-pad h-auto min-h-[54px] w-full flex-col items-start justify-center gap-0.5 whitespace-normal rounded-xl px-3 py-2 text-left text-[length:13.5px] font-semibold hover:bg-[var(--tint-f)] active:scale-100",
                      `tint-${["mint", "rosa", "blau", "gelb", "lila"][[...sound.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 0) % 5]}`,
                      playing && "shadow-none",
                    )}
                    busy={status === "loading"}
                    disabled={playing}
                    onClick={() => void play(sound)}
                    aria-label={t("dashboard.soundboard.play", {
                      name: sound.name,
                    })}
                  >
                    <span className="min-w-0 break-words">{sound.name}</span>
                    {sound.durationMs !== undefined ? (
                      <span className="text-meta font-normal opacity-80">{formatSoundDuration(sound.durationMs, t)}</span>
                    ) : null}
                  </Button>
                  {playing ? (
                    <p
                      role="status"
                      className="mt-1 text-meta text-success-text"
                    >
                      {t("dashboard.soundboard.playing", { name: sound.name })}
                    </p>
                  ) : null}
                  {status === "failed" ? (
                    <p
                      role="alert"
                      className="mt-1 text-meta text-destructive-text"
                    >
                      {t("dashboard.soundboard.playFailed", {
                        name: sound.name,
                      })}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant={sounds.length ? "outline" : "ghost"}
            size="sm"
            onClick={() => soundboardService.stopAll()}
          >
            <Square aria-hidden="true" className="size-3.5" />
            {t("dashboard.soundboard.stop")}
          </Button>
          <Link
            to="/soundboard"
            className={buttonVariants(
              sounds.length ? "ghost" : "outline",
              "sm",
            )}
          >
            {t("dashboard.soundboard.open")}
          </Link>
        </div>
        <SoundboardVolume />
      </CardContent>
    </Card>
  );
}
