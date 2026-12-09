/**
 * OBS-Section (§14): WebSocket-Verbindung + Browser-Audioquelle „Cactus".
 * - Passwort wird als registriertes Secret gespeichert (nie Klartext-Anzeige).
 * - „Verbunden" erscheint erst nach Protokollerfolg (Hello/Identify/Identified).
 * - Quelle „Cactus" ist eine klar begrenzte Aktion ohne Szenen-Nebenwirkungen.
 */

import * as React from "react";
import { SecurityLockNotice } from "@/components/settings/security-lock-notice";
import { Check, Zap } from "lucide-react";
import type { SettingsValue } from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { ConnectionIndicator } from "@/components/layout/connection-indicator";
import { ReplayRoleRow } from "./replay-role-row";
import { SettingSwitchRow } from "./setting-switch-row";
import { useI18n } from "@/i18n";
import { settingsRepo } from "@/services/database/repositories/settings";
import { securityService } from "@/services/security";
import { obsClient } from "@/services/obs/client";
import { obsAudioService } from "@/services/obs/audio-source";
import type { UnconfirmedSourceError } from "@/services/obs/verify-source";
import { saveReplayGuarded } from "@/services/obs/replay-buffer";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useUiStore } from "@/stores/useUiStore";
import { useRegisterDirty } from "@/stores/useUnsavedStore";
import { statusText } from "@/lib/status-text";

