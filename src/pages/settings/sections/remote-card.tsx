/**
 * Handy-Fernsteuerung: eigener Listener im Heimnetz, Kopplung per QR-Code oder Code, Sitzungen, Protokoll.
 * Aus bei jedem App-Start (nichts davon wird dauerhaft "an" gespeichert); die Verbindung ist unverschlüsselt (HTTP),
 * das steht als Warnung direkt in der Karte. Freigegeben wird je Art einzeln: Sounds, Clip und Marker.
 */

import * as React from "react";
import qrcode from "qrcode-generator";
import { QrCode, Smartphone } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { settingsRepo } from "@/services/database/repositories/settings";
import {
  isAllowedRemoteHost,
  remoteService,
  type RemoteLogEntry,
  type RemotePairing,
  type RemoteSession,
  type RemoteStatus,
} from "@/services/devices/remote";

const POLL_MS = 3000;

/** QR-Code als SVG aus Rechtecken (kein innerHTML). */
function QrSvg({ text, label }: { text: string; label: string }): React.JSX.Element {
  const cells = React.useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    const dark: Array<[number, number]> = [];
    for (let r = 0; r < count; r += 1) for (let c = 0; c < count; c += 1) if (qr.isDark(r, c)) dark.push([r, c]);
    return { count, dark };
  }, [text]);
  const quiet = 3;
  const size = cells.count + quiet * 2;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} className="size-48 rounded-lg bg-white" shapeRendering="crispEdges">
      {cells.dark.map(([r, c]) => (
        <rect key={`${r}-${c}`} x={c + quiet} y={r + quiet} width={1} height={1} fill="#000" />
      ))}
    </svg>
  );
}

