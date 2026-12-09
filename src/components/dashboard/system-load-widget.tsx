/**
 * Systemauslastung (Redesign v3, Prototyp „Systemauslastung“): CPU, RAM, GPU mit VRAM
 * und der Datenträger, auf dem OBS aufnimmt — jeweils mit Prozentwert und Balken.
 *
 * Werte misst der Rust-Command `system_stats` am Rechner (sysinfo, AMD-sysfs bzw.
 * nvidia-smi). Den Aufnahmeordner fragt das Widget bei OBS ab (`GetRecordDirectory`);
 * ohne OBS-Verbindung bleibt der Datenträger ehrlich unbekannt. Was nicht messbar ist,
 * steht als „Keine Daten“ da, nie als erfundene Zahl.
 */

import * as React from "react";
import { formatNumber } from "@cactus/core";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { obsClient } from "@/services/obs/client";
import { systemStatsService, type SystemStats } from "@/services/system";
import { useConnectionStore } from "@/stores/useConnectionStore";

/** Abfrage-Takt: die CPU-Last ist der Mittelwert über diesen Abstand. */
const SYSTEM_LOAD_INTERVAL_MS = 3_000;

const GB = 1024 ** 3;

/** Bytes → „9,3 GB“ (1024er-Schritte wie im Prototyp „9,3 / 16,0 GB“). */
export function formatGigabytes(bytes: number, lang: "de" | "en"): string {
  const value = new Intl.NumberFormat(lang === "de" ? "de-DE" : "en-US", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(bytes / GB);
  return `${value} GB`;
}

function percentText(value: number, lang: "de" | "en"): string {
  return `${formatNumber(Math.round(value), lang)} %`;
}

function MetricRow({
  label,
  detail,
  value,
  percent,
  hint,
  bar,
  testId,
}: {
  label: string;
  detail?: string | null;
  value: string;
  percent: number | null;
  hint?: string;
  bar: string;
  testId: string;
}): React.JSX.Element {
  const cleanDetail = detail?.trim() ? detail.trim() : null;
  return (
    <div className="space-y-1" data-testid={testId}>
      <div className="flex items-baseline justify-between gap-2">
        <span
          className="min-w-0 truncate text-meta font-bold uppercase tracking-wider text-muted-foreground"
          title={cleanDetail ? `${label}: ${cleanDetail}` : label}
        >
          {label}
          {cleanDetail ? (
            <span className="font-semibold normal-case tracking-normal text-foreground/85">
              : {cleanDetail}
            </span>
          ) : null}
        </span>
        <span className="shrink-0 text-[length:14px] font-semibold tabular-nums" style={{ fontFamily: "var(--font-display)" }}>
          {value}
        </span>
      </div>
      <div
        className="h-2 overflow-hidden rounded-full bg-secondary"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent === null ? undefined : Math.round(percent)}
      >
        {percent !== null ? (
          <div className={cn("h-full rounded-full transition-[width] duration-500", bar)} style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
        ) : null}
      </div>
      {hint ? <p className="text-right text-meta text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function SystemLoadWidget(): React.JSX.Element {
  const { t, lang } = useI18n();
  const fmt = lang === "en" ? "en" : "de";
  const obsConnected = useConnectionStore((state) => state.obs.state === "connected");
  const [stats, setStats] = React.useState<SystemStats | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [recordDir, setRecordDir] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!obsConnected) {
      setRecordDir(null);
      return;
    }
    let cancelled = false;
    obsClient
      .request("GetRecordDirectory")
      .then((res) => {
        const dir = (res as { recordDirectory?: unknown } | undefined)?.recordDirectory;
        if (!cancelled) setRecordDir(typeof dir === "string" && dir.trim() !== "" ? dir : null);
      })
      .catch(() => {
        if (!cancelled) setRecordDir(null);
      });
    return () => {
      cancelled = true;
    };
  }, [obsConnected]);

  React.useEffect(() => {
    let cancelled = false;
    const read = (): void => {
      systemStatsService
        .read(recordDir)
        .then((next) => {
          if (cancelled) return;
          setStats(next);
          setError(null);
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(err instanceof Error ? err.message : String(err));
        });
    };
    read();
    const timer = setInterval(read, SYSTEM_LOAD_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [recordDir]);

  const memPercent = stats && stats.memoryTotalBytes > 0 ? (stats.memoryUsedBytes / stats.memoryTotalBytes) * 100 : null;
  const gpu = stats?.gpu ?? null;
  const disk = stats?.disk ?? null;
  const diskPercent = disk && disk.totalBytes > 0 ? ((disk.totalBytes - disk.freeBytes) / disk.totalBytes) * 100 : null;

  return (
    <Card className="dashboard-widget-card">
      <CardHeader>
        <CardTitle>{t("obs.systemLoad.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {error && !stats ? (
          <p role="alert" className="text-caption text-destructive-text">
            {t("obs.systemLoad.error", { error })}
          </p>
        ) : null}
        <MetricRow
          testId="load-cpu"
          label={t("obs.systemLoad.cpu")}
          detail={stats?.cpuName}
          value={stats ? percentText(stats.cpuPercent, fmt) : "–"}
          percent={stats ? stats.cpuPercent : null}
          bar="tint-mint bg-[var(--tint-p)]"
        />
        <MetricRow
          testId="load-memory"
          label={t("obs.systemLoad.memory")}
          value={memPercent !== null ? percentText(memPercent, fmt) : "–"}
          percent={memPercent}
          hint={
            stats
              ? t("obs.systemLoad.memoryOf", {
                  used: formatGigabytes(stats.memoryUsedBytes, fmt).replace(" GB", ""),
                  total: formatGigabytes(stats.memoryTotalBytes, fmt),
                })
              : undefined
          }
          bar="tint-blau bg-[var(--tint-p)]"
        />
        <MetricRow
          testId="load-gpu"
          label={t("obs.systemLoad.gpu")}
          detail={gpu?.name}
          value={gpu ? percentText(gpu.percent, fmt) : t("obs.systemLoad.noData")}
          percent={gpu ? gpu.percent : null}
          hint={
            gpu && gpu.vramUsedBytes !== null && gpu.vramTotalBytes !== null
              ? t("obs.systemLoad.vram", {
                  used: formatGigabytes(gpu.vramUsedBytes, fmt).replace(" GB", ""),
                  total: formatGigabytes(gpu.vramTotalBytes, fmt),
                })
              : stats && !gpu
                ? t("obs.systemLoad.gpuNone")
                : undefined
          }
          bar="tint-lila bg-[var(--tint-p)]"
        />
        <MetricRow
          testId="load-disk"
          label={t("obs.systemLoad.disk")}
          value={diskPercent !== null ? percentText(diskPercent, fmt) : t("obs.systemLoad.noData")}
          percent={diskPercent}
          hint={
            disk
              ? t("obs.systemLoad.diskFree", {
                  kind: disk.kind ? `${disk.kind} · ` : "",
                  free: formatGigabytes(disk.freeBytes, fmt),
                  total: formatGigabytes(disk.totalBytes, fmt),
                })
              : t("obs.systemLoad.diskNone")
          }
          bar="tint-rosa bg-[var(--tint-p)]"
        />
      </CardContent>
    </Card>
  );
}
