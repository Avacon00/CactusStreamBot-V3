import * as React from "react";
import type { DiscordNotificationEvent, SettingsValue } from "@cactus/contracts";
import { tokenImportError } from "@/components/settings/token-source-choice";
import { useI18n } from "@/i18n";
import {
  readWizardCheckpoint,
  wizardSteps,
  WIZARD_PLATFORMS,
  type WizardExit,
  type WizardOptionalStep,
  type WizardPlatform,
  type WizardProgress,
  type WizardStep,
} from "@/lib/wizard-progress";
import { settingsRepo } from "@/services/database/repositories/settings";
import { discordService, validateDiscordWebhookUrl } from "@/services/discord";
import { obsClient } from "@/services/obs/client";
import { securityService } from "@/services/security";
import { twitchApi } from "@/services/twitch/api";
import { normalizeChannelName, twitchAuth, type DeviceFlowSession, type TwitchTokenSource } from "@/services/twitch/auth";
import { twitchConnection } from "@/services/twitch/connection";
import { youtubeAuth } from "@/services/youtube/auth";
import { youtubeChat } from "@/services/youtube/chat";

export const WIZARD_DISCORD_EVENTS: DiscordNotificationEvent[] = ["stream-live", "stream-offline", "giveaway-winner", "song-request"];
export const WIZARD_MIN_PASSWORD_LENGTH = 8;

type AuthorizationPlatform = "twitch" | "youtube";
type Action = "step" | "save" | "security" | "obs" | AuthorizationPlatform | "test" | "defer" | "finish";
type Checkpoint = ReturnType<typeof readWizardCheckpoint>;
type Settings = Record<string, SettingsValue>;
type SettingEntry = [string, SettingsValue];
type ProviderCheck = { variant: "info" | "success" | "destructive"; key: string; detail?: string };

const initialFields = {
  password: "",
  passwordRepeat: "",
  twitchClientId: "",
  twitchChannel: "",
  twitchAccessToken: "",
  twitchRefreshToken: "",
  /** Herkunft des eingefügten Tokens; leer = noch nicht gewählt. */
  twitchTokenSource: "" as TwitchTokenSource | "",
  youtubeClientId: "",
  youtubeChannelId: "",
  obsHost: "localhost",
  obsPort: "4455",
  obsPassword: "",
  discordEnabled: false,
  discordUrl: "",
  discordEvents: [] as DiscordNotificationEvent[],
};

function textSetting(settings: Settings, key: string): string {
  const value = settings[key];
  return typeof value === "string" ? value : "";
}

function obsHostOnly(host: string): boolean {
  return /^[a-zA-Z0-9.-]+$/.test(host) || /^\[[a-fA-F0-9:.]+\]$/.test(host);
}