export function ObsSection(): React.JSX.Element {
  const { t } = useI18n();
  const obs = useConnectionStore((s) => s.obs);
  const streamerMode = useUiStore((s) => s.streamerMode);

  const [host, setHost] = React.useState("localhost");
  const [port, setPort] = React.useState("4455");
  const [autoConnect, setAutoConnect] = React.useState(false);
  const [savedConfig, setSavedConfig] = React.useState({ host: "localhost", port: "4455", autoConnect: false });
  const [password, setPassword] = React.useState("");
  const [passwordStored, setPasswordStored] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const all: Record<string, SettingsValue> = await settingsRepo.getAll();
        if (cancelled) return;
        const nextHost = typeof all["obs.host"] === "string" ? (all["obs.host"] as string) : "localhost";
        const nextPort = typeof all["obs.port"] === "number" ? String(all["obs.port"]) : "4455";
        const nextAuto = all["obs.enabled"] === true;
        setHost(nextHost);
        setPort(nextPort);
        setAutoConnect(nextAuto);
        setSavedConfig({ host: nextHost, port: nextPort, autoConnect: nextAuto });
        const keys = await securityService.listStoredKeys();
        if (!cancelled) setPasswordStored(keys.includes("obs.password"));
      } catch {
        // Lesefehler: Felder bleiben auf Defaults, Status unten sichtbar (§06).
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const saveConfig = async (): Promise<boolean> => {
    setBusy("save");
    try {
      const nextHost = host.trim();
      const nextPortNum = Number(port) || 4455;
      const secret = password.trim();
      // Erst das Passwort: Scheitert der Tresor, bleibt die bisherige Verbindung vollständig.
      const previous = secret ? await securityService.decryptSecret("obs.password").catch(() => null) : null;
      if (secret) await securityService.encryptSecret("obs.password", secret);
      try {
        await settingsRepo.setMany([
          ["obs.host", nextHost],
          ["obs.port", nextPortNum],
          ["obs.enabled", autoConnect],
        ]);
      } catch (err) {
        // Adresse nicht gespeichert → bisheriges Passwort zurück. Gab es keines, ignoriert OBS ohne Passwortschutz das neue.
        if (previous) await securityService.encryptSecret("obs.password", previous).catch(() => undefined);
        throw err;
      }
      if (secret) {
        setPasswordStored(true);
        setPassword("");
      }
      setSavedConfig({ host: nextHost, port: String(nextPortNum), autoConnect });
      toast.success(t("common.saved"));
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const obsDirty =
    host.trim() !== savedConfig.host.trim() ||
    port.trim() !== savedConfig.port.trim() ||
    autoConnect !== savedConfig.autoConnect ||
    password.trim() !== "";

  useRegisterDirty("settings.obs", obsDirty, {
    onSave: saveConfig,
    onReset: () => {
      setHost(savedConfig.host);
      setPort(savedConfig.port);
      setAutoConnect(savedConfig.autoConnect);
      setPassword("");
    },
  });

  const connect = async (): Promise<void> => {
    // „Verbinden" liest Host/Port/Passwort aus dem Gespeicherten. Ungespeicherte
    // Eingaben (v. a. ein frisch eingetipptes Passwort) zuerst speichern —
    // sonst scheiterte der Login mit „OBS requires a password", obwohl das
    // Passwort im Feld stand (Befund Generalprobe 16.11.2026).
    if (obsDirty && !(await saveConfig())) return;
    setBusy("connect");
    try {
      await obsClient.connect(host.trim(), Number(port) || 4455);
      toast.success(t("wizard.obs.success"));
    } catch (err) {
      toast.error(`${t("wizard.obs.failed")}: ${statusText(t, err instanceof Error ? err.message : String(err))}`);
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async (): Promise<void> => {
    setBusy("disconnect");
    try {
      await obsClient.disconnect();
    } finally {
      setBusy(null);
    }
  };

  const ensureSource = async (): Promise<void> => {
    setBusy("source");
    try {
      await obsAudioService.ensureCactusAudioSource();
      // Erfolgs-Meldung, nicht der Kartentext: browserSourceBody ist die
      // statische Beschreibung derselben Karte (Befund 11.11.) — der Toast
      // „erklärte" statt zu bestätigen, und das auch noch im Wortlaut der
      // CardDescription.
      toast.success(t("overlays.obs.sourceCreated"));
    } catch (err) {
      const { unconfirmed } = (err ?? {}) as Partial<UnconfirmedSourceError>;
      if (unconfirmed) toast.error(t("overlays.obs.unconfirmed", { name: unconfirmed }));
      else toast.error(err instanceof Error ? err.message : t("overlays.obs.sourceFailed"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <h2 className="text-card-title">{t("settings.obs.title")}</h2>
      <SecurityLockNotice />
      {/* Verbindung im Aufbau des Prototyps: Statuszeile, Schalter-Zeile, drei Felder, zwei Knöpfe. */}
      <div className="space-y-3">
        <div className="rounded-2xl border border-border bg-field p-3.5">
          <ConnectionIndicator label="OBS" state={obs.state} detail={obs.detail} streamerMode={streamerMode} />
        </div>
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-field p-3.5">
          <div>
            <FieldLabel htmlFor="obs-auto-connect" className="cursor-pointer font-semibold">{t("settings.obs.autoConnect")}</FieldLabel>
            <FieldHint>{t("settings.obs.autoConnectHint")}</FieldHint>
          </div>
          <Switch id="obs-auto-connect" checked={autoConnect} onCheckedChange={setAutoConnect} />
        </div>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,2fr)]">
          <Field>
            <FieldLabel htmlFor="obs-host">{t("settings.obs.host")}</FieldLabel>
            <Input id="obs-host" value={host} onChange={(e) => setHost(e.target.value)} className="text-tech" />
          </Field>
          <Field>
            <FieldLabel htmlFor="obs-port">{t("settings.obs.port")}</FieldLabel>
            <Input id="obs-port" type="number" min={1} max={65535} value={port} onChange={(e) => setPort(e.target.value)} className="text-tech" />
          </Field>
          <Field>
            <FieldLabel htmlFor="obs-password">{t("settings.obs.password")}</FieldLabel>
            <Input
              id="obs-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={passwordStored ? "••••••••" : ""}
            />
          </Field>
        </div>
        <FieldHint>
          {t("settings.obs.passwordHint")}
          {passwordStored ? ` · ${t("settings.security.secrets.stored")}` : ""}
        </FieldHint>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" busy={busy === "save"} onClick={() => void saveConfig()}>
            <Check aria-hidden="true" className="size-4" />
            {t("common.save")}
          </Button>
          <Button size="sm" busy={busy === "connect"} onClick={() => void connect()} disabled={obs.state === "connected"}>
            <Zap aria-hidden="true" className="size-4" />
            {t("settings.obs.connect")}
          </Button>
          <Button variant="ghost" size="sm" busy={busy === "disconnect"} onClick={() => void disconnect()} disabled={obs.state !== "connected" && obs.state !== "checking"}>
            {t("settings.obs.disconnect")}
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle id="obs-browser-source" tabIndex={-1}>{t("settings.obs.browserSourceTitle")}</CardTitle>
          <CardDescription>{t("settings.obs.browserSourceBody")}</CardDescription>
        </CardHeader>
        <CardContent>
          {obs.state !== "connected" ? (
            <Alert variant="warning" className="mb-3">{t("overlays.obs.obsNotConnected")}</Alert>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <Button busy={busy === "source"} disabled={obs.state !== "connected"} onClick={() => void ensureSource()}>
              {t("settings.obs.createSource")}
            </Button>
            <AppLink className="text-label underline underline-offset-2" to="/settings/audio?focus=audio-check">
              {t("settings.audio.test.title")}
            </AppLink>
          </div>
        </CardContent>
      </Card>

      {/* Lokale Clips über den Replay-Puffer (Prototyp). */}
      <div className="space-y-3">
        <SettingSwitchRow
          settingKey="obs.saveReplayOnClip"
          id="obs-save-replay-on-clip"
          label={t("settings.obs.saveReplayOnClip")}
          hint={t("settings.obs.saveReplayOnClipHint")}
        />
        <ReplayRoleRow />
        <SettingSwitchRow
          settingKey="obs.autoStartReplayBuffer"
          id="obs-auto-start-replay"
          label={t("settings.obs.autoStartReplayBuffer")}
          hint={t("settings.obs.autoStartReplayBufferHint")}
        />
      </div>

      <ObsLiveControlsCard connected={obs.state === "connected"} />
    </div>
  );
}

function ObsLiveControlsCard({ connected }: { connected: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const [scenes, setScenes] = React.useState<string[]>([]);
  const [currentScene, setCurrentScene] = React.useState("");
  const [selectedScene, setSelectedScene] = React.useState("");
  const [busy, setBusy] = React.useState<"load" | "scene" | "replay" | null>(null);

  const loadScenes = React.useCallback(async () => {
    setBusy("load");
    try {
      const res = await obsClient.listScenes();
      setScenes(res.scenes);
      setCurrentScene(res.currentProgramSceneName);
      setSelectedScene((prev) => (res.scenes.includes(prev) ? prev : res.currentProgramSceneName || res.scenes[0] || ""));
    } catch (err) {
      toast.error(statusText(t, err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(null);
    }
  }, []);

  React.useEffect(() => {
    if (connected) {
      void loadScenes();
    }
  }, [connected, loadScenes]);

  const switchScene = async (): Promise<void> => {
    if (!selectedScene) return;
    setBusy("scene");
    try {
      await obsClient.setCurrentScene(selectedScene);
      setCurrentScene(selectedScene);
      toast.success(t("settings.obs.controls.sceneSwitched", { scene: selectedScene }));
    } catch (err) {
      toast.error(statusText(t, err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(null);
    }
  };

  const saveReplay = async (): Promise<void> => {
    setBusy("replay");
    try {
      await saveReplayGuarded("operator");
      toast.success(t("settings.obs.controls.replaySaved"));
    } catch (err) {
      toast.error(statusText(t, err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("settings.obs.controls.title")}</CardTitle>
        <CardDescription>{t("settings.obs.controls.body")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!connected ? <Alert variant="warning">{t("overlays.obs.obsNotConnected")}</Alert> : null}
        <div className="flex flex-wrap items-end gap-2">
          <Field className="min-w-48 flex-1">
            <FieldLabel htmlFor="obs-scene-select">{t("settings.obs.controls.scene")}</FieldLabel>
            <Select value={selectedScene} onValueChange={setSelectedScene} disabled={!connected || scenes.length === 0}>
              <SelectTrigger id="obs-scene-select">
                <SelectValue placeholder={currentScene || t("settings.obs.controls.noScenes")} />
              </SelectTrigger>
              <SelectContent>
                {scenes.map((scene) => (
                  <SelectItem key={scene} value={scene}>
                    {scene}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Button variant="outline" size="sm" busy={busy === "load"} disabled={!connected} onClick={() => void loadScenes()}>
            {t("settings.obs.controls.refreshScenes")}
          </Button>
          <Button size="sm" busy={busy === "scene"} disabled={!connected || !selectedScene} onClick={() => void switchScene()}>
            {t("settings.obs.controls.switchScene")}
          </Button>
        </div>
        <div>
          <Button variant="secondary" size="sm" busy={busy === "replay"} disabled={!connected} onClick={() => void saveReplay()}>
            {t("settings.obs.controls.saveReplay")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