export function RemoteCard(): React.JSX.Element {
  const { t } = useI18n();
  const [status, setStatus] = React.useState<RemoteStatus | null>(null);
  const [host, setHost] = React.useState("");
  const [sound, setSound] = React.useState(false);
  const [clipMarker, setClipMarker] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [pairing, setPairing] = React.useState<RemotePairing | null>(null);
  const [nowMs, setNowMs] = React.useState(Date.now());
  const [sessions, setSessions] = React.useState<RemoteSession[]>([]);
  const [log, setLog] = React.useState<RemoteLogEntry[]>([]);

  // Gespeicherte Freigaben und Adresse laden; ohne gespeicherte Adresse die erkannte Heimnetz-Adresse vorschlagen.
  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const all = await settingsRepo.getAll();
        if (cancelled) return;
        setSound(all["devices.remote.sound"] === true);
        setClipMarker(all["devices.remote.clipMarker"] === true);
        const saved = all["devices.remote.bindHost"];
        if (typeof saved === "string" && saved !== "") setHost(saved);
        else {
          const detected = await remoteService.detectIp();
          if (!cancelled && detected) setHost(detected);
        }
      } catch {
        /* Anzeige bleibt leer; Starten meldet echte Fehler */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const refresh = React.useCallback(async () => {
    try {
      const next = await remoteService.status();
      setStatus(next);
      if (next.running) {
        setSessions(await remoteService.sessions());
        setLog(await remoteService.log());
      } else {
        setSessions([]);
      }
    } catch {
      /* nächster Takt versucht es erneut */
    }
  }, []);

  React.useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      setNowMs(Date.now());
      void refresh();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const hostValid = isAllowedRemoteHost(host);
  const running = status?.running === true;
  const pairingLive = pairing !== null && pairing.expiresAtMs > nowMs;

  const run = async (job: () => Promise<void>): Promise<void> => {
    setBusy(true);
    try {
      await job();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      void refresh();
    }
  };

  const toggleRunning = (): Promise<void> =>
    run(async () => {
      if (running) {
        await remoteService.stop();
        setPairing(null);
        return;
      }
      await settingsRepo.setMany([["devices.remote.bindHost", host.trim()]]);
      await remoteService.start(host.trim(), sound, clipMarker);
    });

  const setPermission = (kind: "sound" | "clipMarker", value: boolean): Promise<void> =>
    run(async () => {
      const key = kind === "sound" ? "devices.remote.sound" : "devices.remote.clipMarker";
      await settingsRepo.setMany([[key, value]]);
      const nextSound = kind === "sound" ? value : sound;
      const nextClip = kind === "clipMarker" ? value : clipMarker;
      if (kind === "sound") setSound(value);
      else setClipMarker(value);
      if (running) await remoteService.setPermissions(nextSound, nextClip);
    });

  const showPairing = (): Promise<void> =>
    run(async () => {
      setPairing(await remoteService.pairing());
      setNowMs(Date.now());
    });

  const secondsLeft = pairing ? Math.max(0, Math.round((pairing.expiresAtMs - nowMs) / 1000)) : 0;
  const time = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Smartphone aria-hidden="true" className="size-5" />
          {t("settings.localControl.remote.title")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-caption text-muted-foreground">{t("settings.localControl.remote.intro")}</p>
        <Alert variant="warning">{t("settings.localControl.remote.warning")}</Alert>

        <fieldset className="space-y-2" disabled={busy}>
          <legend className="text-label font-semibold">{t("settings.localControl.remote.allowTitle")}</legend>
          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-border bg-field px-3.5 py-2.5 text-sm font-medium">
            <span>{t("settings.localControl.remote.allowSound")}</span>
            <Switch checked={sound} onCheckedChange={(v) => void setPermission("sound", v)} aria-label={t("settings.localControl.remote.allowSound")} />
          </label>
          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-border bg-field px-3.5 py-2.5 text-sm font-medium">
            <span>{t("settings.localControl.remote.allowClipMarker")}</span>
            <Switch checked={clipMarker} onCheckedChange={(v) => void setPermission("clipMarker", v)} aria-label={t("settings.localControl.remote.allowClipMarker")} />
          </label>
          <FieldHint>{t("settings.localControl.remote.allowHint")}</FieldHint>
        </fieldset>

        <Field>
          <FieldLabel htmlFor="remote-host">{t("settings.localControl.remote.address")}</FieldLabel>
          <div className="flex flex-wrap items-center gap-2">
            <Input id="remote-host" value={host} onChange={(e) => setHost(e.target.value)} disabled={running || busy} inputMode="decimal" placeholder="192.168.1.20" className="max-w-[14rem]" aria-invalid={host !== "" && !hostValid} />
            <Button type="button" onClick={() => void toggleRunning()} disabled={busy || (!running && !hostValid)} variant={running ? "outline" : "default"}>
              {running ? t("settings.localControl.remote.stop") : t("settings.localControl.remote.start")}
            </Button>
          </div>
          {host !== "" && !hostValid ? (
            <p role="alert" className="text-caption text-destructive-text">{t("settings.localControl.remote.addressInvalid")}</p>
          ) : (
            <FieldHint>{t("settings.localControl.remote.addressHint")}</FieldHint>
          )}
        </Field>

        {running && status?.url ? (
          <div className="space-y-3 rounded-2xl border border-border bg-field p-3">
            <p className="text-sm">
              {t("settings.localControl.remote.runningAt")} <span className="break-ids font-mono">{status.url}</span>
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => void showPairing()} disabled={busy}>
                <QrCode aria-hidden="true" className="size-3.5" />
                {t("settings.localControl.remote.pairNew")}
              </Button>
            </div>
            {pairing && pairingLive ? (
              <div className="flex flex-wrap items-center gap-4">
                <QrSvg text={pairing.url} label={t("settings.localControl.remote.qrLabel")} />
                <div className="space-y-1 text-sm">
                  <p>{t("settings.localControl.remote.codeIs")}</p>
                  <p className="font-mono text-2xl tracking-widest" data-testid="remote-code">{pairing.code}</p>
                  <p className="text-caption text-muted-foreground">{t("settings.localControl.remote.codeExpires", { seconds: String(secondsLeft) })}</p>
                  <p className="text-caption text-muted-foreground">{t("settings.localControl.remote.codeHow")}</p>
                </div>
              </div>
            ) : null}

            <div>
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-medium">{t("settings.localControl.remote.devices", { count: String(sessions.length) })}</h4>
                {sessions.length > 0 ? (
                  <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void run(async () => void (await remoteService.revoke()))}>
                    {t("settings.localControl.remote.endAll")}
                  </Button>
                ) : null}
              </div>
              {sessions.length === 0 ? (
                <p className="text-caption text-muted-foreground">{t("settings.localControl.remote.noDevices")}</p>
              ) : (
                <ul className="space-y-1.5" aria-label={t("settings.localControl.remote.devicesLabel")}>
                  {sessions.map((s) => (
                    <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span>
                        <span className="font-mono">{s.ip}</span> · {t("settings.localControl.remote.idle", { minutes: String(Math.floor(s.idleSecs / 60)) })}
                      </span>
                      <Button type="button" variant="outline" size="sm" disabled={busy} aria-label={t("settings.localControl.remote.endFor", { ip: s.ip })} onClick={() => void run(async () => void (await remoteService.revoke(s.id)))}>
                        {t("settings.localControl.remote.end")}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <h4 className="mb-1 text-sm font-medium">{t("settings.localControl.remote.logTitle")}</h4>
              {log.length === 0 ? (
                <p className="text-caption text-muted-foreground">{t("settings.localControl.remote.logEmpty")}</p>
              ) : (
                <ul className="max-h-48 space-y-1 overflow-y-auto text-caption" aria-label={t("settings.localControl.remote.logTitle")}>
                  {log.slice(0, 20).map((entry, i) => (
                    <li key={`${entry.atMs}-${i}`} className="flex flex-wrap gap-x-2">
                      <span className="tabular-nums text-muted-foreground">{time(entry.atMs)}</span>
                      <span className="font-medium">{t(`settings.localControl.remote.kinds.${entry.kind}`)}</span>
                      <span className="break-ids text-muted-foreground">{entry.detail}{entry.ip ? ` · ${entry.ip}` : ""}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
