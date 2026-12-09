/**
 * Elgato Key Light (§16) mit beliebig vielen Lampen: jede Lampe hat eine eigene Adresse und lässt sich
 * einzeln steuern (an/aus, Helligkeit, Farbtemperatur); bei mehreren Lampen gibt es zusätzlich „Alle Lampen“.
 * Eine Adressen-Zelle darf mehrere Adressen enthalten („192.168.1.5; 192.168.1.6“), sie werden beim Speichern
 * zu eigenen Lampen. Nicht erreichbare Lampen bleiben ehrlich „nicht erreichbar“.
 */

import * as React from "react";
import { Lightbulb, Plus, Trash2 } from "lucide-react";
import type { KeyLightEntry, KeyLightState } from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { settingsRepo } from "@/services/database/repositories/settings";
import { devicesService, type KeyLightStatus } from "@/services/devices";
import { KEYLIGHT_MAX_LIGHTS, keylightEntriesFromSettings, parseKeylightHosts } from "@/services/devices/keylight";
import { useRegisterDirty } from "@/stores/useUnsavedStore";

// Elgato-Key-Light-Grenzen (lokales HTTP-API): Helligkeit 3–100, Temperatur 143–344.
const BRIGHTNESS_MIN = 3;
const BRIGHTNESS_MAX = 100;
const TEMP_MIN = 143;
const TEMP_MAX = 344;

interface Row {
  key: number;
  name: string;
  host: string;
  port: string;
}

let rowSeq = 0;
const newRow = (entry?: KeyLightEntry): Row => ({
  key: ++rowSeq,
  name: entry?.name ?? "",
  host: entry?.host ?? "",
  port: String(entry?.port ?? 9123),
});

/** Zeilen → Lampen (Adressen-Zellen mit mehreren Adressen werden zu eigenen Lampen). */
export function entriesFromRows(rows: ReadonlyArray<Pick<Row, "name" | "host" | "port">>): KeyLightEntry[] {
  const out: KeyLightEntry[] = [];
  for (const row of rows) {
    out.push(...parseKeylightHosts(row.host, Number(row.port) || 9123, row.name));
  }
  const seen = new Set<string>();
  return out
    .filter((entry) => {
      const key = `${entry.host.toLowerCase()}:${entry.port}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, KEYLIGHT_MAX_LIGHTS);
}

const serialize = (entries: KeyLightEntry[]): string => JSON.stringify(entries);

function LightControls({
  label,
  state,
  busy,
  idPrefix,
  onApply,
}: {
  label: string;
  state: KeyLightState;
  busy: boolean;
  idPrefix: string;
  onApply: (patch: Partial<KeyLightState>) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [brightness, setBrightness] = React.useState(state.brightness);
  const [temperature, setTemperature] = React.useState(state.temperature);
  React.useEffect(() => {
    setBrightness(state.brightness);
    setTemperature(state.temperature);
  }, [state.brightness, state.temperature]);

  return (
    <div className="space-y-3 rounded-2xl border border-border bg-field p-3.5" data-testid={`keylight-${idPrefix}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-label font-semibold">{label}</span>
        <div className="flex gap-2">
          <Button variant={state.on ? "default" : "outline"} size="sm" disabled={busy} onClick={() => onApply({ on: true })}>
            {t("settings.localControl.keylight.on")}
          </Button>
          <Button variant={!state.on ? "default" : "outline"} size="sm" disabled={busy} onClick={() => onApply({ on: false })}>
            {t("settings.localControl.keylight.off")}
          </Button>
        </div>
      </div>
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-brightness`}>
          {t("settings.localControl.keylight.brightness")}: {brightness}%
        </FieldLabel>
        <input
          id={`${idPrefix}-brightness`}
          type="range"
          min={BRIGHTNESS_MIN}
          max={BRIGHTNESS_MAX}
          value={brightness}
          disabled={busy}
          style={{
            "--slider-pct": `${Math.round(((brightness - BRIGHTNESS_MIN) / (BRIGHTNESS_MAX - BRIGHTNESS_MIN)) * 100)}%`,
          } as React.CSSProperties}
          onChange={(e) => setBrightness(Number(e.target.value))}
          onMouseUp={(e) => onApply({ brightness: Number((e.target as HTMLInputElement).value) })}
          onTouchEnd={(e) => onApply({ brightness: Number((e.target as HTMLInputElement).value) })}
          onKeyUp={(e) => onApply({ brightness: Number((e.target as HTMLInputElement).value) })}
          className="keylight-slider keylight-light-slider w-full max-w-xs"
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-temp`}>
          {t("settings.localControl.keylight.temperature")}: {temperature} mK
        </FieldLabel>
        <input
          id={`${idPrefix}-temp`}
          type="range"
          min={TEMP_MIN}
          max={TEMP_MAX}
          value={temperature}
          disabled={busy}
          onChange={(e) => setTemperature(Number(e.target.value))}
          onMouseUp={(e) => onApply({ temperature: Number((e.target as HTMLInputElement).value) })}
          onTouchEnd={(e) => onApply({ temperature: Number((e.target as HTMLInputElement).value) })}
          onKeyUp={(e) => onApply({ temperature: Number((e.target as HTMLInputElement).value) })}
          className="keylight-slider keylight-temp-slider w-full max-w-xs"
        />
      </Field>
    </div>
  );
}

