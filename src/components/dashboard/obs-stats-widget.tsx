/**
 * OBS-Statistik-Widget (§14 / Verbesserungs-BigPrompt §3.8a): zeigt, was der
 * OBS-Request `GetStats` tatsächlich liefert — FPS, Renderzeit, übersprungene
 * Bilder (Render- und Ausgabefaden), CPU, RAM, freier Speicher.
 *
 * Ehrlichkeit (§07/§08, Maßstab ist der Rücklesevertrag aus monitoring.ts):
 * - Gezeigt wird ausschließlich der GELESENE Snapshot aus
 *   `services/obs/stats.ts`. Fehlende Felder fehlen in der Liste — sie werden
 *   nicht mit 0 gefüllt (eine 0 wäre die Aussage „kein Bildverlust", die OBS
 *   nie getroffen hat).
 * - Keine Verbindung → keine Werte. Der Dienst verwirft alte Lesewerte,
 *   dieses Widget behauptet also auch nach dem Trennen nichts (§3.8 Akz. 3).
 * - `GetStats` nennt weder Bitrate noch Verzögerung noch ein Durchschn.-FPS.
 *   Die Fußzeile sagt das, statt die Spalten wegzulassen oder zu erfinden —
 *   V2 zeigte genau diese drei Werte, und die Lücke ist damit benannt.
 *
 * Registrierung im Widget-Raster liegt in `widgets.tsx` (andere Hand).
 */

import * as React from "react";
import { MonitorDot } from "lucide-react";
import { formatNumber, formatPercent, obsLoadLevel } from "@cactus/core";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  getObsStatsSnapshot,
  obsStatsService,
  skippedRatio,
  subscribeObsStats,
  type ObsStreamStats,
} from "@/services/obs/stats";
import { useConnectionStore } from "@/stores/useConnectionStore";

interface StatRow {
  key: string;
  label: string;
  value: string;
}

/** Zahlen, die OBS geliefert hat, als Zeilen — alles andere erscheint nicht. */
function buildRows(
  stats: ObsStreamStats,
  language: ReturnType<typeof useI18n>,
): StatRow[] {
  const { t, lang } = language;
  const rows: StatRow[] = [];
  const push = (key: string, label: string, value: string): void => {
    rows.push({ key, label, value });
  };
  const num = (value: number): string => formatNumber(value, lang);

  if (stats.activeFps !== null) {
    push("fps", t("obs.stats.fps"), `${num(stats.activeFps)} fps`);
  }
  if (stats.averageFrameRenderTimeMs !== null) {
    push(
      "renderTime",
      t("obs.stats.renderTime"),
      `${num(stats.averageFrameRenderTimeMs)} ms`,
    );
  }
  const output = skippedRatio(
    stats.outputSkippedFrames,
    stats.outputTotalFrames,
  );
  if (output !== null) {
    push(
      "skippedOutput",
      t("obs.stats.skippedOutput"),
      `${num(output.skipped)} / ${num(output.total)} · ${formatPercent(output.ratio, lang, 1)}`,
    );
  }
  const render = skippedRatio(
    stats.renderSkippedFrames,
    stats.renderTotalFrames,
  );
  if (render !== null) {
    push(
      "skippedRender",
      t("obs.stats.skippedRender"),
      `${num(render.skipped)} / ${num(render.total)} · ${formatPercent(render.ratio, lang, 1)}`,
    );
  }
  return rows;
}

