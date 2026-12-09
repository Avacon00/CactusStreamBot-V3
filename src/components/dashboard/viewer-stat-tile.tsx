import { useEffect, useMemo, useState } from "react";
import { Eye } from "lucide-react";
import { formatNumber } from "@cactus/core";
import { useI18n } from "@/i18n";
import { VIEWER_HISTORY_WINDOW_MS } from "@/services/database/repositories/viewer-history";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { STREAM_POLL_INTERVAL_MS, useLiveStreamStore } from "@/stores/useLiveStreamStore";

const CHART_WIDTH = 240;
const CHART_HEIGHT = 18;
const CHART_PADDING = 1;
const BAR_WIDTH = 0.8;
const CLOCK_TICK_MS = 5_000;

export function ViewerStatTile() {
  const { lang, t } = useI18n();
  const live = useLiveStreamStore((s) => s.live);
  const count = useLiveStreamStore((s) => s.viewerCount);
  const observedAtMs = useLiveStreamStore((s) => s.viewerObservedAtMs);
  const history = useLiveStreamStore((s) => s.viewerHistory);
  const historyError = useLiveStreamStore((s) => s.viewerHistoryError);
  const loading = useLiveStreamStore((s) => s.loading);
  const failed = useLiveStreamStore((s) => s.error !== null);
  const apiState = useConnectionStore((s) => s.twitch.api.state);

  const [nowMs, setNowMs] = useState(Date.now);
  const hasHistory = history.length > 0;
  useEffect(() => {
    if (observedAtMs === null && !hasHistory) return;
    const tick = () => setNowMs(Date.now());
    tick();
    const timer = setInterval(tick, CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, [hasHistory, observedAtMs]);

  const formatTime = useMemo(() => new Intl.DateTimeFormat(lang, {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }), [lang]);

  const current = live && count !== null && observedAtMs !== null &&
    observedAtMs >= nowMs - 2 * STREAM_POLL_INTERVAL_MS &&
    observedAtMs <= nowMs + CLOCK_TICK_MS;
  const windowStart = nowMs - VIEWER_HISTORY_WINDOW_MS;
  const samples = live
    ? history.filter((point) => point.observedAtMs >= windowStart && point.observedAtMs <= nowMs)
    : [];
  const latest = samples.at(-1);
  const max = Math.max(1, ...samples.map((point) => point.viewerCount));

  const note = historyError ? "storageError"
    : latest ? null
    : loading || apiState === "checking" ? "loading"
    : failed || apiState === "error" || apiState === "disconnected" ? "unavailable"
    : live ? "empty"
    : "offline";

  return (
    <div className="tint-blau flex flex-col gap-0.5 rounded-xl bg-card p-2.5">
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--tint-i)]">
        <span className="inline-flex size-6 items-center justify-center rounded-full bg-[var(--tint-f)]">
          <Eye aria-hidden="true" className="size-3.5" />
        </span>
        {t("dashboard.kpi.viewers")}
      </span>
      <span className="font-display text-[length:22px] font-semibold leading-none">
        {current ? formatNumber(count, lang) : "–"}
      </span>
      {latest && (
        <svg
          role="img"
          aria-label={t("dashboard.viewerHistory.chart", {
            count: formatNumber(latest.viewerCount, lang),
            time: formatTime.format(latest.observedAtMs),
          })}
          className="shrink-0 text-[var(--tint-i)]"
          width="100%"
          height={CHART_HEIGHT}
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          preserveAspectRatio="none"
        >
          {samples.map((point) => {
            const x = CHART_PADDING + ((point.observedAtMs - windowStart) / VIEWER_HISTORY_WINDOW_MS) *
              (CHART_WIDTH - 2 * CHART_PADDING - BAR_WIDTH);
            const height = 1 + (point.viewerCount / max) * (CHART_HEIGHT - 1);
            return (
              <rect
                key={point.observedAtMs}
                x={x}
                y={CHART_HEIGHT - height}
                width={BAR_WIDTH}
                height={height}
                rx={BAR_WIDTH / 2}
                fill="currentColor"
                stroke="currentColor"
                strokeWidth={0.55}
                vectorEffect="non-scaling-stroke"
              >
                <title>
                  {formatNumber(point.viewerCount, lang)} · {formatTime.format(point.observedAtMs)}
                </title>
              </rect>
            );
          })}
        </svg>
      )}
      {note && <span className="text-xs text-muted-foreground">{t(`dashboard.viewerHistory.${note}`)}</span>}
    </div>
  );
}
