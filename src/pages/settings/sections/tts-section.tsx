/**
 * TTS-Section (§13): Einstellungen, Provider, lokale Engines, Test-Vorlesen.
 * - API-Keys sind registrierte Secrets (§10) — Eingabe wird verschlüsselt
 *   gespeichert (bei aktivierter App-Sicherheit) und nie im Klartext gezeigt.
 * - Zu langer Text wird ABGELEHNT, nicht abgeschnitten (§13).
 * - Test = Signalweg 1 (local-preview): umgeht Rolle/Cooldown, respektiert
 *   den TTS-Schalter. Keine simulierte Sprechdauer — echte Job-Zustände.
 * - Polly-Boundary wird ehrlich ausgewiesen (kein SigV4 im Browser, §13).
 *
 * OFFENER PUNKT (Welle 13, Navigations-Guard md:176): diese Section hält ihren
 * Entwurf in lokalen `useState` und persistiert über `ttsService`, nicht über den
 * Settings-Draft. `AppSettings` (packages/contracts) hat kein TTS-Feld, das man
 * hätte nutzen können — der zentrale Guard (§06 „bei Navigation") fragt also
 * hier NICHT, bevor ein Section-/Seitenwechsel den Entwurf verwirft. Die Lücke
 * ist bewusst ausgewiesen statt halb abgedeckt: TTS in den Draft aufzunehmen
 * wäre ein Contracts-/Store-Umbau und gehört in eine eigene Welle.
 */

import * as React from "react";
import type { ChatRole, LocalTtsVoiceInfo, TtsEngineInfo, TtsProviderId, TtsSettings } from "@cactus/contracts";
import { SECRET_KEYS } from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { AppLink } from "@/components/ui/app-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { isWindows } from "@/lib/os";
import { statusText } from "@/lib/status-text";
import { securityService } from "@/services/security";
import { ttsService } from "@/services/tts";
import { useRegisterDirty } from "@/stores/useUnsavedStore";

const PROVIDER_IDS: TtsProviderId[] = ["system", "webspeech", "elevenlabs", "polly", "piper"];
const ROLES: ChatRole[] = ["everyone", "subscriber", "vip", "moderator", "broadcaster"];