export function ObsStatsWidget(): React.JSX.Element {
  const language = useI18n();
  const { t } = language;
  const obsState = useConnectionStore((state) => state.obs.state);
  const snapshot = React.useSyncExternalStore(
    subscribeObsStats,
    getObsStatsSnapshot,
    getObsStatsSnapshot,
  );

  const rows =
    obsState === "connected" &&
    snapshot.state === "available" &&
    snapshot.stats !== null
      ? buildRows(snapshot.stats, language)
      : [];

  // Die Runtime pollert (§3.8a); beim ersten Sichtbarsein direkt lesen, damit
  // nicht bis zu OBS_STATS_POLL_INTERVAL_MS nichts da ist. readOnce() ist
  // gegen überlappende Lesungen geschützt (stats.ts), mehr als ein Request
  // pro Moment entsteht also auch bei Doppelmount nicht.
  React.useEffect(() => {
    if (obsState !== "connected") return;
    if (getObsStatsSnapshot().state === "unknown")
      void obsStatsService.readOnce();
  }, [obsState]);

  // Überlastungs-Ampel aus den ECHT gelesenen übersprungenen Bildern (core/obs-load).
  const stats =
    obsState === "connected" && snapshot.state === "available"
      ? snapshot.stats
      : null;
  const loadLevel =
    stats === null
      ? null
      : obsLoadLevel([
          skippedRatio(stats.outputSkippedFrames, stats.outputTotalFrames)
            ?.ratio ?? null,
          skippedRatio(stats.renderSkippedFrames, stats.renderTotalFrames)
            ?.ratio ?? null,
        ]);

  return (
    <Card className="dashboard-widget-card">
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle className="flex shrink-0 items-center gap-2 whitespace-nowrap">
          {t("obs.stats.title")}
        </CardTitle>
        <Badge
          variant={obsState === "connected" ? "info" : "outline"}
          className={cn(
            "inline-flex shrink-0 items-center gap-1 whitespace-nowrap px-1.5 py-0 text-meta",
            obsState !== "connected" && "text-muted-foreground",
          )}
        >
          <MonitorDot aria-hidden="true" className="size-3" />
          OBS ·{" "}
          {t(obsState === "connected" ? "dashboard.live" : "dashboard.offline")}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {obsState !== "connected" ? (
          <p role="status" className="text-caption text-muted-foreground">
            {t("obs.stats.notConnected")}
          </p>
        ) : snapshot.state === "reading" ? (
          <p role="status" className="text-caption text-muted-foreground">
            {t("common.loading")}
          </p>
        ) : snapshot.state === "failed" ? (
          <p
            role="alert"
            className="text-caption break-words text-destructive-text"
          >
            {t("obs.stats.failed")}
            {snapshot.detail ? ` — ${snapshot.detail}` : ""}
          </p>
        ) : rows.length > 0 ? (
          <div className="@container space-y-2">
            {/* Spalten nach der WIDGET-Breite (Container-Query), nicht nach dem
                Fenster: im schmalen Dashboard-Raster brach sm:grid-cols-2 die
                Beschriftungen buchstabenweise um (Befund Generalprobe 16.11.2026). */}
            <dl className="grid grid-cols-2 gap-2">
              {rows.map((row) => (
                <div
                  key={row.key}
                  className={cn(
                    "flex flex-col items-center justify-center gap-0.5 rounded-xl bg-card px-2.5 py-2 text-center shadow-[0_0_0_1px_var(--border)]",
                    // „26 / 159.785 · 0,0 %“ ist lang: über beide Spalten, damit nichts hinter dem Punkt umbricht.
                    row.key.startsWith("skipped") && "col-span-2",
                  )}
                >
                  <dt className="text-meta font-bold uppercase tracking-wider text-muted-foreground">
                    {row.label}
                  </dt>
                  <dd className="font-display text-base font-semibold leading-tight tabular-nums">
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>
            {loadLevel !== null ? (
              <div
                data-testid="obs-load-level"
                data-level={loadLevel}
                className="space-y-1.5 rounded-xl bg-card p-2.5 shadow-[0_0_0_1px_var(--border)]"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-meta font-bold uppercase tracking-wider text-muted-foreground">
                    {t("obs.stats.load.title")}
                  </span>
                  <span className="font-display text-base font-semibold">
                    {t(`obs.stats.load.${loadLevel}`)}
                  </span>
                </div>
                <Progress
                  value={
                    loadLevel === "ok" ? 12 : loadLevel === "high" ? 55 : 100
                  }
                  className={cn(
                    "h-2.5",
                    loadLevel === "high" && "[&>div]:bg-warning",
                    loadLevel === "critical" && "[&>div]:bg-destructive",
                  )}
                  aria-label={t("obs.stats.load.title")}
                />
                <div className="flex flex-wrap gap-1.5 text-xs font-semibold">
                  <span className="tint-mint rounded-full bg-[var(--tint-f)] px-2.5 py-0.5 text-[var(--tint-i)]">
                    {t("obs.stats.load.ok")}
                  </span>
                  <span className="tint-gelb rounded-full bg-[var(--tint-f)] px-2.5 py-0.5 text-[var(--tint-i)]">
                    {t("obs.stats.load.high")} · {t("obs.stats.load.fromHigh")}
                  </span>
                  <span className="tint-rosa rounded-full bg-[var(--tint-f)] px-2.5 py-0.5 text-[var(--tint-i)]">
                    {t("obs.stats.load.critical")} ·{" "}
                    {t("obs.stats.load.fromCritical")}
                  </span>
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <p role="status" className="text-caption text-muted-foreground">
            {t("obs.stats.empty")}
          </p>
        )}
        <p className="text-meta text-muted-foreground">
          {t("obs.stats.notDelivered")}
        </p>
      </CardContent>
    </Card>
  );
}
