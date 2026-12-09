/**
 * Accounts-Section (§11): Twitch + YouTube verbinden.
 * - Twitch: Device-Code-Flow (Hauptweg Desktop) — Code + Bestätigungsseite,
 *   ehrliche Poll-Zustände (pending/success/expired/denied).
 * - „Token gespeichert ≠ verbunden": Zustände kommen aus dem ConnectionStore.
 * - YouTube: nur Chat-Anzeige; keine Befehls-/Loyalitäts-/Bits-Pfade (§11).
 * - Secrets (Tokens) laufen ausschließlich über den Security-Service (§10).
 */

import * as React from "react";
import { ChevronDown, Copy, ExternalLink, KeyRound, LogIn, LogOut } from "lucide-react";
import type { SettingsValue } from "@cactus/contracts";
import { cn, copyToClipboard } from "@/lib/utils";
import { Alert } from "@/components/ui/alert";
import { Badge, connectionBadgeStatus, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { CONNECTION_TINT, ConnectionBrandIcon } from "@/components/dashboard/deck-connection";
import { useI18n } from "@/i18n";
import { isPlatformLocked } from "@/lib/platform-locks";
import { appService } from "@/services/app";
import { settingsRepo } from "@/services/database/repositories/settings";
import { TOKEN_GENERATOR_CLIENT_ID, twitchAuth, type DeviceFlowOptions, type DeviceFlowSession, type TwitchTokenSource } from "@/services/twitch/auth";
import { twitchConnection } from "@/services/twitch/connection";
import { youtubeAuth } from "@/services/youtube/auth";
import { youtubeChat } from "@/services/youtube/chat";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useUiStore } from "@/stores/useUiStore";
import { useRegisterDirty } from "@/stores/useUnsavedStore";
import { checkTwitchTokenNow } from "@/hooks/use-twitch-token";
import { SecurityLockNotice } from "@/components/settings/security-lock-notice";
import { TokenSourceChoice, tokenImportError } from "@/components/settings/token-source-choice";
import { TwitchRightsPanel } from "@/components/settings/twitch-rights-panel";
import { statusText } from "@/lib/status-text";

export function AccountsSection(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="space-y-3">
      <SecurityLockNotice />
      <p className="text-caption text-muted-foreground">{t("settings.accounts.intro")}</p>
      <PlatformConnection
        title={t("settings.accounts.twitchTitle")}
        configKeyClientId="twitch.clientId"
        configKeyChannel="twitch.channelName"
        beginDeviceFlow={(clientId, channel, signal, options) => twitchAuth.beginDeviceFlow(clientId, channel, signal, options)}
        disconnect={() => twitchAuth.disconnect().then(() => void checkTwitchTokenNow())}
        note={t("wizard.twitch.scopesNote")}
        connectionPart="twitch"
        clientIdKey="wizard.twitch.clientId"
        clientIdHintKey="wizard.twitch.clientIdHint"
        deviceFlowWaitingKey="wizard.twitch.waiting"
        deviceFlowOpenVerificationKey="wizard.twitch.openVerification"
        deviceFlowSuccessKey="wizard.twitch.success"
      />
      {isPlatformLocked("youtube") ? (
        <LockedPlatform title={t("settings.accounts.youtubeTitle")} />
      ) : (
      <PlatformConnection
        title={t("settings.accounts.youtubeTitle")}
        configKeyClientId="youtube.clientId"
        configKeyChannel="youtube.channelId"
        authorize={(clientId, channel, signal) => youtubeAuth.authorize(clientId, signal, channel)}
        disconnect={() => youtubeAuth.disconnect()}
        note={t("settings.accounts.youtubeNote")}
        connectionPart="youtube"
        clientIdKey="wizard.youtube.clientId"
        clientIdHintKey="wizard.youtube.clientIdHint"
        deviceFlowWaitingKey="wizard.youtube.waiting"
        deviceFlowSuccessKey="wizard.youtube.success"
      />
      )}
    </div>
  );
}

/** Ausgegraute Karte für eine noch gesperrte Plattform: nichts einzurichten. */
function LockedPlatform({ title }: { title: string }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <section aria-labelledby="youtube-connection-title">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-xl border border-border bg-field px-3.5 py-2.5 opacity-60 grayscale">
        <div className="flex min-w-0 flex-[1_1_10rem] items-center gap-2.5">
          <span className={cn(CONNECTION_TINT.youtube, "inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--tint-f)]")}>
            <ConnectionBrandIcon provider="youtube" className="size-4" />
          </span>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 id="youtube-connection-title" className="text-[length:13.5px] font-semibold">{title}</h3>
            <Badge variant="neutral">{t("common.comingLater")}</Badge>
          </div>
        </div>
        <Button variant="outline" size="sm" disabled>
          {t("settings.accounts.configure", { name: title })}
        </Button>
      </div>
    </section>
  );
}