export function TtsSection(): React.JSX.Element {
  const { t } = useI18n();
  const [settings, setSettings] = React.useState<TtsSettings | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [storedKeys, setStoredKeys] = React.useState<Set<string>>(new Set());
  const [engine, setEngine] = React.useState<TtsEngineInfo | null>(null);
  const [voices, setVoices] = React.useState<LocalTtsVoiceInfo[]>([]);
  const [busy, setBusy] = React.useState(false);
  /** Zuletzt PERSISTIERTE Einstellungen — Dirty-Vergleich für runTest (§13). */
  const persistedRef = React.useRef<TtsSettings | null>(null);
  /**
   * Aktives Abo des Testlaufs (Befund 11.11.): wurde nur bei erreichtem
   * Terminalzustand abgemeldet — beim Verlassen der Section während der
   * Wiedergabe lief es weiter und setzte State nach dem Unmount.
   */
  const unsubscribeTestRef = React.useRef<(() => void) | null>(null);

  // Test-Vorlesen (Signalweg 1)
  const [testText, setTestText] = React.useState("");
  const [testJobId, setTestJobId] = React.useState<string | null>(null);
  const [testSpeaking, setTestSpeaking] = React.useState(false);

  const refreshStoredKeys = React.useCallback(async () => {
    try {
      const keys = await securityService.listStoredKeys();
      setStoredKeys(new Set(keys));
    } catch {
      // Ohne Schlüsselstatus bleibt die Anzeige bei „nicht gesetzt" — ehrlich.
    }
  }, []);

  /** Lebt die Section noch? Schützt die Lade-Callbacks vor setState nach Unmount. */
  const aliveRef = React.useRef(true);
  React.useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  /**
   * Lädt Einstellungen + Engines. Als Callback ausgelagert, damit der
   * Fehler-Alert ihn als Retry nutzen kann (Befund 11.11.): vorher war der
   * Retry `window.location.reload()` — das warf die laufende TTS-Wiedergabe,
   * den Sidebar-Zustand und alle anderen Sections der App weg, während
   * backup-/security-section längst gezielt neu laden.
   */
  const load = React.useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      const s = await ttsService.loadSettings();
      if (!aliveRef.current) return;
      setSettings(s);
      persistedRef.current = s;
    } catch (err) {
      // §06: Lesefehler sichtbar machen, nicht als leere Defaults tarnen.
      if (!aliveRef.current) return;
      setLoadError(err instanceof Error ? err.message : String(err));
      return;
    }
    try {
      const engines = await ttsService.listEngines();
      // Primär-Engine: erste verfügbare — sonst ehrlich „nicht verfügbar".
      if (!aliveRef.current) return;
      setEngine(engines.find((e) => e.available) ?? engines[0] ?? null);
    } catch {
      if (!aliveRef.current) return;
      setEngine(null);
    }
    try {
      const detected = await ttsService.listVoices();
      if (!aliveRef.current) return;
      setVoices(detected);
    } catch {
      if (!aliveRef.current) return;
      setVoices([]);
    }
  }, []);

  React.useEffect(() => {
    void load();
    void refreshStoredKeys();
  }, [load, refreshStoredKeys]);

  // Test-Abo beim Unmount ablösen (Befund 11.11.) — sonst lebt die Subscription
  // über die Section hinaus und schreibt in einen nicht mehr existierenden State.
  React.useEffect(
    () => () => {
      unsubscribeTestRef.current?.();
      unsubscribeTestRef.current = null;
    },
    [],
  );

  const ttsDirty =
    settings !== null &&
    persistedRef.current !== null &&
    JSON.stringify(settings) !== JSON.stringify(persistedRef.current);

  const saveAllRef = React.useRef<() => Promise<boolean>>(async () => false);
  saveAllRef.current = async () => {
    if (!settings) return true;
    setBusy(true);
    try {
      await ttsService.saveSettings(settings);
      persistedRef.current = settings;
      toast.success(t("settings.saved"));
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
      return false;
    } finally {
      setBusy(false);
    }
  };

  useRegisterDirty("settings.tts", ttsDirty, {
    onSave: () => saveAllRef.current(),
    onReset: () => {
      if (persistedRef.current) setSettings(persistedRef.current);
    },
  });

  if (loadError) {
    return (
      <Alert variant="destructive" onRetry={() => void load()} retryLabel={t("common.retry")}>
        {t("errors.loadFailed")}: <span className="break-ids">{loadError}</span>
      </Alert>
    );
  }
  if (!settings) {
    return <p className="text-caption text-muted-foreground">{t("common.loading")}</p>;
  }

  const patch = (p: Partial<TtsSettings>): void => setSettings({ ...settings, ...p });

  const patchProvider = <K extends keyof TtsSettings["providers"]>(
    id: K,
    p: Partial<TtsSettings["providers"][K]>,
  ): void => {
    setSettings({ ...settings, providers: { ...settings.providers, [id]: { ...settings.providers[id], ...p } } });
  };

  const storeSecret = async (key: (typeof SECRET_KEYS)[number], value: string): Promise<void> => {
    if (!value.trim()) return;
    try {
      await securityService.encryptSecret(key, value.trim());
      await refreshStoredKeys();
      toast.success(t("common.saved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
    }
  };

  /** Persistiert den Draft; true NUR bei bestätigtem Save (§06). */
  const saveAll = async (): Promise<boolean> => saveAllRef.current();

  const tooLong = testText.length > settings.maxChars;

  const runTest = async (): Promise<void> => {
    if (!testText.trim() || tooLong) return;
    // Der Test liest die PERSISTIERTEN Einstellungen (ttsService), nicht den
    // Draft — mit ungespeicherten Änderungen würde er andere Werte nutzen als
    // die UI zeigt (§13/§06). Deshalb: Dirty-Draft zuerst speichern; schlägt
    // das fehl, gibt es KEINEN Test mit Alt-Werten (ehrlicher Abbruch).
    if (JSON.stringify(settings) !== JSON.stringify(persistedRef.current)) {
      const saved = await saveAll();
      if (!saved) return;
    }
    try {
      const job = ttsService.enqueue({ text: testText.trim(), source: "preview", route: "local-preview" });
      if (!job) {
        toast.error(t("errors.generic"));
        return;
      }
      setTestJobId(job.jobId);
      setTestSpeaking(true);
      // Vorheriges Abo ablösen — kein Doppel-Abo bei wiederholtem Test (Befund 11.11.).
      unsubscribeTestRef.current?.();
      unsubscribeTestRef.current = null;
      let settled = false;
      const unsubscribe = ttsService.subscribe((snap) => {
        const current = snap.jobs.find((j) => j.jobId === job.jobId);
        if (!current || (current.state !== "done" && current.state !== "aborted" && current.state !== "failed")) {
          return;
        }
        settled = true;
        setTestSpeaking(false);
        if (current.state === "failed" && current.error) toast.error(statusText(t, current.error));
        unsubscribeTestRef.current?.();
        unsubscribeTestRef.current = null;
      });
      // subscribe() liefert den ERSTEN Snapshot synchron aus (queue.ts): ist der
      // Job da schon terminal, war die Ref noch leer — dann direkt ablösen.
      if (settled) unsubscribe();
      else unsubscribeTestRef.current = unsubscribe;
    } catch (err) {
      setTestSpeaking(false);
      toast.error(err instanceof Error ? err.message : t("errors.generic"));
    }
  };

  const secretState = (key: string): string =>
    storedKeys.has(key) ? t("settings.security.secrets.stored") : t("settings.security.secrets.notSet");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-card-title">{t("settings.tts.title")}</h2>
        {ttsDirty ? <Badge variant="warning">{t("common.unsaved")}</Badge> : null}
      </div>

      <Card>
        <CardHeader>
          <CardTitle id="tts-settings" tabIndex={-1}>{t("settings.tts.title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-field p-3.5">
            <div>
              <FieldLabel htmlFor="tts-enabled" className="cursor-pointer font-semibold">{t("settings.tts.enabled")}</FieldLabel>
              <FieldHint>{t("settings.tts.enabledHint")}</FieldHint>
            </div>
            <Switch id="tts-enabled" checked={settings.enabled} onCheckedChange={(v) => patch({ enabled: v })} />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="tts-provider">{t("settings.tts.provider")}</FieldLabel>
              <Select value={settings.provider} onValueChange={(v) => patch({ provider: v as TtsProviderId })}>
                <SelectTrigger id="tts-provider">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROVIDER_IDS.map((id) => (
                    <SelectItem key={id} value={id}>{t(`settings.tts.providers.${id}`)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="tts-minrole">{t("settings.tts.minRole")}</FieldLabel>
              <Select value={settings.minRole} onValueChange={(v) => patch({ minRole: v as ChatRole })}>
                <SelectTrigger id="tts-minrole">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ROLES.map((r) => (
                    <SelectItem key={r} value={r}>{t(`commands.userLevel.${r}`)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldHint>{t("settings.tts.minRoleHint")}</FieldHint>
            </Field>
            <Field>
              <FieldLabel htmlFor="tts-maxchars">{t("settings.tts.maxChars")}</FieldLabel>
              <NumberInput id="tts-maxchars" min={1} max={2000} value={settings.maxChars}
                onValueChange={(value) => patch({ maxChars: Math.max(1, value) })} className="text-tech" />
            </Field>
            <Field>
              <FieldLabel htmlFor="tts-minbits">{t("settings.tts.minBits")}</FieldLabel>
              <NumberInput id="tts-minbits" min={1} value={settings.minBits}
                onValueChange={(value) => patch({ minBits: Math.max(1, value) })} className="text-tech" />
            </Field>
            <Field>
              <FieldLabel htmlFor="tts-cooldown">{t("settings.tts.cooldownSeconds")}</FieldLabel>
              <NumberInput id="tts-cooldown" min={0} value={settings.cooldownSeconds}
                onValueChange={(value) => patch({ cooldownSeconds: Math.max(0, value) })} className="text-tech" />
            </Field>
            <Field>
              <FieldLabel htmlFor="tts-commands">{t("settings.tts.commandNames")}</FieldLabel>
              <Input
                id="tts-commands"
                value={settings.commandNames.join(", ")}
                onChange={(e) =>
                  patch({
                    commandNames: e.target.value
                      .split(",")
                      .map((s) => s.trim().replace(/^!+/, ""))
                      .filter(Boolean),
                  })
                }
                className="text-tech"
              />
              <FieldHint>{t("settings.tts.commandNamesHint")}</FieldHint>
            </Field>
          </div>

          <div className="grid gap-2.5 md:grid-cols-3">
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-field p-3.5">
              <FieldLabel htmlFor="tts-announce" className="cursor-pointer">{t("settings.tts.announceName")}</FieldLabel>
              <Switch id="tts-announce" checked={settings.announceName} onCheckedChange={(v) => patch({ announceName: v })} />
            </div>
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-field p-3.5">
              <FieldLabel htmlFor="tts-redemptions" className="cursor-pointer">{t("settings.tts.readRedemptions")}</FieldLabel>
              <Switch id="tts-redemptions" checked={settings.readChannelPointRedemptions}
                onCheckedChange={(v) => patch({ readChannelPointRedemptions: v })} />
            </div>
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-field p-3.5">
              <FieldLabel htmlFor="tts-resubs" className="cursor-pointer">{t("settings.tts.readResubs")}</FieldLabel>
              <Switch id="tts-resubs" checked={settings.readResubs} onCheckedChange={(v) => patch({ readResubs: v })} />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t(`settings.tts.providers.${settings.provider}`)}</CardTitle>
          <CardDescription>{t("settings.tts.provider")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {settings.provider === "system" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="sys-voice">{t("settings.tts.providerSettings.system.voice")}</FieldLabel>
                <div className="space-y-2">
                  {voices.length > 0 ? (
                    <Select
                      value={voices.some((v) => v.id === (settings.providers.system.voiceName ?? "")) ? settings.providers.system.voiceName : "__default__"}
                      onValueChange={(val) =>
                        patchProvider("system", { voiceName: val === "__default__" ? "" : val })
                      }
                    >
                      <SelectTrigger aria-label={t("settings.tts.providerSettings.system.voiceList")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__default__">{t("settings.tts.providerSettings.system.voiceDefault")}</SelectItem>
                        {voices.map((v) => (
                          <SelectItem key={v.id} value={v.id}>
                            {v.name} ({v.id}{v.gender ? ` · ${v.gender}` : ""})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : null}
                  <div className="flex gap-2">
                    <Input id="sys-voice" placeholder="de, en-us" value={settings.providers.system.voiceName ?? ""}
                      onChange={(e) => patchProvider("system", { voiceName: e.target.value })} />
                    <Button type="button" variant="outline" size="sm" disabled={!testText.trim() || tooLong} busy={testSpeaking}
                      onClick={() => void runTest()}>
                      {t("settings.tts.test.speak")}
                    </Button>
                  </div>
                </div>
              </Field>
              <Field>
                <FieldLabel htmlFor="sys-rate">{t("settings.tts.providerSettings.system.rate")}</FieldLabel>
                <NumberInput id="sys-rate" value={settings.providers.system.rate ?? 160}
                  onValueChange={(rate) => patchProvider("system", { rate })} className="text-tech" />
              </Field>
              <Field>
                <FieldLabel htmlFor="sys-pitch">{t("settings.tts.providerSettings.system.pitch")}</FieldLabel>
                <NumberInput id="sys-pitch" min={0} max={99} value={settings.providers.system.pitch ?? 50}
                  onValueChange={(pitch) => patchProvider("system", { pitch })} className="text-tech" />
              </Field>
              <Field>
                <FieldLabel htmlFor="sys-volume">{t("settings.tts.providerSettings.system.volume")}</FieldLabel>
                <NumberInput id="sys-volume" min={0} max={200} value={settings.providers.system.volume ?? 100}
                  onValueChange={(volume) => patchProvider("system", { volume })} className="text-tech" />
              </Field>
            </div>
          ) : null}

          {settings.provider === "webspeech" ? (
            <Alert variant="info">{t("settings.tts.providers.webspeech")}</Alert>
          ) : null}

          {settings.provider === "elevenlabs" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="el-voice">{t("settings.tts.providerSettings.elevenlabs.voiceId")}</FieldLabel>
                <Input id="el-voice" value={settings.providers.elevenlabs.voiceId ?? ""}
                  onChange={(e) => patchProvider("elevenlabs", { voiceId: e.target.value })} className="text-tech" />
              </Field>
              <Field>
                <FieldLabel htmlFor="el-model">{t("settings.tts.providerSettings.elevenlabs.model")}</FieldLabel>
                <Input id="el-model" value={settings.providers.elevenlabs.model ?? ""}
                  onChange={(e) => patchProvider("elevenlabs", { model: e.target.value })} className="text-tech" />
              </Field>
              <SecretField
                id="el-key"
                label={t("settings.tts.providerSettings.elevenlabs.apiKey")}
                state={secretState("tts.elevenlabs.apiKey")}
                onSave={(v) => storeSecret("tts.elevenlabs.apiKey", v)}
                saveLabel={t("common.save")}
              />
            </div>
          ) : null}

          {settings.provider === "polly" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="polly-region">{t("settings.tts.providerSettings.polly.region")}</FieldLabel>
                <Input id="polly-region" value={settings.providers.polly.region ?? ""}
                  onChange={(e) => patchProvider("polly", { region: e.target.value })} className="text-tech" />
              </Field>
              <Field>
                <FieldLabel htmlFor="polly-voice">{t("settings.tts.providerSettings.polly.voiceId")}</FieldLabel>
                <Input id="polly-voice" value={settings.providers.polly.voiceId ?? ""}
                  onChange={(e) => patchProvider("polly", { voiceId: e.target.value })} className="text-tech" />
              </Field>
              <Field>
                <FieldLabel htmlFor="polly-engine">{t("settings.tts.providerSettings.polly.engine")}</FieldLabel>
                <Select
                  value={settings.providers.polly.engine ?? "neural"}
                  onValueChange={(v) => patchProvider("polly", { engine: v as "standard" | "neural" })}
                >
                  <SelectTrigger id="polly-engine"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="standard">standard</SelectItem>
                    <SelectItem value="neural">neural</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <SecretField
                id="polly-akid"
                label={t("settings.tts.providerSettings.polly.accessKeyId")}
                state={secretState("tts.polly.accessKeyId")}
                onSave={(v) => storeSecret("tts.polly.accessKeyId", v)}
                saveLabel={t("common.save")}
              />
              <SecretField
                id="polly-secret"
                label={t("settings.tts.providerSettings.polly.secretAccessKey")}
                state={secretState("tts.polly.secretAccessKey")}
                onSave={(v) => storeSecret("tts.polly.secretAccessKey", v)}
                saveLabel={t("common.save")}
              />
              <div className="sm:col-span-2">
                <Alert variant="warning">{t("settings.tts.providerSettings.polly.boundary")}</Alert>
              </div>
            </div>
          ) : null}

          {settings.provider === "piper" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="piper-url">{t("settings.tts.providerSettings.piper.endpointUrl")}</FieldLabel>
                <Input id="piper-url" value={settings.providers.piper.endpointUrl ?? ""}
                  onChange={(e) => patchProvider("piper", { endpointUrl: e.target.value })} className="text-tech" />
                <FieldHint>{t("settings.tts.providerSettings.piper.endpointHint")}</FieldHint>
              </Field>
              <Field>
                <FieldLabel htmlFor="piper-model">{t("settings.tts.providerSettings.piper.model")}</FieldLabel>
                <Input id="piper-model" value={settings.providers.piper.model ?? ""}
                  onChange={(e) => patchProvider("piper", { model: e.target.value })} className="text-tech" />
              </Field>
              <SecretField
                id="piper-token"
                label={t("settings.tts.providerSettings.piper.token")}
                state={secretState("tts.piper.token")}
                onSave={(v) => storeSecret("tts.piper.token", v)}
                saveLabel={t("common.save")}
              />
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* eSpeak ist ein Linux-Paket: Unter Windows nur zeigen, wenn jemand es selbst installiert hat. */}
      {isWindows() && !engine?.available ? null : (
        <Card>
          <CardHeader>
            <CardTitle>{t("settings.tts.localEngines.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            {engine?.available ? (
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="success">{t("settings.tts.localEngines.espeakAvailable", { path: engine.path ?? "espeak-ng" })}</Badge>
                {engine.version ? <Badge variant="outline">{t("settings.tts.localEngines.version", { version: engine.version })}</Badge> : null}
              </div>
            ) : (
              <Alert variant="warning">{t("settings.tts.localEngines.espeakMissing")}</Alert>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.tts.test.title")}</CardTitle>
          <CardDescription>{t("settings.tts.test.hint")}</CardDescription>
          <AppLink className="text-label underline underline-offset-2" to="/settings/audio?focus=audio-check">
            {t("settings.audio.test.title")}
          </AppLink>
        </CardHeader>
        <CardContent className="space-y-3">
          <Textarea
            value={testText}
            onChange={(e) => setTestText(e.target.value)}
            placeholder={t("settings.tts.test.placeholder")}
            rows={3}
            aria-label={t("settings.tts.test.title")}
          />
          {tooLong ? (
            <Alert variant="destructive">{t("settings.tts.tooLong", { max: String(settings.maxChars) })}</Alert>
          ) : null}
          <div className="flex gap-2">
            <Button size="sm" disabled={!testText.trim() || tooLong} busy={testSpeaking} onClick={() => void runTest()}>
              {t("settings.tts.test.speak")}
            </Button>
            {testJobId && testSpeaking ? (
              <Button variant="ghost" size="sm" onClick={() => { ttsService.cancel(testJobId); setTestSpeaking(false); }}>
                {t("settings.tts.test.cancel")}
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button busy={busy} onClick={() => void saveAll()}>
          {t("common.save")}
        </Button>
      </div>
    </div>
  );
}

/** Passwortfeld für registrierte Secrets — Wert verlässt das Feld nur verschlüsselt. */
function SecretField({ id, label, state, onSave, saveLabel }: {
  id: string;
  label: string;
  state: string;
  onSave: (value: string) => Promise<void>;
  saveLabel: string;
}): React.JSX.Element {
  const [value, setValue] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex gap-2">
        <Input
          id={id}
          type="password"
          autoComplete="new-password"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="••••••••"
        />
        <Button
          variant="outline"
          size="sm"
          disabled={!value.trim()}
          busy={busy}
          onClick={async () => {
            setBusy(true);
            await onSave(value);
            setValue("");
            setBusy(false);
          }}
        >
          {saveLabel}
        </Button>
      </div>
      <FieldHint>{state}</FieldHint>
    </Field>
  );
}
