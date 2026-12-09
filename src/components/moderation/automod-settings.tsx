import * as React from "react";
import { RefreshCw } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/i18n";
import { AUTOMOD_CATEGORIES, twitchApi, type TwitchAutoModSettings } from "@/services/twitch/api";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useUiStore } from "@/stores/useUiStore";

export function AutoModSettings() {
  const { t } = useI18n();
  const connected = useConnectionStore((state) => state.twitch.api.state === "connected");

  return connected ? <ConnectedAutoModSettings /> : (
    <AutoModSettingsSection>
      <Alert variant="info">
        {t("moderation.live.disconnected")}{" "}
        <AppLink to="/settings/accounts" className="underline underline-offset-2">
          {t("settings.sections.accounts")}
        </AppLink>
      </Alert>
    </AutoModSettingsSection>
  );
}

function AutoModSettingsSection({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  return (
    <CollapsibleSection id="mod-automod-settings" tint="lila"
      title={t("moderation.automodSettings.title")} subtitle={t("moderation.automodSettings.subtitle")}>
      {children}
    </CollapsibleSection>
  );
}

function updateNeeded(saved: TwitchAutoModSettings, draft: TwitchAutoModSettings) {
  if (saved.overall !== draft.overall) return true;
  return draft.overall === null && AUTOMOD_CATEGORIES.some((key) => draft.categories[key] !== saved.categories[key]);
}

function ConnectedAutoModSettings() {
  const { t } = useI18n();
  const streamerMode = useUiStore((state) => state.streamerMode);
  const [saved, setSaved] = React.useState<TwitchAutoModSettings>();
  const [draft, setDraft] = React.useState<TwitchAutoModSettings>();
  const [operation, setOperation] = React.useState<"load" | "save">("load");
  const active = React.useRef<symbol | null>(null);
  const [busy, setBusy] = React.useState(true);
  const [error, setError] = React.useState<{ operation: "load" | "save"; detail: string }>();

  const fetchSettings = React.useCallback(async (next?: TwitchAutoModSettings) => {
    if (active.current !== null) return;
    const token = Symbol();
    active.current = token;
    const operation = next ? "save" : "load";
    setOperation(operation);
    setBusy(true);
    setError(undefined);
    try {
      const confirmed = next ? await twitchApi.updateAutoModSettings(next) : await twitchApi.getAutoModSettings();
      if (active.current !== token) return;
      setSaved(confirmed);
      setDraft(confirmed);
    } catch (err) {
      if (active.current !== token) return;
      setError({ operation, detail: err instanceof Error ? err.message : String(err) });
    } finally {
      if (active.current === token) {
        active.current = null;
        setBusy(false);
      }
    }
  }, []);

  React.useEffect(() => {
    void fetchSettings();
    return () => { active.current = null; };
  }, [fetchSettings]);

  const commit = (next: TwitchAutoModSettings) => {
    if (saved && updateNeeded(saved, next)) void fetchSettings(next);
  };
  const dirty = !!draft && !!saved && updateNeeded(saved, draft);

  return (
    <AutoModSettingsSection>
      {error ? (
        <Alert variant="destructive">
          {t(error.operation === "load" ? "moderation.automodSettings.loadError" : "moderation.automodSettings.saveError")}
          {!streamerMode ? <span className="block break-ids text-caption">{error.detail}</span> : null}
          <AppLink to="/settings/accounts" className="mt-1 inline-block underline underline-offset-2">
            {t("moderation.automodSettings.checkAuthorization")}
          </AppLink>
        </Alert>
      ) : null}
      {draft ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-field px-4 py-3">
            <FieldLabel htmlFor="mod-automod-overall">{t("moderation.automodSettings.overallMode")}</FieldLabel>
            <Switch id="mod-automod-overall" checked={draft.overall !== null} disabled={busy}
              onCheckedChange={(on) => setDraft({ ...draft, overall: on ? saved?.overall ?? 0 : null })} />
          </div>
          <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
            {draft.overall === null ? AUTOMOD_CATEGORIES.map((key) => (
              <AutoModSlider key={key} id={`automod-${key}`} label={t(`moderation.automodSettings.categories.${key}`)}
                level={draft.categories[key]} disabled={busy}
                onChange={(level) => setDraft({ ...draft, categories: { ...draft.categories, [key]: level } })}
                onCommit={(level) => commit({ ...draft, categories: { ...draft.categories, [key]: level } })} />
            )) : (
              <AutoModSlider id="automod-level" label={t("moderation.automodSettings.overallLevel")}
                level={draft.overall} disabled={busy}
                onChange={(level) => setDraft({ ...draft, overall: level })}
                onCommit={(level) => commit({ ...draft, overall: level })} />
            )}
          </div>
          <FieldHint>{t("moderation.automodSettings.levelHint")}</FieldHint>
        </>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" disabled={busy} busy={busy && operation === "load"}
          onClick={() => void fetchSettings()}>
          <RefreshCw aria-hidden="true" className="size-4" />
          {t("moderation.live.refresh")}
        </Button>
        {draft && (dirty || (busy && operation === "save")) ? (
          <Button size="sm" disabled={busy} busy={busy && operation === "save"} onClick={() => commit(draft)}>
            {t("common.save")}
          </Button>
        ) : null}
      </div>
    </AutoModSettingsSection>
  );
}

const sliderKeys = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

function AutoModSlider({ id, label, level, disabled, onChange, onCommit }: {
  id: string;
  label: string;
  level: number;
  disabled: boolean;
  onChange: (level: number) => void;
  onCommit: (level: number) => void;
}) {
  const changed = React.useRef(false);
  function commit(input: HTMLInputElement) {
    if (!changed.current) return;
    changed.current = false;
    onCommit(input.valueAsNumber);
  }
  return (
    <Field>
      <div className="flex items-baseline justify-between gap-2">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <output htmlFor={id} className="text-tech text-muted-foreground">{level}</output>
      </div>
      <input id={id} type="range" min={0} max={4} step={1} value={level} disabled={disabled}
        className="w-full accent-primary"
        onChange={(event) => {
          changed.current = true;
          onChange(event.currentTarget.valueAsNumber);
        }}
        onPointerUp={(event) => commit(event.currentTarget)}
        onKeyUp={(event) => { if (sliderKeys.has(event.key)) commit(event.currentTarget); }}
        onBlur={(event) => commit(event.currentTarget)} />
    </Field>
  );
}