export function KeyLightCard(): React.JSX.Element {
  const { t } = useI18n();
  const [rows, setRows] = React.useState<Row[]>([newRow()]);
  const [saved, setSaved] = React.useState<KeyLightEntry[]>([]);
  const [statuses, setStatuses] = React.useState<KeyLightStatus[] | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    void settingsRepo
      .getAll()
      .then((all) => {
        if (cancelled) return;
        const entries = keylightEntriesFromSettings(all);
        setSaved(entries);
        setRows(entries.length > 0 ? entries.map(newRow) : [newRow()]);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const current = entriesFromRows(rows);
  const dirty = serialize(current) !== serialize(saved);

  const saveConfig = async (): Promise<boolean> => {
    setBusy(true);
    try {
      const entries = entriesFromRows(rows);
      await settingsRepo.setMany([
        ["devices.keylight.lights", entries as unknown as Record<string, unknown>[]],
        // Alte Einzel-Einstellung mitführen (erste Lampe): ältere Teile lesen weiter `host`/`port`.
        ["devices.keylight.host", entries[0]?.host ?? ""],
        ["devices.keylight.port", entries[0]?.port ?? 9123],
      ]);
      setSaved(entries);
      setRows(entries.length > 0 ? entries.map(newRow) : [newRow()]);
      setStatuses(null);
      toast.success(t("common.saved"));
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
      return false;
    } finally {
      setBusy(false);
    }
  };

  useRegisterDirty("settings.localControl.keylight", dirty, {
    onSave: saveConfig,
    onReset: () => setRows(saved.length > 0 ? saved.map(newRow) : [newRow()]),
  });

  const refresh = async (): Promise<void> => {
    setBusy(true);
    try {
      setStatuses(await devicesService.keylightGetAll());
    } catch {
      setStatuses(saved.map((entry) => ({ entry, state: null })));
    } finally {
      setBusy(false);
    }
  };

  const applyOne = async (index: number, patch: Partial<KeyLightState>): Promise<void> => {
    const status = statuses?.[index];
    if (!status) return;
    setBusy(true);
    try {
      const next = await devicesService.keylightSetOne(status.entry, patch);
      setStatuses((prev) => prev?.map((item, i) => (i === index ? { ...item, state: next } : item)) ?? prev);
    } finally {
      setBusy(false);
    }
  };

  const applyAll = async (patch: Partial<KeyLightState>): Promise<void> => {
    setBusy(true);
    try {
      setStatuses(await devicesService.keylightSetAll(patch));
    } finally {
      setBusy(false);
    }
  };

  const lampName = (entry: KeyLightEntry, index: number): string =>
    entry.name !== "" ? entry.name : t("settings.localControl.keylight.lampN", { n: index + 1 });

  const reachable = (statuses ?? []).filter((s): s is KeyLightStatus & { state: KeyLightState } => s.state !== null);
  const group: KeyLightState | null =
    reachable.length > 1
      ? {
          on: reachable.some((s) => s.state.on),
          brightness: Math.round(reachable.reduce((sum, s) => sum + s.state.brightness, 0) / reachable.length),
          temperature: Math.round(reachable.reduce((sum, s) => sum + s.state.temperature, 0) / reachable.length),
        }
      : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("settings.localControl.keylight.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-2.5">
          {rows.map((row, index) => (
            <div key={row.key} className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_7rem_auto]" data-testid="keylight-row">
              <Field>
                <FieldLabel htmlFor={`kl-name-${row.key}`}>{t("settings.localControl.keylight.name")}</FieldLabel>
                <Input
                  id={`kl-name-${row.key}`}
                  value={row.name}
                  placeholder={t("settings.localControl.keylight.lampN", { n: index + 1 })}
                  onChange={(e) => setRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, name: e.target.value } : r)))}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`kl-host-${row.key}`}>{t("settings.localControl.keylight.host")}</FieldLabel>
                <Input
                  id={`kl-host-${row.key}`}
                  value={row.host}
                  className="text-tech"
                  placeholder="192.168.x.x"
                  onChange={(e) => setRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, host: e.target.value } : r)))}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`kl-port-${row.key}`}>{t("settings.localControl.keylight.port")}</FieldLabel>
                <Input
                  id={`kl-port-${row.key}`}
                  type="number"
                  min={1}
                  max={65535}
                  value={row.port}
                  className="text-tech"
                  onChange={(e) => setRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, port: e.target.value } : r)))}
                />
              </Field>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("settings.localControl.keylight.removeLight", { n: index + 1 })}
                disabled={rows.length <= 1 && row.host.trim() === ""}
                onClick={() => setRows((prev) => (prev.length <= 1 ? [newRow()] : prev.filter((r) => r.key !== row.key)))}
              >
                <Trash2 aria-hidden="true" className="size-4" />
              </Button>
            </div>
          ))}
        </div>
        <FieldHint>{t("settings.localControl.keylight.hostsHint")}</FieldHint>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={busy || rows.length >= KEYLIGHT_MAX_LIGHTS}
            onClick={() => setRows((prev) => [...prev, newRow()])}
          >
            <Plus aria-hidden="true" className="size-4" />
            {t("settings.localControl.keylight.addLight")}
          </Button>
          <Button variant="outline" size="sm" busy={busy} disabled={!dirty} onClick={() => void saveConfig()}>
            {t("common.save")}
          </Button>
          <Button variant="outline" size="sm" busy={busy} disabled={saved.length === 0 || dirty} onClick={() => void refresh()}>
            <Lightbulb aria-hidden="true" className="size-4" />
            {t("common.refresh")}
          </Button>
        </div>

        {statuses !== null ? (
          <div className="space-y-3">
            {group !== null ? (
              <LightControls
                idPrefix="kl-all"
                label={t("settings.localControl.keylight.allLights")}
                state={group}
                busy={busy}
                onApply={(patch) => void applyAll(patch)}
              />
            ) : null}
            {statuses.map((status, index) =>
              status.state === null ? (
                <Alert key={`${status.entry.host}:${status.entry.port}`} variant="warning">
                  {t("settings.localControl.keylight.lampUnreachable", { name: lampName(status.entry, index), host: status.entry.host })}
                </Alert>
              ) : (
                <LightControls
                  key={`${status.entry.host}:${status.entry.port}`}
                  idPrefix={`kl-${index}`}
                  label={`${lampName(status.entry, index)} · ${status.entry.host}`}
                  state={status.state}
                  busy={busy}
                  onApply={(patch) => void applyOne(index, patch)}
                />
              ),
            )}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
