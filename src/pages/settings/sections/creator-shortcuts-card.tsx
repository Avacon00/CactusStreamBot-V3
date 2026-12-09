import * as React from "react";
import { useLocation } from "react-router";
import { ArrowDown, ArrowUp, Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n";
import {
  creatorLauncher,
  launcherErrorKey,
  type LauncherBrowser,
  type LauncherChoice,
  type LauncherEntry,
  type LauncherPrefs,
} from "@/services/creator-launcher";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useRegisterDirty } from "@/stores/useUnsavedStore";

const SELECT = "min-h-10 w-full min-w-0 rounded-xl border border-input bg-field px-3 text-label focus-visible:outline-2 focus-visible:outline-ring";
const PRESETS = ["discord", "discordWeb", "instagram", "x", "twitch", "youtube", "link", "app"] as const;
type Preset = (typeof PRESETS)[number];
const MAX_ENTRIES = 64;
const SYSTEM_BROWSER = { kind: "system" } as const;
const DEFAULT_BROWSER_ID = "creator-default-browser";

const WEB_PRESETS = {
  discordWeb: { url: "https://discord.com/app", icon: "discord" },
  instagram: { url: "https://www.instagram.com/", icon: "instagram" },
  x: { url: "https://x.com/", icon: "x" },
  youtube: { url: "https://studio.youtube.com/", icon: "youtube" },
  link: { url: "", icon: "link" },
} as const;

function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function webBrowser(entry: LauncherEntry): LauncherBrowser | null {
  return entry.target.kind === "app" ? null : entry.target.browser;
}

function BrowserPicker({ id, label, value, inherited, choices, onChange, onPick }: {
  id: string;
  label: string;
  value: LauncherBrowser | null;
  inherited?: LauncherBrowser | null;
  choices: LauncherChoice[];
  onChange: (browser: LauncherBrowser | null) => void;
  onPick: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const browserList = choices.filter((choice) => choice.kind === "browser");
  const selectedId = value?.kind === "selected" ? value.appId : undefined;
  const selected = browserList.find((choice) => choice.id === selectedId);
  const effective = value ?? inherited;
  const effectiveChoice = effective?.kind === "selected" ? browserList.find((choice) => choice.id === effective.appId) : undefined;
  const effectiveLabel = effective?.kind === "selected"
    ? effectiveChoice?.available
      ? effectiveChoice.name
      : t("creator.settings.unavailable")
    : t("creator.settings.systemBrowser");
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex flex-wrap items-center gap-2">
        <select
          id={id}
          className={SELECT + " flex-1"}
          value={selectedId !== undefined ? "app:" + selectedId : value === null && inherited !== undefined ? "inherit" : "system"}
          onChange={(event) => {
            const next = event.target.value;
            onChange(next === "inherit" ? null : next === "system" ? SYSTEM_BROWSER : { kind: "selected", appId: next.slice(4) });
          }}
        >
          {inherited !== undefined ? <option value="inherit">{t("creator.settings.inheritBrowser")}</option> : null}
          <option value="system">{t("creator.settings.systemBrowser")}</option>
          {browserList.filter((choice) => choice.available || choice.id === selectedId).map((choice) => (
            <option key={choice.id} value={"app:" + choice.id} disabled={!choice.available}>
              {choice.available ? choice.name : t("creator.settings.missingChoice", { name: choice.name })}
            </option>
          ))}
          {selectedId !== undefined && !selected ? <option value={"app:" + selectedId} disabled>{t("creator.settings.unavailable")}</option> : null}
        </select>
        <Button type="button" variant="outline" size="sm" onClick={onPick}>{t("creator.settings.chooseBrowser")}</Button>
      </div>
      <FieldHint>{t("creator.settings.opensIn", { browser: effectiveLabel })}</FieldHint>
    </Field>
  );
}