export function useWizardSetup(onExit: (outcome: WizardExit) => void) {
  const { t } = useI18n();
  const [checkpoint, setCheckpoint] = React.useState<Checkpoint | null>(null);
  const [fields, setFields] = React.useState(initialFields);
  const [saved, setSaved] = React.useState<Settings>({});
  const [securityEnabled, setSecurityEnabled] = React.useState(false);
  const [plaintextChecked, setPlaintextChecked] = React.useState(false);
  const [storedKeys, setStoredKeys] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState<Action | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [providerChecks, setProviderChecks] = React.useState<Partial<Record<WizardPlatform, ProviderCheck>>>({});
  const [justCompleted, setJustCompleted] = React.useState(false);
  const [deviceFlow, setDeviceFlow] = React.useState<DeviceFlowSession | null>(null);
  const [motion, setMotion] = React.useState<"forward" | "back" | null>(null);
  const [attempt, retry] = React.useReducer((count: number) => count + 1, 0);

  const operation = React.useRef<symbol | null>(null);
  const authorization = React.useRef<{ id: symbol; controller: AbortController } | null>(null);
  const probe = React.useRef<AbortController | null>(null);
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const focusNextHeading = React.useRef(false);

  React.useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    void Promise.all([
      settingsRepo.getAll(),
      securityService.status(),
      securityService.listStoredKeys(),
    ]).then(([all, security, keys]) => {
      if (cancelled) return;
      const read = (key: string): string => textSetting(all, key);
      const discordEvents = all["discord.events"];
      setSaved(all);
      setFields({
        ...initialFields,
        twitchClientId: read("twitch.clientId"),
        twitchChannel: read("twitch.channelName"),
        youtubeClientId: read("youtube.clientId"),
        youtubeChannelId: read("youtube.channelId"),
        obsHost: read("obs.host") || initialFields.obsHost,
        obsPort: typeof all["obs.port"] === "number" ? String(all["obs.port"]) : read("obs.port") || initialFields.obsPort,
        discordEnabled: all["discord.webhookEnabled"] === true,
        discordEvents: WIZARD_DISCORD_EVENTS.filter((event) => Array.isArray(discordEvents) && discordEvents.includes(event)),
      });
      setSecurityEnabled(security.enabled);
      setStoredKeys(keys);
      focusNextHeading.current = true;
      setCheckpoint(readWizardCheckpoint(all));
    }).catch((reason: unknown) => {
      if (!cancelled) setLoadError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => {
      cancelled = true;
      authorization.current?.controller.abort();
      authorization.current = null;
      probe.current?.abort();
      probe.current = null;
      operation.current = null;
    };
  }, [attempt]);

  const step = checkpoint?.step ?? "security";
  const progress = checkpoint?.progress;
  const loaded = checkpoint !== null;
  const steps = wizardSteps(progress?.selectedPlatforms ?? []);
  const index = steps.indexOf(step);

  React.useEffect(() => {
    if (!focusNextHeading.current) return;
    focusNextHeading.current = false;
    headingRef.current?.focus({ preventScroll: true });
    headingRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [step, loaded]);

  function rememberCheck(platform: WizardPlatform, check?: ProviderCheck): void {
    setProviderChecks((current) => ({ ...current, [platform]: check }));
  }

  function updateFields(patch: Partial<typeof initialFields>): void {
    if (step === "twitch" || step === "youtube" || step === "obs" || step === "discord") {
      rememberCheck(step);
    }
    setFields((current) => ({ ...current, ...patch }));
  }

  function togglePlatform(platform: WizardPlatform): void {
    setCheckpoint((current) => {
      if (!current) return current;
      const selection = current.progress.selectedPlatforms;
      const selectedPlatforms = WIZARD_PLATFORMS.filter((candidate) =>
        candidate === platform ? !selection.includes(candidate) : selection.includes(candidate),
      );
      const available = wizardSteps(selectedPlatforms);
      return {
        ...current,
        progress: {
          ...current.progress,
          selectedPlatforms,
          reachedSteps: current.progress.reachedSteps.filter((candidate) => available.includes(candidate)),
          skippedSteps: current.progress.skippedSteps.filter((candidate) => available.includes(candidate)),
        },
      };
    });
  }

  async function run(action: Action, task: (isCurrent: () => boolean, id: symbol) => Promise<void>): Promise<void> {
    if (operation.current !== null) return;
    const id = Symbol(action);
    operation.current = id;
    const isCurrent = (): boolean => operation.current === id;
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      await task(isCurrent, id);
    } catch (cause) {
      if (!isCurrent()) return;
      const message = cause instanceof Error ? cause.message : String(cause);
      if (message.includes("app security is locked")) setError(t("wizard.security.lockedError"));
      else setError(action === "security" && message.includes("rate-limited") ? t("settings.security.tooManyAttempts") : tokenImportError(cause, t));
    } finally {
      if (isCurrent()) {
        operation.current = null;
        setBusy(null);
      }
    }
  }

  function clearError(): void {
    setError(null);
  }

  function rememberSaved(entries: SettingEntry[]): void {
    setSaved((current) => ({ ...current, ...Object.fromEntries(entries) }));
  }

  async function saveSettings(entries: SettingEntry[], isCurrent: () => boolean): Promise<void> {
    await settingsRepo.setMany(entries);
    if (isCurrent()) rememberSaved(entries);
  }

  async function moveTo(
    next: WizardStep,
    animate: boolean,
    isCurrent: () => boolean,
    resolution?: "saved" | "skipped",
    entries: SettingEntry[] = [],
  ): Promise<void> {
    if (!checkpoint || !steps.includes(next) || next === step) return;
    const nextProgress: WizardProgress = {
      ...checkpoint.progress,
      reachedSteps: [...new Set([...checkpoint.progress.reachedSteps, next])],
      skippedSteps: resolution
        ? checkpoint.progress.skippedSteps.filter((candidate) => candidate !== step)
        : checkpoint.progress.skippedSteps,
    };
    if (resolution === "skipped" && step !== "platforms" && step !== "finish") nextProgress.skippedSteps.push(step);
    await settingsRepo.setMany([...entries, ["wizard.lastStep", next], ["wizard.progress", nextProgress]]);
    if (!isCurrent()) return;
    if (entries.length) rememberSaved(entries);
    focusNextHeading.current = true;
    setMotion(animate ? (steps.indexOf(next) > index ? "forward" : "back") : null);
    setCheckpoint({ ...checkpoint, step: next, progress: nextProgress });
  }

  const nextStep = steps[index + 1];
  const twitchClientId = fields.twitchClientId.trim();
  const twitchChannel = normalizeChannelName(fields.twitchChannel);
  const twitchChannelChanged = twitchChannel !== normalizeChannelName(textSetting(saved, "twitch.channelName"));
  const obsPort = Number(fields.obsPort);
  const canSaveObs = obsHostOnly(fields.obsHost.trim()) && Number.isInteger(obsPort) && obsPort >= 1 && obsPort <= 65535;
  const canSaveDiscord = !fields.discordEnabled || fields.discordUrl.trim() !== "" || storedKeys.includes("discord.webhookUrl");
  const validPassword = Array.from(fields.password.trim()).length >= WIZARD_MIN_PASSWORD_LENGTH && fields.password === fields.passwordRepeat;
  // Schon früher bestätigt (z. B. beim Fortsetzen des Assistenten): nicht noch einmal fragen.
  const plaintextAcknowledged = plaintextChecked || saved["security.plaintextAcknowledged"] === true;

  async function obsSettings(): Promise<SettingEntry[]> {
    if (!canSaveObs) throw new Error(t("wizard.obs.invalidAddress"));
    if (fields.obsPassword.trim()) await securityService.encryptSecret("obs.password", fields.obsPassword.trim());
    return [["obs.host", fields.obsHost.trim()], ["obs.port", obsPort]];
  }

  async function discordSettings(isCurrent: () => boolean): Promise<SettingEntry[]> {
    const url = fields.discordUrl.trim();
    if (!canSaveDiscord) throw new Error(t("wizard.discord.webhookRequired"));
    if (fields.discordEnabled && url) {
      const invalid = validateDiscordWebhookUrl(url);
      if (invalid !== null) throw new Error(t("settings.localControl.discord.urlInvalid"));
      await securityService.encryptSecret("discord.webhookUrl", url);
      if (isCurrent()) {
        setStoredKeys((keys) => [...new Set([...keys, "discord.webhookUrl"])]);
      }
    }
    return [
      ["discord.webhookEnabled", fields.discordEnabled],
      ["discord.events", fields.discordEvents],
    ];
  }

  function testProvider(platform: WizardPlatform): Promise<void> {
    return run("test", async (isCurrent) => {
      const controller = new AbortController();
      probe.current = controller;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      const report = (variant: ProviderCheck["variant"], key: string): void => {
        if (isCurrent()) rememberCheck(platform, { variant, key: "wizard.test." + key });
      };
      rememberCheck(platform);
      try {
        switch (platform) {
          case "twitch": {
            const clientId = fields.twitchClientId.trim();
            if (!clientId) return report("destructive", "twitchClientMissing");
            const channel = normalizeChannelName(fields.twitchChannel);
            if (fields.twitchChannel.trim() && !/^[a-z0-9_]{1,25}$/.test(channel)) {
              return report("destructive", "twitchChannelInvalid");
            }
            const useStoredAccount = authorized.twitch && clientId === textSetting(saved, "twitch.clientId");
            const checked = await twitchApi.checkSetup(clientId, channel, useStoredAccount, signal);
            return checked === "channel" ? report("success", "twitchReady") : report("info", "twitchClientAccepted");
          }
          case "youtube": {
            const clientId = fields.youtubeClientId.trim();
            const channel = fields.youtubeChannelId.trim();
            if (!/^[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(clientId)) {
              return report("destructive", "youtubeClientInvalid");
            }
            if (channel && !/^UC[a-zA-Z0-9_-]{22}$/.test(channel)) return report("destructive", "youtubeChannelInvalid");
            if (!authorized.youtube || clientId !== textSetting(saved, "youtube.clientId")) {
              return report("info", "youtubeFormat");
            }
            const found = await youtubeChat.checkChannel(channel, signal);
            return found ? report("success", "youtubeReady") : report("destructive", "youtubeNotFound");
          }
          case "obs":
            if (!canSaveObs) return report("destructive", "obsAddress");
            await obsClient.testConnection(fields.obsHost, obsPort, fields.obsPassword, signal);
            return report("success", "obsReady");
          case "discord": {
            if (!fields.discordEnabled) return report("info", "discordEnable");
            if (!canSaveDiscord || (fields.discordUrl.trim() && validateDiscordWebhookUrl(fields.discordUrl) !== null)) {
              return report("destructive", "discordUrlInvalid");
            }
            const valid = await discordService.checkWebhook(fields.discordUrl, signal);
            return valid ? report("success", "discordReady") : report("destructive", "failed.discord");
          }
        }
      } catch {
        report("destructive", `failed.${platform}`);
      } finally {
        if (probe.current === controller) probe.current = null;
      }
    });
  }

  function advance(animate: boolean): Promise<void> {
    return run("save", async (isCurrent) => {
      if (!nextStep) return;
      let resolution: "saved" | "skipped" = "saved";
      let entries: SettingEntry[] = [];
      switch (step) {
        case "twitch":
          if (!twitchClientId) return;
          if (fields.twitchChannel.trim() && !/^[a-z0-9_]{1,25}$/.test(twitchChannel)) {
            throw new Error(t("wizard.test.twitchChannelInvalid"));
          }
          if (!hasSavedInput) {
            entries = [["twitch.clientId", twitchClientId], ["twitch.channelName", twitchChannel]];
            if (twitchChannelChanged) entries.push(["twitch.channelId", ""]);
          }
          break;
        case "youtube":
          if (!fields.youtubeClientId.trim()) return;
          if (!hasSavedInput) entries = [["youtube.clientId", fields.youtubeClientId.trim()], ["youtube.channelId", fields.youtubeChannelId.trim()]];
          break;
        case "obs":
          if (!hasSavedInput) entries = await obsSettings();
          break;
        case "discord":
          entries = await discordSettings(isCurrent);
          if (!fields.discordEnabled) resolution = "skipped";
          break;
        case "security":
          if (!securityEnabled) return;
          break;
      }
      if (!isCurrent()) return;
      await moveTo(nextStep, animate, isCurrent, resolution, entries);
      if (!isCurrent()) return;
      if (step === "twitch" && entries.length) {
        setFields((current) => ({ ...current, twitchClientId, twitchChannel }));
        // Reload committed settings and invalidate the previous runtime channel before continuing.
        if (authorized.twitch && saved["twitch.enabled"] !== false) await twitchConnection.start();
      }
      // Removing the saved secret from the field does not invalidate its test.
      if (step === "obs") setFields((current) => ({ ...current, obsPassword: "" }));
      if (step === "discord") setFields((current) => ({ ...current, discordUrl: "" }));
    });
  }

  function goTo(next: WizardStep, animate: boolean): Promise<void> {
    return run("step", (isCurrent) => moveTo(next, animate, isCurrent));
  }

  function skip(animate: boolean): Promise<void> {
    return run("step", async (isCurrent) => {
      if (!nextStep) return;
      // Ohne App-Passwort geht es nur mit ausdrücklicher Bestätigung weiter; sie wird zusammen mit dem Schritt gespeichert.
      if (step === "security" && !securityEnabled) {
        if (!plaintextAcknowledged) return;
        await moveTo(nextStep, animate, isCurrent, "skipped", [["security.plaintextAcknowledged", true]]);
        return;
      }
      await moveTo(nextStep, animate, isCurrent, "skipped");
    });
  }

  function enableSecurity(): Promise<void> {
    return run("security", async (isCurrent) => {
      if (!validPassword) return;
      await securityService.enable(fields.password);
      if (!isCurrent()) return;
      setSecurityEnabled(true);
      updateFields({ password: "", passwordRepeat: "" });
    });
  }

  function connectObs(): Promise<void> {
    return run("obs", async (isCurrent) => {
      const entries = await obsSettings();
      if (!isCurrent()) return;
      await saveSettings(entries, isCurrent);
      if (!isCurrent()) return;
      try {
        await obsClient.connect(fields.obsHost.trim(), obsPort);
      } catch (cause) {
        if (isCurrent()) {
          rememberCheck("obs", {
            variant: "destructive",
            key: "wizard.test.failed.obs",
            detail: cause instanceof Error ? cause.message : String(cause),
          });
        }
        return;
      }
      if (!isCurrent()) return;
      await saveSettings([["obs.enabled", true]], isCurrent);
      if (isCurrent()) updateFields({ obsPassword: "" });
    });
  }

  function authorize(platform: AuthorizationPlatform): Promise<void> {
    return run(platform, async (isCurrent, id) => {
      rememberCheck(platform);
      const clientId = (platform === "twitch" ? fields.twitchClientId : fields.youtubeClientId).trim();
      if (!clientId) return;
      const controller = new AbortController();
      authorization.current = { id, controller };
      try {
        if (platform === "youtube") {
          const channel = fields.youtubeChannelId.trim();
          await youtubeAuth.authorize(clientId, controller.signal, channel);
          if (!isCurrent()) return;
          rememberSaved([["youtube.clientId", clientId], ["youtube.channelId", channel]]);
          setStoredKeys((keys) => [...new Set([...keys, "youtube.accessToken"])]);
          void youtubeChat.start().catch(() => undefined);
          return;
        }

        const session = await twitchAuth.beginDeviceFlow(clientId, fields.twitchChannel, controller.signal);
        if (!isCurrent()) return;
        setDeviceFlow(session);
        while (isCurrent()) {
          const result = await session.poll();
          if (!isCurrent()) return;
          if (result.status === "pending") continue;
          if (result.status === "expired") throw new Error(t("wizard.twitch.expired"));
          if (result.status === "denied") throw new Error(t("wizard.twitch.denied"));
          const channel = result.channelName ?? fields.twitchChannel.trim();
          const savedAccount = await settingsRepo.getAll().catch(() => ({} as Settings));
          if (!isCurrent()) return;
          rememberSaved([["twitch.clientId", clientId], ["twitch.channelName", channel], ["twitch.scopes", savedAccount["twitch.scopes"] ?? []]]);
          updateFields({ twitchChannel: channel });
          setStoredKeys((keys) => [...new Set([...keys, "twitch.accessToken"])]);
          authorization.current = null;
          setDeviceFlow(null);
          await twitchConnection.start();
          return;
        }
      } finally {
        if (authorization.current?.id === id) authorization.current = null;
        if (isCurrent()) setDeviceFlow(null);
      }
    });
  }

  /** Token-Formular (twitchtokengenerator.com): Tokens prüfen, speichern, Verbindung starten. */
  function importTwitchTokens(): Promise<void> {
    return run("twitch", async (isCurrent) => {
      rememberCheck("twitch");
      const accessToken = fields.twitchAccessToken.trim();
      const source = fields.twitchTokenSource;
      if (!accessToken || !source) return;
      const imported = await twitchAuth.importManualTokens({
        accessToken,
        source,
        refreshToken: fields.twitchRefreshToken,
        clientId: fields.twitchClientId,
        channelName: fields.twitchChannel,
      });
      if (!isCurrent()) return;
      rememberSaved([
        ["twitch.clientId", imported.clientId],
        ["twitch.channelName", imported.channelName],
        ["twitch.scopes", imported.scopes],
      ]);
      setStoredKeys((keys) => [...new Set([...keys, "twitch.accessToken"])]);
      updateFields({
        twitchClientId: imported.clientId,
        twitchChannel: imported.channelName,
        twitchAccessToken: "",
        twitchRefreshToken: "",
      });
      await twitchConnection.start();
    });
  }

  function cancelAuthorization(): void {
    const current = authorization.current;
    if (!current) return;
    current.controller.abort();
    authorization.current = null;
    operation.current = null;
    setDeviceFlow(null);
    setBusy(null);
    setNotice(t("wizard.authorizationCancelled"));
  }

  function leave(outcome: WizardExit): Promise<void> {
    if (outcome === "deferred" && authorization.current) cancelAuthorization();
    return run(outcome === "completed" ? "finish" : "defer", async (isCurrent) => {
      if (!checkpoint) return;
      if (outcome === "deferred" && checkpoint.completed) {
        onExit("completed");
        return;
      }
      const nextProgress = { ...checkpoint.progress, deferred: outcome === "deferred" };
      const entries: SettingEntry[] = [["wizard.progress", nextProgress], ["wizard.lastStep", step]];
      if (outcome === "completed") entries.push(["wizard.completed", true]);
      await settingsRepo.setMany(entries);
      if (!isCurrent()) return;
      if (outcome === "completed") setJustCompleted(true);
      else onExit(outcome);
    });
  }

  const canAdvance = ({
    platforms: true,
    security: securityEnabled,
    twitch: fields.twitchClientId.trim() !== "",
    youtube: fields.youtubeClientId.trim() !== "",
    obs: canSaveObs,
    discord: canSaveDiscord,
    finish: true,
  })[step];

  const configured: Record<WizardOptionalStep, boolean> = {
    security: securityEnabled,
    twitch: textSetting(saved, "twitch.clientId").trim() !== "",
    youtube: textSetting(saved, "youtube.clientId").trim() !== "",
    obs: textSetting(saved, "obs.host").trim() !== "" && Number(saved["obs.port"]) > 0,
    discord: saved["discord.webhookEnabled"] === true && storedKeys.includes("discord.webhookUrl"),
  };
  const authorized = {
    twitch: storedKeys.includes("twitch.accessToken"),
    youtube: storedKeys.includes("youtube.accessToken"),
  };
  const hasSavedInput = ({
    platforms: true,
    security: securityEnabled,
    twitch: configured.twitch && textSetting(saved, "twitch.clientId").trim() === twitchClientId && !twitchChannelChanged,
    youtube: configured.youtube && textSetting(saved, "youtube.clientId") === fields.youtubeClientId.trim() &&
      textSetting(saved, "youtube.channelId") === fields.youtubeChannelId.trim(),
    obs: configured.obs && textSetting(saved, "obs.host") === fields.obsHost.trim() &&
      Number(saved["obs.port"]) === obsPort && fields.obsPassword.trim() === "",
    discord: false,
    finish: true,
  })[step];

  return {
    advance, authorize, authorized, busy, cancelAuthorization, canAdvance, checkpoint, clearError, configured, connectObs, importTwitchTokens,
    deviceFlow, enableSecurity, error, fields, goTo, hasSavedInput, headingRef, index, justCompleted, leave, loadError,
    motion, notice, plaintextAcknowledged, progress, providerChecks, retry, securityEnabled, setPlaintextChecked, skip, step, steps, testProvider, togglePlatform, updateFields, validPassword,
    twitchScopes: saved["twitch.scopes"],
    canCancelAuthorization: authorization.current !== null,
    discordWebhookStored: storedKeys.includes("discord.webhookUrl"),
  };
}
