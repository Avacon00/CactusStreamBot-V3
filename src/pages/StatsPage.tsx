/**
 * Statistik: Streams, Zeitraum-Summen und Verlauf einzelner Streams — nur aus gespeicherten Daten.
 * Was nie gemessen wurde (Zuschauer älterer Streams, Chatnachrichten), steht als „keine Daten“, nicht als 0.
 */

import * as React from "react";
import { Link } from "react-router";
import { BarChart3 } from "lucide-react";
import { countStreamEvents, formatDuration, formatNumber, sumRange, type StreamSummary } from "@cactus/core";
import { PageHeader } from "@/components/layout/page-header";
import { ViewerCurve } from "@/components/stats/viewer-curve";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { EmptyState } from "@/components/ui/empty-state";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { statsRepo, type StreamDetail, type TopEarner } from "@/services/database/repositories/stats";

type Range = "7" | "30" | "all";
const DAY_MS = 86_400_000;
const RANGES: readonly Range[] = ["7", "30", "all"];

/** Reihenfolge der Ereignisarten in der Detailansicht. */
const KIND_ORDER = [
  "follow", "sub", "resub", "giftsub", "bits", "raid", "reward-redemption", "command-run",
  "tts-spoken", "song-played", "poll-created", "giveaway-drawn", "mod-action",
] as const;

function Tile({ label, value, note }: { label: string; value: string; note?: string }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-0.5 rounded-xl bg-card p-3 shadow-[0_0_0_1px_var(--border)]">
      <span className="text-xs font-semibold text-muted-foreground">{label}</span>
      <span className="font-display text-[length:22px] font-semibold leading-none">{value}</span>
      {note ? <span className="text-meta text-muted-foreground">{note}</span> : null}
    </div>
  );
}