export function CreatorShortcutsCard(): React.JSX.Element {
  const { t } = useI18n();
  const activeChannel = useConnectionStore((state) => state.twitch.activeChannel);
  const [saved, setSaved] = React.useState<LauncherPrefs | null>(null);
  const [draft, setDraft] = React.useState<LauncherPrefs | null>(null);
  const [choices, setChoices] = React.useState<LauncherChoice[]>([]);
  const [preset, setPreset] = React.useState<Preset>("discord");
  const [loadError, setLoadError] = React.useState(false);
  const [reload, retryLoad] = React.useReducer((key: number) => key + 1, 0);
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<string>();
  const [error, setError] = React.useState<{ text: string; browserId?: string }>();

  React.useEffect(() => {
    let cancelled = false;
    setLoadError(false);
    void Promise.all([creatorLauncher.config(), creatorLauncher.choices()])
      .then(([prefs, installed]) => {
        if (cancelled) return;
        setSaved(prefs);
        setDraft(prefs);
        setChoices(installed);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => { cancelled = true; };
  }, [reload]);

  const location = useLocation();
  const cardRef = React.useRef<HTMLDivElement>(null);
  const ready = draft !== null;
  React.useEffect(() => {
    if (!ready) return;
    const id = new URLSearchParams(location.search).get("focus");
    if (!id || (id !== DEFAULT_BROWSER_ID && !id.startsWith("creator-browser-"))) return;
    const select = document.getElementById(id);
    if (!select || !cardRef.current?.contains(select)) return;
    select.focus({ preventScroll: true });
    select.scrollIntoView?.({ behavior: "auto", block: "nearest" });
  }, [location.key, location.search, ready]);

  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved);
  const invalid = draft?.entries.some((entry) => !entry.name.trim() ||
    (entry.target.kind === "app" && !entry.target.appId) ||
    (entry.target.kind === "web" && !isHttpsUrl(entry.target.url))) ?? false;

  async function perform(action: () => Promise<void>, fallback: string, browserId = DEFAULT_BROWSER_ID): Promise<boolean> {
    setError(undefined);
    setStatus(undefined);
    setBusy(true);
    try {
      await action();
      return true;
    } catch (err) {
      const key = launcherErrorKey(err);
      setError({
        text: t(key === "creator.errors.failed" ? `creator.settings.errors.${fallback}` : key),
        browserId: key === "creator.errors.browserMissing" ? browserId : undefined,
      });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save(): Promise<boolean> {
    if (draft === null || invalid) {
      setError({ text: t("creator.settings.errors.completeEntries") });
      return false;
    }
    return perform(async () => {
      const stored = await creatorLauncher.save(draft);
      setSaved(stored);
      setDraft(stored);
      setStatus(t("common.saved"));
    }, "saveFailed");
  }

  useRegisterDirty("settings.localControl.creatorShortcuts", dirty, {
    onSave: save,
    onReset: () => {
      setDraft(saved);
      setError(undefined);
      setStatus(undefined);
    },
  });

  function edit(id: string, update: (entry: LauncherEntry) => LauncherEntry): void {
    setError(undefined);
    setStatus(undefined);
    setDraft((prev) => prev && { ...prev, entries: prev.entries.map((entry) => entry.id === id ? update(entry) : entry) });
  }

  function selectDefault(browser: LauncherBrowser | null): void {
    setError(undefined);
    setStatus(undefined);
    setDraft((prev) => prev && { ...prev, defaultBrowser: browser });
  }

  function add(): void {
    const id = crypto.randomUUID();
    const name = t(`creator.settings.presets.${preset}`);
    let entry: LauncherEntry;
    if (preset === "discord" || preset === "app") {
      const appId = preset === "discord" && choices.some((choice) => choice.id === "discord" && choice.available) ? "discord" : "";
      entry = { id, name, icon: preset, target: { kind: "app", appId } };
    } else if (preset === "twitch") {
      entry = { id, name, icon: "twitch", target: { kind: "twitch", browser: null } };
    } else {
      const web = WEB_PRESETS[preset];
      entry = { id, name, icon: web.icon, target: { kind: "web", url: web.url, browser: null } };
    }
    setDraft((prev) => prev && { ...prev, entries: [...prev.entries, entry] });
  }

  function move(index: number, to: number): void {
    setDraft((prev) => {
      const entry = prev?.entries[index];
      if (!prev || !entry || to < 0 || to >= prev.entries.length) return prev;
      const entries = [...prev.entries];
      entries.splice(index, 1);
      entries.splice(to, 0, entry);
      return { ...prev, entries };
    });
  }

  function pickFile(kind: "program" | "browser", useChoice: (choice: LauncherChoice) => void): void {
    void perform(async () => {
      const choice = await creatorLauncher.chooseFile(kind, t(kind === "program" ? "creator.settings.chooseProgram" : "creator.settings.chooseBrowser"));
      if (choice) {
        setChoices((prev) => [...prev.filter((item) => item.id !== choice.id), choice]);
        useChoice(choice);
      }
    }, "pickerFailed");
  }

  return (
    <Card ref={cardRef}>
      <CardHeader>
        <CardTitle id="creator-shortcuts" tabIndex={-1}>{t("creator.settings.title")}</CardTitle>
        <CardDescription className="text-label">{t("creator.settings.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {loadError ? <Alert variant="destructive" onRetry={retryLoad}>{t("creator.settings.errors.loadFailed")}</Alert> : null}
        {!draft && !loadError ? <p role="status">{t("common.loading")}</p> : null}
        {error ? (
          <Alert variant="destructive">
            <p>{error.text}</p>
            {error.browserId ? (
              <Button type="button" variant="outline" size="sm" onClick={() => document.getElementById(error.browserId ?? DEFAULT_BROWSER_ID)?.focus()}>
                {t("creator.settings.reselectBrowser")}
              </Button>
            ) : null}
          </Alert>
        ) : null}
        {draft ? (
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            <BrowserPicker
              id={DEFAULT_BROWSER_ID}
              label={t("creator.settings.defaultBrowser")}
              value={draft.defaultBrowser}
              choices={choices}
              onChange={selectDefault}
              onPick={() => pickFile("browser", (choice) => selectDefault({ kind: "selected", appId: choice.id }))}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void perform(async () => {
                const installed = await creatorLauncher.choices();
                setChoices(installed);
                if (installed.some((choice) => choice.id === "discord" && choice.available)) {
                  setDraft((prev) => prev && { ...prev, entries: prev.entries.map((entry) =>
                    entry.icon === "discord" && entry.target.kind === "app" && !entry.target.appId
                      ? { ...entry, target: { kind: "app", appId: "discord" } }
                      : entry,
                  ) });
                }
                setStatus(t("creator.settings.searchComplete"));
              }, "searchFailed")}
            >
              <RefreshCw aria-hidden="true" className="size-4" />{t("creator.settings.searchApps")}
            </Button>
            <Field>
              <FieldLabel htmlFor="creator-preset">{t("creator.settings.addEntry")}</FieldLabel>
              <div className="flex flex-wrap items-center gap-2">
                <select id="creator-preset" className={SELECT + " flex-1"} value={preset} onChange={(e) => setPreset(e.target.value as Preset)}>
                  {PRESETS.map((kind) => <option key={kind} value={kind}>{t(`creator.settings.presets.${kind}`)}</option>)}
                </select>
                <Button type="button" variant="outline" onClick={add} disabled={draft.entries.length >= MAX_ENTRIES}>
                  <Plus aria-hidden="true" className="size-4" />{t("common.add")}
                </Button>
              </div>
              {draft.entries.length >= MAX_ENTRIES ? <FieldHint>{t("creator.settings.entryLimit")}</FieldHint> : null}
            </Field>
            {draft.entries.length === 0 ? <p className="text-label text-muted-foreground">{t("creator.settings.empty")}</p> : null}
            <ol className="space-y-3">
              {draft.entries.map((entry, index) => {
                const target = entry.target;
                const name = entry.name.trim() || t("creator.settings.unnamed");
                const program = target.kind === "app" ? choices.find((choice) => choice.id === target.appId) : undefined;
                const browserId = "creator-browser-" + entry.id;
                const updateBrowser = (browser: LauncherBrowser | null): void =>
                  edit(entry.id, (current) => current.target.kind === "app" ? current : { ...current, target: { ...current.target, browser } });
                return (
                  <li key={entry.id} className="min-w-0 space-y-3 rounded-2xl border border-border bg-field p-3.5">
                    <Field>
                      <FieldLabel htmlFor={"creator-name-" + entry.id}>{t("creator.settings.name")}</FieldLabel>
                      <Input id={"creator-name-" + entry.id} value={entry.name} maxLength={80} onChange={(e) => {
                        const name = e.target.value;
                        edit(entry.id, (current) => ({ ...current, name }));
                      }} />
                    </Field>
                    {target.kind === "app" ? (
                      <Field>
                        <FieldLabel htmlFor={"creator-program-" + entry.id}>{t("creator.settings.program")}</FieldLabel>
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            id={"creator-program-" + entry.id}
                            className={SELECT + " flex-1"}
                            value={target.appId}
                            onChange={(event) => {
                              const appId = event.target.value;
                              edit(entry.id, (current) => ({ ...current, target: { kind: "app", appId } }));
                            }}
                          >
                            <option value="">{t("creator.settings.noProgram")}</option>
                            {choices.filter((choice) => choice.kind === "program" && (choice.available || choice.id === target.appId)).map((choice) => (
                              <option key={choice.id} value={choice.id} disabled={!choice.available}>
                                {choice.available ? choice.name : t("creator.settings.missingChoice", { name: choice.name })}
                              </option>
                            ))}
                            {target.appId && !program ? <option value={target.appId} disabled>{t("creator.settings.unavailable")}</option> : null}
                          </select>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => pickFile("program", (choice) => edit(entry.id, (current) => ({ ...current, target: { kind: "app", appId: choice.id } })))}
                          >
                            {t("creator.settings.chooseProgram")}
                          </Button>
                        </div>
                        {!target.appId || !program?.available ? <FieldHint>{t("creator.settings.programHint")}</FieldHint> : null}
                      </Field>
                    ) : (
                      <>
                        {target.kind === "web" ? (
                          <Field>
                            <FieldLabel htmlFor={"creator-url-" + entry.id}>{t("creator.settings.url")}</FieldLabel>
                            <Input
                              id={"creator-url-" + entry.id} type="url" placeholder="https://" value={target.url}
                              aria-invalid={target.url !== "" && !isHttpsUrl(target.url)}
                              onChange={(event) => {
                                const url = event.target.value;
                                edit(entry.id, (current) => current.target.kind !== "web" ? current : { ...current, target: { ...current.target, url } });
                              }}
                            />
                            <FieldHint>{t("creator.settings.urlHint")}</FieldHint>
                          </Field>
                        ) : <p className="text-label text-muted-foreground">{t("creator.settings.twitchHint")}</p>}
                        <BrowserPicker
                          id={browserId} label={t("creator.settings.entryBrowser", { name })}
                          value={target.browser} inherited={draft.defaultBrowser}
                          choices={choices} onChange={updateBrowser}
                          onPick={() => pickFile("browser", (choice) => updateBrowser({ kind: "selected", appId: choice.id }))}
                        />
                      </>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button" variant="outline" size="sm"
                        aria-label={t("creator.settings.test", { name })}
                        disabled={dirty || (target.kind === "twitch" && !activeChannel)}
                        onClick={() => void perform(async () => {
                          await creatorLauncher.open(entry.id, target.kind === "twitch" ? activeChannel : undefined);
                          setStatus(t("creator.settings.started"));
                        }, "launchFailed", webBrowser(entry) === null ? DEFAULT_BROWSER_ID : browserId)}
                      >
                        <Play aria-hidden="true" className="size-4" />{t("creator.settings.testButton")}
                      </Button>
                      <Button type="button" variant="ghost" size="sm" disabled={index === 0} aria-label={t("creator.settings.moveUp", { name })} onClick={() => move(index, index - 1)}>
                        <ArrowUp aria-hidden="true" className="size-4" />
                      </Button>
                      <Button type="button" variant="ghost" size="sm" disabled={index === draft.entries.length - 1} aria-label={t("creator.settings.moveDown", { name })} onClick={() => move(index, index + 1)}>
                        <ArrowDown aria-hidden="true" className="size-4" />
                      </Button>
                      <Button
                        type="button" variant="ghost" size="sm" aria-label={t("creator.settings.remove", { name })}
                        onClick={() => setDraft((prev) => prev && { ...prev, entries: prev.entries.filter((item) => item.id !== entry.id) })}
                      >
                        <Trash2 aria-hidden="true" className="size-4" />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ol>
            {dirty ? <p className="text-label text-muted-foreground">{t(invalid ? "creator.settings.errors.completeEntries" : "creator.settings.saveBeforeTest")}</p> : null}
            {status ? <p role="status" className="text-label text-muted-foreground">{status}</p> : null}
            <Button type="button" disabled={!dirty || invalid} onClick={() => void save()}>{t("common.save")}</Button>
          </fieldset>
        ) : null}
      </CardContent>
    </Card>
  );
}
