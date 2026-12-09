/**
 * Key Light (Dashboard-Widget): Elgato-Lampen schnell und verständlich steuern — an/aus, Helligkeit in %,
 * Temperatur als Wärme in % (0 % kalt … 100 % warm, daneben die Kelvin-Zahl). Mehrere Lampen lassen sich
 * synchron (alle gemeinsam) oder einzeln steuern. Zustände kommen aus echten Abfragen; nicht erreichbare Lampen
 * stehen ehrlich als „nicht erreichbar“ da.
 */

import * as React from "react";
import { Power, RefreshCw } from "lucide-react";
import type { KeyLightEntry, KeyLightState } from "@cactus/contracts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { AppLink } from "@/components/ui/app-link";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { devicesService, type KeyLightStatus } from "@/services/devices";
import { miredToKelvin, miredToWarmPercent, warmPercentToMired } from "@/services/devices/keylight";

const SYNC_KEY = "cactus.keylight.sync";
const POLL_MS = 15_000;
/** Obergrenze, wenn keine Lampe antwortet. */
const MAX_POLL_MS = 120_000;
const BRIGHTNESS_MIN = 3;
const BRIGHTNESS_MAX = 100;

function readSync(): boolean {
  try {
    return localStorage.getItem(SYNC_KEY) !== "0";
  } catch {
    return true;
  }
}

function writeSync(value: boolean): void {
  try {
    localStorage.setItem(SYNC_KEY, value ? "1" : "0");
  } catch {
    // nur eine Komfort-Einstellung des Fensters; ohne Speicher gilt der Standard „synchron“
  }
}

function Slider({
  id,
  label,
  value,
  min,
  max,
  suffix,
  hint,
  endLabels,
  disabled,
  onCommit,
  tone,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  suffix: string;
  hint?: string;
  endLabels?: [string, string];
  disabled: boolean;
  onCommit: (value: number) => void;
  tone: "light" | "warm";
}): React.JSX.Element {
  const [local, setLocal] = React.useState(value);
  const dragging = React.useRef(false);
  React.useEffect(() => {
    if (!dragging.current) setLocal(value);
  }, [value]);
  const commit = (next: number): void => {
    dragging.current = false;
    onCommit(next);
  };
  const pct = Math.max(0, Math.min(100, Math.round(((local - min) / Math.max(1, max - min)) * 100)));
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-caption font-semibold">
          {label}
        </label>
        <span className="font-display text-[length:13.5px] font-semibold tabular-nums" data-testid={`${id}-value`}>
          {local}
          {suffix}
          {hint ? <span className="ml-1.5 text-meta font-normal text-muted-foreground">{hint}</span> : null}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        value={local}
        disabled={disabled}
        aria-valuetext={`${local}${suffix}`}
        style={{ "--slider-pct": `${pct}%` } as React.CSSProperties}
        onChange={(e) => {
          dragging.current = true;
          setLocal(Number(e.target.value));
        }}
        onPointerUp={(e) => commit(Number((e.target as HTMLInputElement).value))}
        onKeyUp={(e) => commit(Number((e.target as HTMLInputElement).value))}
        className={cn(
          "keylight-slider block w-full",
          tone === "warm" ? "keylight-temp-slider" : "keylight-light-slider",
        )}
      />
      {endLabels ? (
        <div className="flex justify-between text-meta text-muted-foreground" aria-hidden="true">
          <span>{endLabels[0]}</span>
          <span>{endLabels[1]}</span>
        </div>
      ) : null}
    </div>
  );
}