/**
 * Device-Flow-Verifizierung im SYSTEMBROWSER öffnen (A1-Regel, §11):
 * `<a target="_blank">` ist im Tauri-WebView unzuverlässig — der Wizard
 * macht es mit appService.openExternalUrl vor, hier identisch.
 */
async function openVerificationUrl(
  url: string,
  copy?: { code: string; copiedMessage: string },
): Promise<void> {
  if (copy) {
    const copied = await copyToClipboard(copy.code);
    if (copied) toast.success(copy.copiedMessage);
  }
  try {
    await appService.openExternalUrl(url);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : String(err));
  }
}

interface PlatformConnectionProps {
  title: string;
  configKeyClientId: string;
  configKeyChannel: string;
  beginDeviceFlow?: (clientId: string, channel: string, signal: AbortSignal, options?: DeviceFlowOptions) => Promise<DeviceFlowSession>;
  authorize?: (clientId: string, channel: string, signal: AbortSignal) => Promise<void>;
  disconnect: () => Promise<void>;
  note: string;
  connectionPart: "twitch" | "youtube";
  clientIdKey: string;
  clientIdHintKey: string;
  deviceFlowWaitingKey: string;
  deviceFlowOpenVerificationKey?: string;
  deviceFlowSuccessKey: string;
}

