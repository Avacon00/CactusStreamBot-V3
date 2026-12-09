/**
 * Audio-Section (§14): drei getrennte Signalwege — niemals vermischt.
 * - Weg 1 lokale Vorschau, Weg 2 Stream/Recording via OBS-Quelle „Cactus",
 *   Weg 3 Monitoring (eigenes Mithören).
 * - Testton läuft lokal über WebAudio; „TTS test" nutzt Route local-preview
 *   (umgeht Rollen/Cooldown, respektiert aber den TTS-Schalter, §13).
 * - Geräteauswahl: echte enumerateDevices()-Liste — leer heißt „nur Default",
 *   keine erfundenen Geräte.
 */

import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { isSettingsSectionDirty, useSettingsStore } from "@/stores/useSettingsStore";
import { AudioCheckCard } from "./audio-check-card";

const DEVICE_DEFAULT = "__default__";

export function AudioSection(): React.JSX.Element {
  const { t } = useI18n();
  const draft = useSettingsStore((s) => s.draft);
  const loading = useSettingsStore((s) => s.loading);
  const isDirty = useSettingsStore((s) => isSettingsSectionDirty(s.settings, s.draft, "audio"));
  const error = useSettingsStore((s) => s.error);
  const updateAudio = useSettingsStore((s) => s.updateAudio);
  const save = useSettingsStore((s) => s.save);
  const load = useSettingsStore((s) => s.load);
  const [busy, setBusy] = React.useState(false);
  const [devices, setDevices] = React.useState<MediaDeviceInfo[]>([]);

  React.useEffect(() => {
    if (!draft && !loading && !error) void load();
  }, [draft, loading, error, load]);

  // Ehrliche Geräteliste: ohne Freigabe/Unterstützung bleibt sie leer → nur Default.
  React.useEffect(() => {
    let cancelled = false;
    void navigator.mediaDevices
      ?.enumerateDevices()
      .then((all) => {
        if (!cancelled) setDevices(all.filter((d) => d.kind === "audiooutput"));
      })
      .catch(() => {
        /* Lesefehler: Default-Auswahl bleibt, keine erfundenen Geräte. */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const audio = draft?.audio;

  const saveAll = async (): Promise<void> => {
    setBusy(true);
    const ok = await save("audio");
    setBusy(false);
    toast[ok ? "success" : "error"](ok ? t("settings.saved") : t("settings.saveFailed"));
  };

  if (!audio) {
    if (error !== null) {
      return (
        <Alert variant="destructive" onRetry={() => void load()} retryLabel={t("common.retry")}>
          {t("errors.loadFailed")}: <span className="break-ids">{error}</span>
        </Alert>
      );
    }
    return <p className="text-caption text-muted-foreground">{t("common.loading")}</p>;
  }

  return (
    <div className="space-y-4">
      <h2 className="text-card-title">{t("settings.audio.title")}</h2>

      <AudioCheckCard audio={audio} />

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.audio.outputDevice")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Field>
            <FieldLabel htmlFor="output-device">{t("settings.audio.outputDevice")}</FieldLabel>
            <Select
              value={audio.outputDeviceId ?? DEVICE_DEFAULT}
              onValueChange={(v) => updateAudio({ outputDeviceId: v === DEVICE_DEFAULT ? undefined : v })}
            >
              <SelectTrigger id="output-device" className="w-full max-w-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={DEVICE_DEFAULT}>{t("settings.audio.outputDeviceDefault")}</SelectItem>
                {devices.map((d) => (
                  <SelectItem key={d.deviceId} value={d.deviceId}>
                    {d.label || d.deviceId}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldHint>{t("settings.audio.outputDeviceHelp")}</FieldHint>
          </Field>

          <div className="flex items-center justify-between rounded-2xl border border-border bg-field p-3.5">
            <div>
              <FieldLabel htmlFor="monitoring" className="cursor-pointer">{t("settings.audio.monitoring")}</FieldLabel>
              <FieldHint>{t("settings.audio.monitoringHint")}</FieldHint>
            </div>
            <Switch id="monitoring" checked={audio.monitoringEnabled} onCheckedChange={(v) => updateAudio({ monitoringEnabled: v })} />
          </div>

          <div className="flex items-center justify-between rounded-2xl border border-border bg-field p-3.5">
            <div>
              <FieldLabel htmlFor="obs-routing" className="cursor-pointer">{t("settings.audio.obsRouting")}</FieldLabel>
              <FieldHint>{t("settings.audio.obsRoutingHint")}</FieldHint>
            </div>
            <Switch id="obs-routing" checked={audio.obsRoutingEnabled} onCheckedChange={(v) => updateAudio({ obsRoutingEnabled: v })} />
          </div>

          <Field>
            <FieldLabel htmlFor="preview-volume">
              {t("settings.audio.previewVolume")}: {Math.round(audio.previewVolume * 100)}%
            </FieldLabel>
            <input
              id="preview-volume"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={audio.previewVolume}
              onChange={(e) => updateAudio({ previewVolume: Number(e.target.value) })}
              className="w-full max-w-xs accent-primary"
            />
          </Field>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button busy={busy} disabled={!isDirty} onClick={() => void saveAll()}>
          {t("common.save")}
        </Button>
      </div>
    </div>
  );
}
