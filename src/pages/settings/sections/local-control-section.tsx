import { DeckConnection } from "@/components/dashboard/deck-connection";
/**
 * LocalControl-Section (§16): Stream-Deck-Integration, Elgato Key Light,
 * Ulanzi TC53, Discord-Webhooks, Ko-fi, Fenster-Schließ-Politik.
 * - Ein Hardwarelabel in der UI ist KEINE Hardwareabnahme — Zustände kommen
 *   aus echten Abfragen (deck-Verbindung, Key-Light-State) oder bleiben
 *   ehrlich „nicht erreichbar".
 * - Discord bleibt klar begrenzt: nur vordefinierte Ereignistypen.
 * - Webhook-URL/Ko-fi-Token sind registrierte Secrets (§10), nie Klartext.
 * - Die Schließ-Politik persistiert SOFORT pro Auswahl (§176): sie gilt beim
 *   nächsten Klick aufs Schließen-Symbol, ohne Speichern-Knopf und ohne den
 *   Settings-Entwurf mitzuschreiben.
 */

import * as React from "react";
import { Send } from "lucide-react";
import type { SettingsValue } from "@cactus/contracts";
import { CLOSE_BEHAVIORS, DEFAULT_CLOSE_BEHAVIOR, DECK_INTEGRATIONS, isCloseBehavior, type CloseBehavior, type DeckIntegrationId, type DiscordNotificationEvent, type UlanziSettings } from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { CLOSE_BEHAVIOR_SETTINGS_KEY } from "@/hooks/use-close-lifecycle";
import { settingsRepo } from "@/services/database/repositories/settings";
import { devicesService } from "@/services/devices";
import { discordService, validateDiscordWebhookUrl } from "@/services/discord";
import { kofiService } from "@/services/kofi";
import { securityService } from "@/services/security";
import { useUiStore } from "@/stores/useUiStore";
import { useRegisterDirty } from "@/stores/useUnsavedStore";
import { CreatorShortcutsCard } from "./creator-shortcuts-card";
import { KeyLightCard } from "./keylight-card";
import { RemoteCard } from "./remote-card";

const DISCORD_EVENTS: DiscordNotificationEvent[] = ["stream-live", "stream-offline", "giveaway-winner", "song-request", "action"];
const DECK_NONE = "__none__";

export function LocalControlSection(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="space-y-4">
      <h2 className="text-card-title">{t("settings.localControl.title")}</h2>
      <h3 className="pt-1 text-meta font-semibold uppercase tracking-wider text-muted-foreground">
        {t("settings.localControl.groups.hardware")}
      </h3>
      <DeckCard />
      <RemoteCard />
      <KeyLightCard />
      <UlanziCard />
      <h3 className="pt-2 text-meta font-semibold uppercase tracking-wider text-muted-foreground">
        {t("settings.localControl.groups.integrations")}
      </h3>
      <CreatorShortcutsCard />
      <DiscordCard />
      <KofiCard />
      <h3 className="pt-2 text-meta font-semibold uppercase tracking-wider text-muted-foreground">
        {t("settings.localControl.groups.behavior")}
      </h3>
      <CloseBehaviorCard />
    </div>
  );
}

/* ---------------------------------- Deck ---------------------------------- */