function PlatformConnection({
  title,
  configKeyClientId,
  configKeyChannel,
  beginDeviceFlow,
  authorize,
  disconnect,
  note,
  connectionPart,
  clientIdKey,
  clientIdHintKey,
  deviceFlowWaitingKey,
  deviceFlowOpenVerificationKey,
  deviceFlowSuccessKey,
}: PlatformConnectionProps): React.JSX.Element {
  const { t } = useI18n();
  const streamerMode = useUiStore((s) => s.streamerMode);
  const twitch = useConnectionStore((state) => connectionPart === "twitch" ? state.twitch : null);
  const connection = useConnectionStore((state) => connectionPart === "twitch" ? state.twitch.chat : state.youtube.chat);

  const [editorOpen, setEditorOpen] = React.useState(false);
  // Klick auf das Verbindungs-Icon der Seitenleiste öffnet direkt den passenden Editor (Token neu eingeben).
  const editorRequest = useUiStore((state) => state.accountEditorRequest);
  React.useEffect(() => {
    if (editorRequest !== connectionPart) return;
    setEditorOpen(true);
    useUiStore.getState().requestAccountEditor(null);
  }, [editorRequest, connectionPart]);
  const [clientId, setClientId] = React.useState("");
  const [channel, setChannel] = React.useState("");
  const [savedConfig, setSavedConfig] = React.useState({ clientId: "", channel: "" });
  const [loaded, setLoaded] = React.useState(false);
  const [busyAction, setBusyAction] = React.useState<"save" | "flow" | "disconnect" | "manual" | null>(null);
  const actionBusy = busyAction !== null && busyAction !== "flow";
  const [flow, setFlow] = React.useState<DeviceFlowSession | null>(null);
  const [flowState, setFlowState] = React.useState<"idle" | "waiting" | "success" | "expired" | "denied" | "error">("idle");
  const [flowError, setFlowError] = React.useState<string | null>(null);
  const [manualOpen, setManualOpen] = React.useState(false);
  const [manualAccessToken, setManualAccessToken] = React.useState("");
  const [manualRefreshToken, setManualRefreshToken] = React.useState("");
  const [manualClientId, setManualClientId] = React.useState("");
  // Bewusst ohne Vorauswahl: Die Herkunft bestimmt, wohin das Refresh-Token geht.
  const [manualSource, setManualSource] = React.useState<TwitchTokenSource | "">("");
  const envDefaultClientId = typeof import.meta.env.VITE_TWITCH_CLIENT_ID === "string" ? import.meta.env.VITE_TWITCH_CLIENT_ID.trim() : "";
  const effectiveClientId = clientId.trim() || (connectionPart === "twitch" ? envDefaultClientId : "");
  // Die Client-ID der gemeinsamen Generator-App taugt nicht für den Gerätecode: ihre Tokens erneuert nur der Dienst.
  const generatorApp = connectionPart === "twitch" && effectiveClientId === TOKEN_GENERATOR_CLIENT_ID;

  const aliveRef = React.useRef(true);
  const authorizationRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      authorizationRef.current?.abort();
    };
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    void settingsRepo.getAll().then((all: Record<string, SettingsValue>) => {
      if (cancelled) return;
      const loadedClientId = typeof all[configKeyClientId] === "string" ? (all[configKeyClientId] as string) : "";
      const loadedChannel = typeof all[configKeyChannel] === "string" ? (all[configKeyChannel] as string) : "";
      setClientId(loadedClientId);
      setChannel(loadedChannel);
      setSavedConfig({ clientId: loadedClientId, channel: loadedChannel });
      setLoaded(true);
    }).catch(() => {
      if (!cancelled) setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [configKeyClientId, configKeyChannel]);

  const copyDeviceCode = async (code: string): Promise<void> => {
    const ok = await copyToClipboard(code);
    toast[ok ? "success" : "error"](ok ? t("common.copied") : t("common.copyFailed"));
  };

  const saveConfig = async (): Promise<boolean> => {
    if (actionBusy) return false;
    setBusyAction("save");
    try {
      const nextClientId = clientId.trim();
      const nextChannel = channel.trim();
      await settingsRepo.setMany([
        [configKeyClientId, nextClientId],
        [configKeyChannel, nextChannel],
      ]);
      setSavedConfig({ clientId: nextClientId, channel: nextChannel });
      if (connectionPart === "twitch" && twitchConnection.isRunning()) await twitchConnection.start();
      toast.success(t("common.saved"));
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
      return false;
    } finally {
      setBusyAction((current) => (current === "save" ? null : current));
    }
  };

  const accountsDirty =
    loaded &&
    (clientId.trim() !== savedConfig.clientId.trim() ||
      channel.trim() !== savedConfig.channel.trim() ||
      manualAccessToken.trim() !== "" ||
      manualRefreshToken.trim() !== "");

  useRegisterDirty(`settings.accounts.${connectionPart}`, accountsDirty, {
    onSave: async () => {
      if (clientId.trim() !== savedConfig.clientId.trim() || channel.trim() !== savedConfig.channel.trim()) {
        return saveConfig();
      }
      return true;
    },
    onReset: () => {
      setClientId(savedConfig.clientId);
      setChannel(savedConfig.channel);
      setManualAccessToken("");
      setManualRefreshToken("");
    },
  });

  const startFlow = async (options?: DeviceFlowOptions): Promise<void> => {
    if (!effectiveClientId || busyAction !== null || generatorApp) return;
    setBusyAction("flow");
    setFlowError(null);
    setFlow(null);
    const controller = new AbortController();
    authorizationRef.current = controller;
    try {
      if (authorize) {
        setFlowState("waiting");
        await authorize(effectiveClientId, channel, controller.signal);
        if (!aliveRef.current || controller.signal.aborted || authorizationRef.current !== controller) return;
        setSavedConfig({ clientId: effectiveClientId, channel: channel.trim() });
        setFlowState("success");
        void youtubeChat.start().catch(() => undefined);
        return;
      }
      if (!beginDeviceFlow) return;
      const session = await beginDeviceFlow(effectiveClientId, channel, controller.signal, options);
      if (!aliveRef.current || controller.signal.aborted || authorizationRef.current !== controller) return;
      setFlow(session);
      setFlowState("waiting");
      // Poll-Schleife: endet bei success/expired/denied — keine simulierten Zustände.
      for (;;) {
        const result = await session.poll();
        if (!aliveRef.current || controller.signal.aborted || authorizationRef.current !== controller) return;
        if (result.status === "pending") continue;
        if (result.status === "success") {
          setFlowState("success");
          const resolvedChannel = result.channelName ?? channel.trim();
          setClientId((current) => current === clientId ? effectiveClientId : current);
          setChannel(resolvedChannel);
          setSavedConfig({ clientId: effectiveClientId, channel: resolvedChannel });
          if (connectionPart === "twitch") {
            await twitchConnection.start();
            void checkTwitchTokenNow(); // Ablaufanzeige sofort aktualisieren
          }
        } else {
          setFlowState(result.status);
        }
        break;
      }
    } catch (err) {
      if (!aliveRef.current || controller.signal.aborted || authorizationRef.current !== controller) return;
      setFlowState("error");
      setFlowError(err instanceof Error ? err.message : String(err));
    } finally {
      if (authorizationRef.current === controller) {
        authorizationRef.current = null;
        setBusyAction((current) => (current === "flow" ? null : current));
      }
    }
  };

  const disconnectAll = async (): Promise<void> => {
    if (actionBusy) return;
    authorizationRef.current?.abort();
    authorizationRef.current = null;
    setBusyAction("disconnect");
    try {
      if (connectionPart === "twitch") await twitchConnection.stop();
      else youtubeChat.stop();
      await disconnect();
      setFlow(null);
      setFlowState("idle");
      // NUR die eigene Plattform zurücksetzen (Befund 11.11.): resetAll() löschte
      // bei einer Twitch-/YouTube-Abmeldung auch die OBS- und Deck-Zustände —
      // deren Indikatoren meldeten dann „nicht verbunden", obwohl die Verbindung
      // stand (§11: jeder Zustand einzeln ehrlich).
      const conn = useConnectionStore.getState();
      if (connectionPart === "twitch") {
        conn.setTwitch("chat", "not-configured", "disconnected");
        conn.setTwitch("events", "not-configured", "disconnected");
        conn.setTwitch("api", "not-configured", "disconnected");
      } else {
        conn.setYoutube("chat", "not-configured", "disconnected");
      }
      toast.success(t("common.saved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.generic"));
    } finally {
      setBusyAction((current) => (current === "disconnect" ? null : current));
    }
  };

  const editorId = `${connectionPart}-connection-editor`;
  const hasConfig = Boolean(savedConfig.clientId || savedConfig.channel);
  const canManage = hasConfig || connection.state !== "not-configured";
  const showDisconnect = editorOpen || busyAction === "flow" || busyAction === "disconnect" || connection.state !== "not-configured";

  return (
    <section aria-labelledby={`${connectionPart}-connection-title`} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-xl border border-border bg-field px-3.5 py-2.5">
        <div className="flex min-w-0 flex-[1_1_10rem] items-center gap-2.5">
          <span className={cn(CONNECTION_TINT[connectionPart], "inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--tint-f)]")}>
            <ConnectionBrandIcon provider={connectionPart} className="size-4" />
          </span>
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h3 id={`${connectionPart}-connection-title`} className="text-[length:13.5px] font-semibold">{title}</h3>
              <StatusBadge status={connectionBadgeStatus(connection.state)} label={t(`states.${connection.state}`)} />
            </div>
            {savedConfig.channel && !streamerMode ? (
              <p className="break-ids text-xs text-muted-foreground">
                {t("settings.accounts.configuredChannel", { name: savedConfig.channel })}
              </p>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {showDisconnect ? (
            <Button variant="ghost" size="sm" busy={busyAction === "disconnect"} disabled={actionBusy} onClick={() => void disconnectAll()}>
              <LogOut aria-hidden="true" className="size-4" />
              {t("settings.accounts.disconnect")}
            </Button>
          ) : null}
          <Button
            variant={canManage ? "outline" : "default"}
            size="sm"
            aria-expanded={editorOpen}
            aria-controls={editorId}
            onClick={() => setEditorOpen((value) => !value)}
          >
            {t(canManage ? "settings.accounts.manage" : "settings.accounts.configure", { name: title })}
            <ChevronDown aria-hidden="true" className={cn("size-4", editorOpen && "rotate-180")} />
          </Button>
        </div>
      </div>

      <div id={editorId} hidden={!editorOpen} className="space-y-3 rounded-2xl border border-border bg-field p-3.5">
        <p className="text-caption text-muted-foreground">{note}</p>
        {streamerMode ? <Alert variant="info">{t("settings.accounts.streamerLocked")}</Alert> : null}
        {connection.detail && !streamerMode ? (
          <p className="break-ids text-caption text-muted-foreground">
            {/* Rohe Zustandswörter („disconnected“) nie unübersetzt anzeigen. */}
            {connection.detail === connection.state ? t(`states.${connection.state}`) : statusText(t, connection.detail)}
          </p>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={`${connectionPart}-clientid`}>{t(clientIdKey)}</FieldLabel>
            <Input
              id={`${connectionPart}-clientid`}
              value={streamerMode ? "••••••" : clientId}
              // Im Streamer-Modus ist der Wert maskiert — ein editierbares Feld
              // schrieb beim Tippen „••••••" in den State und Speichern
              // persistierte die Maskierung als echte Client-ID (Befund 11.11.).
              readOnly={streamerMode}
              onChange={(e) => setClientId(e.target.value)}
              className="text-tech"
            />
            <FieldHint>{t(generatorApp ? "settings.accounts.generatorClientIdHint" : clientIdHintKey)}</FieldHint>
          </Field>
          <Field>
            <FieldLabel htmlFor={`${connectionPart}-channel`}>{t("settings.accounts.channel")}</FieldLabel>
            <Input id={`${connectionPart}-channel`} value={channel} onChange={(e) => setChannel(e.target.value)} />
          </Field>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" busy={busyAction === "save"} disabled={actionBusy || !loaded} onClick={() => void saveConfig()}>
            {t("common.save")}
          </Button>
          <Button size="sm" busy={busyAction === "flow" && flowState === "waiting"} onClick={() => void startFlow()} disabled={!effectiveClientId || busyAction !== null || !loaded || generatorApp}>
            <LogIn aria-hidden="true" className="size-4" />
            {t(authorize ? "wizard.youtube.authorize" : "settings.accounts.deviceCodeStart")}
          </Button>
        </div>
        {generatorApp ? <p className="text-caption text-muted-foreground">{t("settings.accounts.generatorDeviceNote")}</p> : null}

        {connectionPart === "twitch" ? (
          <TwitchRightsPanel
            refreshKey={flowState}
            disabled={!effectiveClientId || busyAction !== null || !loaded || generatorApp}
            onRequest={(options) => void startFlow(options)}
            onOpenGenerator={() => void openVerificationUrl("https://twitchtokengenerator.com/")}
          />
        ) : null}

        {connectionPart === "twitch" ? (
          <div className="space-y-2 border-t border-border/60 pt-2">
            <button
              type="button"
              onClick={() => setManualOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 text-caption font-medium text-muted-foreground hover:text-foreground"
              aria-expanded={manualOpen}
            >
              <KeyRound aria-hidden="true" className="size-3.5" />
              {t("settings.accounts.manual.toggle")}
            </button>
            {manualOpen ? (
              <div className="space-y-3 rounded-2xl border border-border/70 bg-secondary/25 p-3">
                <p className="text-caption text-muted-foreground">{t("settings.accounts.manual.hint")}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void openVerificationUrl("https://twitchtokengenerator.com/")}
                >
                  <ExternalLink aria-hidden="true" className="size-3.5" />
                  {t("settings.accounts.manual.openGenerator")}
                </Button>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="twitch-manual-access">{t("settings.accounts.manual.accessToken")}</FieldLabel>
                    <Input
                      id="twitch-manual-access"
                      type="password"
                      value={manualAccessToken}
                      readOnly={streamerMode}
                      placeholder={t("settings.accounts.manual.accessTokenPlaceholder")}
                      onChange={(e) => setManualAccessToken(e.target.value)}
                      className="text-tech"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="twitch-manual-refresh">{t("settings.accounts.manual.refreshToken")}</FieldLabel>
                    <Input
                      id="twitch-manual-refresh"
                      type="password"
                      value={manualRefreshToken}
                      readOnly={streamerMode}
                      placeholder={t("settings.accounts.manual.refreshTokenPlaceholder")}
                      onChange={(e) => setManualRefreshToken(e.target.value)}
                      className="text-tech"
                    />
                  </Field>
                  <Field className="sm:col-span-2">
                    <FieldLabel htmlFor="twitch-manual-clientid">{t("settings.accounts.manual.clientId")}</FieldLabel>
                    <Input
                      id="twitch-manual-clientid"
                      value={streamerMode ? "••••••" : manualClientId}
                      readOnly={streamerMode}
                      placeholder={t("settings.accounts.manual.clientIdPlaceholder")}
                      onChange={(e) => setManualClientId(e.target.value)}
                      className="text-tech"
                    />
                    <FieldHint>{t("settings.accounts.manual.clientIdHint")}</FieldHint>
                  </Field>
                </div>
                <TokenSourceChoice value={manualSource} onChange={setManualSource} disabled={streamerMode} />
                <Button
                  size="sm"
                  busy={busyAction === "manual"}
                  disabled={!manualAccessToken.trim() || !manualSource || actionBusy || !loaded || streamerMode}
                  onClick={async () => {
                    if (!manualAccessToken.trim() || !manualSource || actionBusy) return;
                    authorizationRef.current?.abort();
                    authorizationRef.current = null;
                    setFlow(null);
                    setFlowState("idle");
                    setBusyAction("manual");
                    setFlowError(null);
                    try {
                      const imported = await twitchAuth.importManualTokens({
                        accessToken: manualAccessToken,
                        refreshToken: manualRefreshToken,
                        source: manualSource,
                        // Nur das eigene Feld zählt: leer = die Client-ID wird aus dem Token erkannt.
                        clientId: manualClientId,
                        channelName: channel,
                      });
                      if (!aliveRef.current) return;
                      setClientId(imported.clientId);
                      setChannel(imported.channelName);
                      setSavedConfig({ clientId: imported.clientId, channel: imported.channelName });
                      setManualAccessToken("");
                      setManualRefreshToken("");
                      setManualClientId("");
                      setFlowState("success");
                      await twitchConnection.start();
                      void checkTwitchTokenNow(); // Ablaufanzeige sofort aktualisieren
                      toast.success(t("settings.accounts.manual.success", { name: imported.channelName }));
                    } catch (err) {
                      if (!aliveRef.current) return;
                      setFlowState("error");
                      setFlowError(tokenImportError(err, t));
                    } finally {
                      setBusyAction((current) => (current === "manual" ? null : current));
                    }
                  }}
                >
                  <KeyRound aria-hidden="true" className="size-4" />
                  {t("settings.accounts.manual.submit")}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {twitch ? (
          <div className="flex flex-wrap gap-2 pt-1">
            <Badge variant="outline">{t("dashboard.connections.twitchChat")}: {t(`states.${twitch.chat.state}`)}</Badge>
            <Badge variant="outline">{t("dashboard.connections.twitchEvents")}: {t(`states.${twitch.events.state}`)}</Badge>
            <Badge variant="outline">{t("dashboard.connections.twitchApi")}: {t(`states.${twitch.api.state}`)}</Badge>
          </div>
        ) : null}
      </div>

      {authorize && flowState === "waiting" ? (
        <Alert variant="info">
          {t(deviceFlowWaitingKey)}
          <Button variant="ghost" size="sm" onClick={() => {
            authorizationRef.current?.abort();
            setFlowState("idle");
            setBusyAction((current) => (current === "flow" ? null : current));
          }}>{t("common.cancel")}</Button>
        </Alert>
      ) : null}
      {flow && flowState === "waiting" ? (
        <Alert variant="info">
          <p className="font-medium">{t(deviceFlowWaitingKey)}</p>
          <p className="mt-1">
            {/* „Dein Code" ist plattformneutral (gilt für Twitch wie Google) —
                ein eigener YouTube-Key wäre Duplikattext, bewusst geteilt. */}
            {t("wizard.twitch.codeLabel")}:{" "}
            <code
              onClick={() => void copyDeviceCode(flow.userCode)}
              title={t("wizard.twitch.copyCode")}
              className="cursor-pointer select-all rounded bg-muted px-2.5 py-1 font-mono text-label font-semibold text-tech tracking-widest hover:bg-secondary"
            >
              {flow.userCode}
            </code>
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => void copyDeviceCode(flow.userCode)}>
              <Copy aria-hidden="true" className="size-3.5" />
              {t("wizard.twitch.copyCode")}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => void openVerificationUrl(flow.verificationUri, { code: flow.userCode, copiedMessage: t("common.copied") })}
            >
              <ExternalLink aria-hidden="true" className="size-3.5" />
              {t(deviceFlowOpenVerificationKey ?? "wizard.twitch.openVerification")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                authorizationRef.current?.abort();
                setFlow(null);
                setFlowState("idle");
                setBusyAction((current) => (current === "flow" ? null : current));
              }}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </Alert>
      ) : null}
      {flowState === "success" ? <Alert variant="success">{t(deviceFlowSuccessKey, { name: channel || "?" })}</Alert> : null}
      {/* „Anmeldung fehlgeschlagen — Code abgelaufen oder abgelehnt" nennt keine
          Plattform und gilt für beide Flows identisch. */}
      {flowState === "expired" ? <Alert variant="warning">{t("wizard.twitch.failed")}</Alert> : null}
      {flowState === "denied" ? <Alert variant="destructive">{t("wizard.twitch.failed")}</Alert> : null}
      {flowState === "error" && flowError ? <Alert variant="destructive"><span className="break-ids">{flowError}</span></Alert> : null}
    </section>
  );
}