function LampControl({
  idPrefix,
  title,
  caption,
  state,
  busy,
  onApply,
}: {
  idPrefix: string;
  title: string;
  caption?: string;
  state: KeyLightState;
  busy: boolean;
  onApply: (patch: Partial<KeyLightState>) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const warm = miredToWarmPercent(state.temperature);
  return (
    <section className="space-y-2.5 rounded-xl bg-card p-3 shadow-[0_0_0_1px_var(--border)]" aria-label={title} data-testid={`keylight-${idPrefix}`}>
      <div className="flex items-center gap-2.5">
        <Button
          type="button"
          size="icon"
          variant={state.on ? "default" : "outline"}
          className="size-8 shrink-0 rounded-full"
          disabled={busy}
          aria-pressed={state.on}
          aria-label={t(state.on ? "dashboard.keylight.turnOff" : "dashboard.keylight.turnOn", { name: title })}
          onClick={() => onApply({ on: !state.on })}
        >
          <Power aria-hidden="true" className="size-4" />
        </Button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[length:13.5px] font-semibold">{title}</p>
          {caption ? <p className="truncate text-meta text-muted-foreground">{caption}</p> : null}
        </div>
        <span
          className={cn(
            "rounded-full px-2.5 py-0.5 text-meta font-semibold",
            state.on ? "bg-[var(--tint-s)] text-[var(--tint-i)]" : "bg-secondary text-muted-foreground",
          )}
        >
          {t(state.on ? "dashboard.keylight.on" : "dashboard.keylight.off")}
        </span>
      </div>
      <Slider
        id={`${idPrefix}-brightness`}
        label={t("dashboard.keylight.brightness")}
        value={state.brightness}
        min={BRIGHTNESS_MIN}
        max={BRIGHTNESS_MAX}
        suffix=" %"
        disabled={busy}
        tone="light"
        onCommit={(brightness) => onApply({ brightness })}
      />
      <Slider
        id={`${idPrefix}-temperature`}
        label={t("dashboard.keylight.temperature")}
        value={warm}
        min={0}
        max={100}
        suffix=" %"
        hint={`${miredToKelvin(state.temperature)} K`}
        endLabels={[t("dashboard.keylight.cool"), t("dashboard.keylight.warm")]}
        disabled={busy}
        tone="warm"
        onCommit={(percent) => onApply({ temperature: warmPercentToMired(percent) })}
      />
    </section>
  );
}

export function KeyLightWidget(): React.JSX.Element {
  const { t } = useI18n();
  const [entries, setEntries] = React.useState<KeyLightEntry[] | null>(null);
  const [statuses, setStatuses] = React.useState<KeyLightStatus[] | null>(null);
  const [sync, setSync] = React.useState(readSync);
  const [busy, setBusy] = React.useState(false);
  const busyRef = React.useRef(false);
  const unreachableStreakRef = React.useRef(0);
  busyRef.current = busy;

  const refresh = React.useCallback(async (): Promise<void> => {
    const list = await devicesService.keylightConfigured().catch(() => [] as KeyLightEntry[]);
    setEntries(list);
    if (list.length === 0) {
      setStatuses([]);
      return;
    }
    const all = await devicesService.keylightGetAll();
    setStatuses(all);
    // Sind alle Lampen aus/nicht erreichbar, nicht im Takt weiterklopfen (jede Abfrage wartet auf einen Timeout).
    unreachableStreakRef.current = all.length > 0 && all.every((s) => s.state === null) ? unreachableStreakRef.current + 1 : 0;
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = (): void => {
      if (cancelled) return;
      const delay = Math.min(POLL_MS * 2 ** Math.min(unreachableStreakRef.current, 3), MAX_POLL_MS);
      timer = setTimeout(run, delay);
    };
    const run = (): void => {
      if (cancelled) return;
      if (busyRef.current || document.visibilityState === "hidden") {
        schedule();
        return;
      }
      void refresh()
        .catch(() => undefined)
        .finally(schedule);
    };
    run();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [refresh]);

  const reachable = (statuses ?? []).filter((s): s is KeyLightStatus & { state: KeyLightState } => s.state !== null);
  const multiple = (statuses?.length ?? 0) > 1;
  const showSync = multiple && sync;

  const group: KeyLightState | null =
    reachable.length > 0
      ? {
          on: reachable.some((s) => s.state.on),
          brightness: Math.round(reachable.reduce((sum, s) => sum + s.state.brightness, 0) / reachable.length),
          temperature: Math.round(reachable.reduce((sum, s) => sum + s.state.temperature, 0) / reachable.length),
        }
      : null;

  const applyAll = async (patch: Partial<KeyLightState>): Promise<void> => {
    setBusy(true);
    try {
      setStatuses(await devicesService.keylightSetAll(patch));
    } finally {
      setBusy(false);
    }
  };

  const applyOne = async (index: number, patch: Partial<KeyLightState>): Promise<void> => {
    const target = statuses?.[index];
    if (!target) return;
    setBusy(true);
    try {
      const next = await devicesService.keylightSetOne(target.entry, patch);
      setStatuses((prev) => prev?.map((item, i) => (i === index ? { ...item, state: next } : item)) ?? prev);
    } finally {
      setBusy(false);
    }
  };

  const lampName = (entry: KeyLightEntry, index: number): string =>
    entry.name !== "" ? entry.name : t("settings.localControl.keylight.lampN", { n: index + 1 });

  const toggleSync = (value: boolean): void => {
    setSync(value);
    writeSync(value);
  };

  return (
    <Card className="dashboard-widget-card">
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle>{t("dashboard.widgets.keylight")}</CardTitle>
        <div className="flex items-center gap-2">
          {multiple ? (
            <label className="flex cursor-pointer items-center gap-2 text-caption font-semibold">
              {t("dashboard.keylight.sync")}
              <Switch checked={sync} onCheckedChange={toggleSync} aria-label={t("dashboard.keylight.sync")} />
            </label>
          ) : null}
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-8"
            disabled={busy || entries === null || entries.length === 0}
            aria-label={t("common.refresh")}
            title={t("common.refresh")}
            onClick={() => void refresh()}
          >
            <RefreshCw aria-hidden="true" className="size-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {entries === null || statuses === null ? (
          <p role="status" className="text-caption text-muted-foreground">
            {t("common.loading")}
          </p>
        ) : entries.length === 0 ? (
          <EmptyState
            icon={Power}
            title={t("dashboard.keylight.empty")}
            compact
            action={
              <AppLink to="/settings/localControl" className="text-caption font-semibold underline underline-offset-2">
                {t("dashboard.keylight.setup")}
              </AppLink>
            }
          />
        ) : showSync ? (
          <>
            {group !== null ? (
              <LampControl
                idPrefix="kl-sync"
                title={t("settings.localControl.keylight.allLights")}
                caption={t("dashboard.keylight.reachable", { n: reachable.length, total: statuses.length })}
                state={group}
                busy={busy}
                onApply={(patch) => void applyAll(patch)}
              />
            ) : (
              <p role="alert" className="text-caption text-destructive-text">
                {t("dashboard.keylight.noneReachable")}
              </p>
            )}
            {statuses.some((s) => s.state === null) ? (
              <p className="text-meta text-muted-foreground">
                {t("dashboard.keylight.unreachableList", {
                  names: statuses
                    .map((s, i) => (s.state === null ? lampName(s.entry, i) : null))
                    .filter((name): name is string => name !== null)
                    .join(", "),
                })}
              </p>
            ) : null}
          </>
        ) : (
          statuses.map((status, index) =>
            status.state === null ? (
              <p key={`${status.entry.host}:${status.entry.port}`} role="alert" className="rounded-2xl bg-card p-3.5 text-caption shadow-[0_0_0_1px_var(--border)]">
                <span className="font-semibold">{lampName(status.entry, index)}</span>{" "}
                <span className="text-muted-foreground">
                  ({status.entry.host}) · {t("dashboard.keylight.unreachable")}
                </span>
              </p>
            ) : (
              <LampControl
                key={`${status.entry.host}:${status.entry.port}`}
                idPrefix={`kl-${index}`}
                title={lampName(status.entry, index)}
                caption={status.entry.host}
                state={status.state}
                busy={busy}
                onApply={(patch) => void applyOne(index, patch)}
              />
            ),
          )
        )}
      </CardContent>
    </Card>
  );
}