function DeckCard(): React.JSX.Element {
  const { t } = useI18n();
  const [integration, setIntegration] = React.useState<DeckIntegrationId | typeof DECK_NONE>(DECK_NONE);
  const [enabled, setEnabled] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    void settingsRepo.getAll().then((all: Record<string, SettingsValue>) => {
      if (cancelled) return;
      const stored = all["devices.deck.integration"];
      if (typeof stored === "string" && (DECK_INTEGRATIONS as string[]).includes(stored)) {
        setIntegration(stored as DeckIntegrationId);
      }
      if (typeof all["devices.deck.enabled"] === "boolean") setEnabled(all["devices.deck.enabled"] as boolean);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = async (nextIntegration: DeckIntegrationId | typeof DECK_NONE, nextEnabled: boolean): Promise<void> => {
    setBusy(true);
    try {
      await settingsRepo.setMany([
        ["devices.deck.integration", nextIntegration === DECK_NONE ? null : nextIntegration],
        ["devices.deck.enabled", nextEnabled],
      ]);
      setIntegration(nextIntegration);
      setEnabled(nextEnabled);
      toast.success(t("common.saved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("settings.localControl.deck.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <DeckConnection pairing />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="deck-integration">{t("settings.localControl.deck.integration")}</FieldLabel>
            <Select
              value={integration}
              onValueChange={(v) => void persist(v as DeckIntegrationId | typeof DECK_NONE, enabled)}
            >
              <SelectTrigger id="deck-integration"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={DECK_NONE}>{t("settings.localControl.deck.integrations.none")}</SelectItem>
                {DECK_INTEGRATIONS.map((id) => (
                  <SelectItem key={id} value={id}>{t(`settings.localControl.deck.integrations.${id}`)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <div className="flex items-center justify-between rounded-2xl border border-border bg-field p-3.5">
            <FieldLabel htmlFor="deck-enabled" className="cursor-pointer">{t("common.enabled")}</FieldLabel>
            <Switch id="deck-enabled" checked={enabled} onCheckedChange={(v) => void persist(integration, v)} disabled={busy} />
          </div>
        </div>

      </CardContent>
    </Card>
  );
}

/* --------------------------------- Ulanzi --------------------------------- */

function UlanziCard(): React.JSX.Element {
  const { t } = useI18n();
  const [settings, setSettings] = React.useState<UlanziSettings | null>(null);
  const [host, setHost] = React.useState("");
  const [port, setPort] = React.useState("80");
  const [busy, setBusy] = React.useState(false);
  const [unreachable, setUnreachable] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    void devicesService.getUlanzi().then((s) => {
      if (cancelled) return;
      setSettings(s);
      if (s) {
        setHost(s.host);
        setPort(String(s.port));
      }
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const parsedPort = (): number => {
    const n = Number(port);
    return Number.isFinite(n) && n >= 1 && n <= 65535 ? Math.trunc(n) : 80;
  };

  const save = async (): Promise<boolean> => {
    setBusy(true);
    try {
      const next: UlanziSettings = { host: host.trim(), port: parsedPort(), enabled: settings?.enabled ?? true };
      await devicesService.saveUlanzi(next);
      setSettings(next);
      setUnreachable(false);
      toast.success(t("common.saved"));
      return true;
    } catch (err) {
      setUnreachable(true);
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const ulanziDirty = settings !== null
    ? host.trim() !== settings.host.trim() || port.trim() !== String(settings.port)
    : host.trim() !== "" || port.trim() !== "80";

  useRegisterDirty("settings.localControl.ulanzi", ulanziDirty, {
    onSave: save,
    onReset: () => {
      setHost(settings?.host ?? "");
      setPort(String(settings?.port ?? 80));
    },
  });

  const testConnection = async (): Promise<void> => {
    setBusy(true);
    try {
      await devicesService.saveUlanzi({
        host: host.trim(),
        port: parsedPort(),
        enabled: settings?.enabled ?? true,
      });
      const stats = await devicesService.ulanziGetStats();
      setUnreachable(stats === null);
      if (stats !== null) {
        toast.success(t("settings.localControl.ulanzi.reachable"));
      }
    } catch {
      setUnreachable(true);
    } finally {
      setBusy(false);
    }
  };

  const sendTestNotify = async (): Promise<void> => {
    setBusy(true);
    try {
      await devicesService.saveUlanzi({
        host: host.trim(),
        port: parsedPort(),
        enabled: settings?.enabled ?? true,
      });
      await devicesService.ulanziSendNotify({ text: "CactusStreamBot", duration: 5 });
      setUnreachable(false);
      toast.success(t("settings.localControl.ulanzi.testSent"));
    } catch (err) {
      setUnreachable(true);
      toast.error(err instanceof Error ? err.message : t("settings.localControl.ulanzi.notReachable"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("settings.localControl.ulanzi.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <Field className="max-w-xs flex-1">
            <FieldLabel htmlFor="ulanzi-host">{t("settings.localControl.ulanzi.host")}</FieldLabel>
            <Input id="ulanzi-host" value={host} onChange={(e) => setHost(e.target.value)} className="text-tech" placeholder="192.168.x.x" />
          </Field>
          <Field className="w-28">
            <FieldLabel htmlFor="ulanzi-port">{t("settings.localControl.ulanzi.port")}</FieldLabel>
            <Input id="ulanzi-port" value={port} onChange={(e) => setPort(e.target.value)} className="text-tech" inputMode="numeric" />
          </Field>
        </div>
        {unreachable ? <Alert variant="warning">{t("settings.localControl.ulanzi.notReachable")}</Alert> : null}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" busy={busy} disabled={!host.trim()} onClick={() => void save()}>
            {t("common.save")}
          </Button>
          <Button variant="outline" size="sm" busy={busy} disabled={!host.trim()} onClick={() => void testConnection()}>
            {t("settings.localControl.ulanzi.check")}
          </Button>
          <Button variant="outline" size="sm" busy={busy} disabled={!host.trim()} onClick={() => void sendTestNotify()}>
            {t("settings.localControl.ulanzi.sendTest")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/* --------------------------------- Discord -------------------------------- */

function DiscordCard(): React.JSX.Element {
  const { t } = useI18n();
  const [webhookEnabled, setWebhookEnabled] = React.useState(false);
  const [events, setEvents] = React.useState<DiscordNotificationEvent[]>([]);
  const [webhookUrl, setWebhookUrl] = React.useState("");
  const [urlStored, setUrlStored] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const all: Record<string, SettingsValue> = await settingsRepo.getAll();
        if (cancelled) return;
        if (typeof all["discord.webhookEnabled"] === "boolean") setWebhookEnabled(all["discord.webhookEnabled"] as boolean);
        if (Array.isArray(all["discord.events"])) setEvents(all["discord.events"] as DiscordNotificationEvent[]);
        const keys = await securityService.listStoredKeys();
        if (!cancelled) setUrlStored(keys.includes("discord.webhookUrl"));
      } catch {
        // Lesefehler bleiben sichtbar über Status „nicht gesetzt" (§06).
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = async (nextEnabled: boolean, nextEvents: DiscordNotificationEvent[]): Promise<void> => {
    setBusy(true);
    try {
      await settingsRepo.setMany([
        ["discord.webhookEnabled", nextEnabled],
        ["discord.events", nextEvents as unknown as SettingsValue],
      ]);
      setWebhookEnabled(nextEnabled);
      setEvents(nextEvents);
      toast.success(t("common.saved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
    } finally {
      setBusy(false);
    }
  };

  const saveUrl = async (): Promise<void> => {
    const value = webhookUrl.trim();
    if (!value) return;
    // VOR dem Speichern prüfen — die Fehlermeldung nennt den Grund, nie die
    // URL selbst (enthält ein Token, §10).
    const invalid = validateDiscordWebhookUrl(value);
    if (invalid !== null) {
      toast.error(`${t("settings.localControl.discord.urlInvalid")}: ${invalid}`);
      return;
    }
    setBusy(true);
    try {
      await securityService.encryptSecret("discord.webhookUrl", value);
      setWebhookUrl("");
      setUrlStored(true);
      toast.success(t("common.saved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
    } finally {
      setBusy(false);
    }
  };

  const sendTest = async (): Promise<void> => {
    setBusy(true);
    try {
      await discordService.sendTest();
      toast.success(t("settings.localControl.discord.testSent"));
    } catch (err) {
      toast.error(`${t("settings.localControl.discord.testFailed")}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const toggleEvent = (ev: DiscordNotificationEvent, checked: boolean): void => {
    const next = checked ? [...events, ev] : events.filter((e) => e !== ev);
    void persist(webhookEnabled, next);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("settings.localControl.discord.title")}</CardTitle>
        <CardDescription>{t("wizard.discord.body")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center justify-between rounded-2xl border border-border bg-field p-3.5">
          <FieldLabel htmlFor="discord-enabled" className="cursor-pointer">{t("settings.localControl.discord.webhookEnabled")}</FieldLabel>
          <Switch id="discord-enabled" checked={webhookEnabled} disabled={busy} onCheckedChange={(v) => void persist(v, events)} />
        </div>

        <Field>
          <FieldLabel htmlFor="discord-url">{t("settings.localControl.discord.webhookUrl")}</FieldLabel>
          <div className="flex gap-2">
            <Input
              id="discord-url"
              type="password"
              autoComplete="off"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder={urlStored ? "••••••••" : "https://discord.com/api/webhooks/…"}
            />
            <Button variant="outline" size="sm" busy={busy} disabled={!webhookUrl.trim()} onClick={() => void saveUrl()}>
              {t("common.save")}
            </Button>
          </div>
          <FieldHint>
            {t("settings.localControl.discord.webhookUrlHint")}
            {" · "}
            {urlStored ? t("settings.security.secrets.stored") : t("settings.security.secrets.notSet")}
          </FieldHint>
        </Field>

        <fieldset disabled={!webhookEnabled}>
          <legend className="text-label">{t("settings.localControl.discord.events")}</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {DISCORD_EVENTS.map((ev) => (
              <label key={ev} className="flex items-center gap-2 rounded-2xl border border-border p-2 text-caption disabled:opacity-50">
                <Checkbox checked={events.includes(ev)} onCheckedChange={(c) => toggleEvent(ev, c === true)} />
                {t(`settings.localControl.discord.eventNames.${ev}`)}
              </label>
            ))}
          </div>
        </fieldset>

        <Button variant="outline" size="sm" busy={busy} disabled={!webhookEnabled || !urlStored} onClick={() => void sendTest()}>
          <Send aria-hidden="true" className="size-4" />
          {t("settings.localControl.discord.test")}
        </Button>
      </CardContent>
    </Card>
  );
}

/* ---------------------------------- Ko-fi ---------------------------------- */

/**
 * Entscheidung 13.11.2026 (Klasse E): Die Karte liest/schreibt jetzt über
 * kofiService.getConfig/saveConfig — die URL-Validierung liegt damit wieder
 * auf dem EINZIGEN Persistenzpfad (vorher schrieb die Karte an saveConfig
 * vorbei direkt in settingsRepo). Der Test-Knopf ist der erste echte Aufrufer
 * von publishEvent: er sendet ein sichtbar als Test gekennzeichnetes Ereignis
 * über gatewayService.publish("kofi", …) — OHNE Betrag/Währung (Projektregel:
 * Beträge werden unverändert durchgereicht, nie erfunden). Ohne Gateway oder
 * Routen-Pairing wirft der Pfad ehrlich; kein Scheinerfolg (§06).
 */
function KofiCard(): React.JSX.Element {
  const { t } = useI18n();
  const streamerMode = useUiStore((s) => s.streamerMode);
  const [enabled, setEnabled] = React.useState(false);
  const [overlayUrl, setOverlayUrl] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [savedUrl, setSavedUrl] = React.useState("");

  React.useEffect(() => {
    let cancelled = false;
    void kofiService.getConfig().then((config) => {
      if (cancelled) return;
      setEnabled(config.enabled);
      setOverlayUrl(config.overlayUrl);
      setSavedUrl(config.overlayUrl);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = async (nextEnabled: boolean, nextUrl: string): Promise<boolean> => {
    setBusy(true);
    try {
      // saveConfig validiert VOR dem Persistieren (leer = „nicht gesetzt").
      await kofiService.saveConfig({ enabled: nextEnabled, overlayUrl: nextUrl });
      const trimmed = nextUrl.trim();
      setEnabled(nextEnabled);
      setOverlayUrl(trimmed);
      setSavedUrl(trimmed);
      toast.success(t("common.saved"));
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
      return false;
    } finally {
      setBusy(false);
    }
  };

  useRegisterDirty("settings.localControl.kofi", enabled && overlayUrl.trim() !== savedUrl.trim(), {
    onSave: () => persist(enabled, overlayUrl),
    onReset: () => setOverlayUrl(savedUrl),
  });

  const sendTest = async (): Promise<void> => {
    setBusy(true);
    try {
      // Kein amount-Feld: ein Testereignis erfindet keinen Betrag (§07).
      await kofiService.publishEvent({ type: "test", text: t("kofi.testMessage") });
      toast.success(t("kofi.testSent"));
    } catch (err) {
      toast.error(`${t("kofi.testFailed")}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("settings.localControl.kofi.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center justify-between rounded-2xl border border-border bg-field p-3.5">
          <FieldLabel htmlFor="kofi-enabled" className="cursor-pointer">{t("settings.localControl.kofi.enabled")}</FieldLabel>
          <Switch
            id="kofi-enabled"
            checked={enabled}
            disabled={busy}
            onCheckedChange={(v) => void persist(v, v ? overlayUrl : savedUrl)}
          />
        </div>
        <Field>
          <FieldLabel htmlFor="kofi-url">{t("settings.localControl.kofi.overlayUrl")}</FieldLabel>
          <Input
            id="kofi-url"
            type={streamerMode ? "password" : "url"}
            readOnly={streamerMode}
            value={overlayUrl}
            onChange={(e) => setOverlayUrl(e.target.value)}
            className="text-tech"
            disabled={!enabled}
          />
          <FieldHint>{t("settings.localControl.kofi.urlHint")}</FieldHint>
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" busy={busy} disabled={!enabled || overlayUrl.trim() === savedUrl} onClick={() => void persist(enabled, overlayUrl)}>
            {t("common.save")}
          </Button>
          <Button variant="outline" size="sm" busy={busy} disabled={!enabled} onClick={() => void sendTest()}>
            <Send aria-hidden="true" className="size-4" />
            {t("kofi.test")}
          </Button>
        </div>
        <FieldHint>{t("kofi.testHint")}</FieldHint>
      </CardContent>
    </Card>
  );
}

/* ---------------------------- Fenster schließen ---------------------------- */

/**
 * Schließ-Politik (§176). Bewusst OHNE Speichern-Knopf: die Karte schreibt den
 * einzelnen registrierten Key sofort, damit die Wahl beim nächsten Klick aufs
 * Schließen-Symbol gilt — und damit ein parallel gepflegter Settings-ENTWURF
 * (useSettingsStore.draft) davon weder überschrieben noch mit hochgeladen wird.
 * Gelesen wird beim Ereignis (`use-close-lifecycle`), deshalb ist hier kein
 * Store-Update nötig; der Draft-Store bleibt unberührt.
 */
function CloseBehaviorCard(): React.JSX.Element {
  const { t } = useI18n();
  const [behavior, setBehavior] = React.useState<CloseBehavior>(DEFAULT_CLOSE_BEHAVIOR);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [reloadKey, setReloadKey] = React.useState(0);

  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void settingsRepo.getAll().then((all: Record<string, SettingsValue>) => {
      if (cancelled) return;
      const stored = all[CLOSE_BEHAVIOR_SETTINGS_KEY];
      // Unbekannt/fehlend → der sichere Default „fragen". Die Karte zeigt dann
      // also eine Auswahl, die der Nutzer noch nie getroffen hat — bewusst:
      // sie ist zugleich das tatsächlich ausgeführte Verhalten (§06).
      setBehavior(isCloseBehavior(stored) ? stored : DEFAULT_CLOSE_BEHAVIOR);
      setLoading(false);
    }).catch((err: unknown) => {
      if (cancelled) return;
      setLoadError(err instanceof Error ? err.message : String(err));
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const persist = async (next: CloseBehavior): Promise<void> => {
    if (next === behavior) return;
    setBusy(true);
    try {
      await settingsRepo.set(CLOSE_BEHAVIOR_SETTINGS_KEY, next);
      setBehavior(next);
      toast.success(t("common.saved"));
    } catch (err) {
      // §06: Erfolg wird erst nach Persistenz gemeldet; Fehler behält die
      // vorherige Anzeige (kein erfundener neuer Bestand).
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("settings.localControl.close.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {loadError !== null && (
          <Alert variant="destructive" onRetry={() => setReloadKey((k) => k + 1)}>
            {`${t("errors.loadFailed")}: ${loadError}`}
          </Alert>
        )}
        {/* Ladezustand wie die Nachbarkarten: Auswahl ist erst nach Lesepersistenz bedienbar. */}
        {loading ? <FieldHint role="status">{t("common.loading")}</FieldHint> : null}
        <Field>
          <FieldLabel htmlFor="close-behavior">{t("settings.localControl.close.label")}</FieldLabel>
          <Select
            value={behavior}
            disabled={loading || busy}
            onValueChange={(value) => {
              // Kein Blind-Cast: nur ein gültiger Wert wird übernommen.
              if (isCloseBehavior(value)) void persist(value);
            }}
          >
            <SelectTrigger id="close-behavior"><SelectValue /></SelectTrigger>
            <SelectContent>
              {CLOSE_BEHAVIORS.map((id) => (
                <SelectItem key={id} value={id}>{t(`settings.localControl.close.behaviors.${id}`)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldHint>{t("settings.localControl.close.hint")}</FieldHint>
          <FieldHint>{t("settings.localControl.close.dirtyNote")}</FieldHint>
        </Field>
      </CardContent>
    </Card>
  );
}