export default function StatsPage(): React.JSX.Element {
  const { lang, t } = useI18n();
  const [streams, setStreams] = React.useState<StreamSummary[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [earners, setEarners] = React.useState<TopEarner[] | null>(null);
  const [earnersError, setEarnersError] = React.useState<string | null>(null);
  const [range, setRange] = React.useState<Range>("30");
  const [selected, setSelected] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<StreamDetail | null>(null);
  const [detailError, setDetailError] = React.useState<string | null>(null);
  const [attempt, retry] = React.useReducer((n: number) => n + 1, 0);

  React.useEffect(() => {
    let cancelled = false;
    setError(null);
    setEarnersError(null);
    void statsRepo
      .listStreams(null)
      .then((list) => {
        if (cancelled) return;
        setStreams(list);
        setSelected((current) => current ?? list[0]?.sessionId ?? null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    void statsRepo
      .topEarners(10)
      .then((list) => !cancelled && setEarners(list))
      .catch((err: unknown) => {
        if (!cancelled) setEarnersError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  React.useEffect(() => {
    if (selected === null) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailError(null);
    void statsRepo
      .getStream(selected)
      .then((d) => !cancelled && setDetail(d))
      .catch((err: unknown) => {
        if (!cancelled) setDetailError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [selected, attempt]);

  const dateTime = React.useMemo(() => new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" }), [lang]);
  const num = (n: number): string => formatNumber(n, lang);
  const dur = (ms: number): string => formatDuration(ms, lang);

  const totals = React.useMemo(() => {
    if (streams === null) return null;
    return sumRange(streams, range === "all" ? null : Date.now() - Number(range) * DAY_MS);
  }, [streams, range]);

  const counts = React.useMemo(() => (detail ? countStreamEvents(detail.events) : null), [detail]);

  return (
    <>
      <PageHeader title={t("stats.title")} subtitle={t("stats.subtitle")} />

      {error !== null ? (
        <Alert variant="destructive" onRetry={retry} retryLabel={t("common.retry")}>
          {t("errors.loadFailed")}: <span className="break-ids">{error}</span>
        </Alert>
      ) : null}

      {streams !== null && streams.length === 0 && error === null ? (
        <EmptyState icon={BarChart3} title={t("stats.empty.title")} description={t("stats.empty.body")} />
      ) : null}

      {streams !== null && streams.length > 0 && totals !== null ? (
        <div className="space-y-5">
          <CollapsibleSection
            id="stats-totals"
            tint="blau"
            title={t("stats.totals.title")}
            subtitle={t("stats.totals.subtitle")}
            headerAction={
              <div role="radiogroup" aria-label={t("stats.range.label")} className="flex gap-1.5">
                {RANGES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    role="radio"
                    aria-checked={range === r}
                    onClick={() => setRange(r)}
                    className={cn(
                      "min-h-8 rounded-full border px-3 text-caption font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      range === r ? "border-foreground/70 bg-card font-semibold" : "border-border bg-field hover:bg-sidebar-accent",
                    )}
                  >
                    {t(`stats.range.${r}`)}
                  </button>
                ))}
              </div>
            }
          >
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
              <Tile label={t("stats.totals.streams")} value={num(totals.streams)} />
              <Tile label={t("stats.totals.hours")} value={dur(totals.liveMs)} />
              <Tile label={t("stats.totals.follows")} value={num(totals.follows)} />
              <Tile label={t("stats.totals.subs")} value={num(totals.subs)} />
              <Tile label={t("stats.totals.bits")} value={num(totals.bits)} />
              <Tile label={t("stats.totals.raids")} value={num(totals.raids)} />
              <Tile
                label={t("stats.totals.peak")}
                value={totals.peakViewers === null ? "–" : num(totals.peakViewers)}
                note={totals.peakViewers === null ? t("stats.noViewerData") : undefined}
              />
            </div>
            <p className="mt-3 text-meta text-muted-foreground">
              {t("stats.retention")} <Link className="underline" to="/settings/security">{t("stats.retentionLink")}</Link>
            </p>
          </CollapsibleSection>

          <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
            <CollapsibleSection id="stats-streams" tint="gelb" title={t("stats.streams.title")} subtitle={t("stats.streams.subtitle")}>
              <ul className="space-y-2" aria-label={t("stats.streams.title")}>
                {streams.map((s) => (
                  <li key={s.sessionId}>
                    <button
                      type="button"
                      aria-pressed={selected === s.sessionId}
                      onClick={() => setSelected(s.sessionId)}
                      className={cn(
                        "flex w-full flex-col gap-1 rounded-xl border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        selected === s.sessionId ? "border-foreground/70 bg-card" : "border-border bg-background hover:bg-sidebar-accent",
                      )}
                    >
                      <span className="flex flex-wrap items-center gap-2 font-display text-[length:14px] font-semibold">
                        {dateTime.format(s.startedAtMs)}
                        {s.running ? <Badge variant="info">{t("stats.running")}</Badge> : null}
                      </span>
                      <span className="text-caption text-muted-foreground">
                        {dur(s.durationMs)} · {t("stats.streams.peak")}: {s.viewers ? num(s.viewers.peak) : t("stats.noData")} · {t(s.follows === 1 ? "stats.streams.followsOne" : "stats.streams.follows", { count: num(s.follows) })} · {t(s.subs === 1 ? "stats.streams.subsOne" : "stats.streams.subs", { count: num(s.subs) })} · {t("stats.streams.bits", { count: num(s.bits) })}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </CollapsibleSection>

            <CollapsibleSection id="stats-detail" tint="lila" title={t("stats.detail.title")} subtitle={detail ? dateTime.format(detail.summary.startedAtMs) : undefined}>
              {detailError !== null ? (
                <Alert variant="destructive" onRetry={retry} retryLabel={t("common.retry")}>
                  {t("errors.loadFailed")}: <span className="break-ids">{detailError}</span>
                </Alert>
              ) : detail === null || counts === null ? (
                <p className="text-caption text-muted-foreground">{t("stats.detail.none")}</p>
              ) : (
                <div className="space-y-5">
                  <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                    <Tile label={t("stats.detail.duration")} value={dur(detail.summary.durationMs)} />
                    <Tile label={t("stats.detail.peak")} value={detail.summary.viewers ? num(detail.summary.viewers.peak) : "–"} />
                    <Tile label={t("stats.detail.average")} value={detail.summary.viewers ? num(Math.round(detail.summary.viewers.average)) : "–"} />
                  </div>

                  <section aria-labelledby="stats-curve-title">
                    <h3 id="stats-curve-title" className="mb-1 font-display text-[length:14px] font-semibold">{t("stats.curve.title")}</h3>
                    {detail.summary.viewers && detail.curve.length > 0 ? (
                      <ViewerCurve points={detail.curve} peak={detail.summary.viewers.peak} average={detail.summary.viewers.average} />
                    ) : (
                      <p className="text-caption text-muted-foreground">{t("stats.curve.none")}</p>
                    )}
                  </section>

                  <section aria-labelledby="stats-events-title">
                    <h3 id="stats-events-title" className="mb-1 font-display text-[length:14px] font-semibold">{t("stats.events.title")}</h3>
                    {Object.keys(counts.byKind).length === 0 ? (
                      <p className="text-caption text-muted-foreground">{t("stats.events.none")}</p>
                    ) : (
                      <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
                        {KIND_ORDER.filter((k) => (counts.byKind[k] ?? 0) > 0).map((k) => (
                          <div key={k} className="flex justify-between gap-3 border-b border-border/60 py-1 text-sm">
                            <dt>{t(`stats.kinds.${k}`)}</dt>
                            <dd className="tabular-nums">{num(counts.byKind[k] ?? 0)}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </section>

                  {counts.topCommands.length > 0 || counts.topRewards.length > 0 ? (
                    <div className="grid gap-5 sm:grid-cols-2">
                      {counts.topCommands.length > 0 ? (
                        <section aria-labelledby="stats-top-commands">
                          <h3 id="stats-top-commands" className="mb-1 font-display text-[length:14px] font-semibold">{t("stats.topCommands")}</h3>
                          <ol className="space-y-1 text-sm">
                            {counts.topCommands.map((c) => (
                              <li key={c.name} className="flex justify-between gap-3"><span className="break-ids">{c.name}</span><span className="tabular-nums">{num(c.count)}</span></li>
                            ))}
                          </ol>
                        </section>
                      ) : null}
                      {counts.topRewards.length > 0 ? (
                        <section aria-labelledby="stats-top-rewards">
                          <h3 id="stats-top-rewards" className="mb-1 font-display text-[length:14px] font-semibold">{t("stats.topRewards")}</h3>
                          <ol className="space-y-1 text-sm">
                            {counts.topRewards.map((c) => (
                              <li key={c.name} className="flex justify-between gap-3"><span className="break-ids">{c.name}</span><span className="tabular-nums">{num(c.count)}</span></li>
                            ))}
                          </ol>
                        </section>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}
            </CollapsibleSection>
          </div>
        </div>
      ) : null}

      <div className="mt-5">
        <CollapsibleSection id="stats-earners" tint="mint" title={t("stats.earners.title")} subtitle={t("stats.earners.subtitle")}>
          {earnersError !== null ? (
            <Alert variant="destructive" onRetry={retry} retryLabel={t("common.retry")}>
              {t("errors.loadFailed")}: <span className="break-ids">{earnersError}</span>
            </Alert>
          ) : earners === null ? null : earners.length === 0 ? (
            <p className="text-caption text-muted-foreground">{t("stats.earners.none")}</p>
          ) : (
            <ol className="space-y-1.5 text-sm" aria-label={t("stats.earners.title")}>
              {earners.map((e, i) => (
                <li key={e.userId} className="flex justify-between gap-3 border-b border-border/60 py-1">
                  <span><span className="mr-2 text-muted-foreground tabular-nums">{i + 1}.</span><span className="break-ids">{e.displayName}</span></span>
                  <span className="tabular-nums">{t("stats.earners.points", { count: num(e.earnedTotal) })}</span>
                </li>
              ))}
            </ol>
          )}
        </CollapsibleSection>
      </div>
    </>
  );
}
