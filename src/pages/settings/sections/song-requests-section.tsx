/**
 * Song-Requests-Section (§16): Chat-Trigger !sr, Queue-Grenze, Freigabepflicht.
 *
 * Schreibt die REGISTRIERTEN Settings-Keys songrequests.enabled /
 * songrequests.maxQueueLength / songrequests.approvalRequired direkt via
 * settingsRepo (Muster der Ko-fi-Karte aus local-control-section) — die Keys
 * gehören bewusst nicht zu AppSettings/composeAppSettings; der Hook
 * (use-songrequests) und der Store lesen sie roh. Ohne diese Section hätte !sr
 * keinen Schreiber und bliebe dauerhaft still deaktiviert (Audit-Befund 11.11.),
 * und `approvalRequired` hätte einen Leser aber keinen Schreiber (Klasse E).
 *
 * §06: Lesefehler ⇒ ehrlicher Fehlerhinweis + Standardwerte, es wird nichts
 * gespeichert; Erfolgs-Toast erst nach bestätigter Persistenz.
 */

import * as React from "react";
import { Link } from "react-router";
import { ExternalLink } from "lucide-react";
import {
  DEFAULT_SONGREQUEST_PLAYBACK_TARGET,
  DEFAULT_SONGREQUEST_QUEUE_LIMIT,
  parseSongRequestPlaybackTarget,
  SONGREQUEST_QUEUE_LIMIT_MAX,
  SONGREQUEST_QUEUE_LIMIT_MIN,
  type SongRequestPlaybackTarget,
} from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { settingsRepo } from "@/services/database/repositories/settings";
import { useSongRequestStore } from "@/stores/useSongRequestStore";
import { useRegisterDirty } from "@/stores/useUnsavedStore";

export function SongRequestsSection(): React.JSX.Element {
  const { t } = useI18n();
  const [enabled, setEnabled] = React.useState(false);
  const [maxQueue, setMaxQueue] = React.useState<number>(DEFAULT_SONGREQUEST_QUEUE_LIMIT);
  const [savedMaxQueue, setSavedMaxQueue] = React.useState<number>(DEFAULT_SONGREQUEST_QUEUE_LIMIT);
  const [approvalRequired, setApprovalRequired] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [loadError, setLoadError] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    settingsRepo
      .getAll()
      .then((all) => {
        if (cancelled) return;
        setEnabled(all["songrequests.enabled"] === true);
        const raw = all["songrequests.maxQueueLength"];
        const loadedMax = typeof raw === "number" && raw > 0 ? raw : DEFAULT_SONGREQUEST_QUEUE_LIMIT;
        setMaxQueue(loadedMax);
        setSavedMaxQueue(loadedMax);
        setApprovalRequired(all["songrequests.approvalRequired"] === true);
      })
      .catch(() => {
        // Nicht als „deaktiviert" speichern/überschreiben — nur anzeigen (§06).
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = async (
    next: { enabled?: boolean; maxQueue?: number; approvalRequired?: boolean },
  ): Promise<boolean> => {
    const nextEnabled = next.enabled ?? enabled;
    const nextApproval = next.approvalRequired ?? approvalRequired;
    const clamped = Math.min(
      SONGREQUEST_QUEUE_LIMIT_MAX,
      Math.max(SONGREQUEST_QUEUE_LIMIT_MIN, Math.floor(next.maxQueue ?? maxQueue) || SONGREQUEST_QUEUE_LIMIT_MIN),
    );
    setBusy(true);
    try {
      await settingsRepo.setMany([
        ["songrequests.enabled", nextEnabled],
        ["songrequests.maxQueueLength", clamped],
        ["songrequests.approvalRequired", nextApproval],
      ]);
      setEnabled(nextEnabled);
      setMaxQueue(clamped);
      setSavedMaxQueue(clamped);
      setApprovalRequired(nextApproval);
      toast.success(t("common.saved"));
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
      return false;
    } finally {
      setBusy(false);
    }
  };

  useRegisterDirty("settings.songRequests.trigger", enabled && maxQueue !== savedMaxQueue, {
    onSave: () => persist({}),
    onReset: () => setMaxQueue(savedMaxQueue),
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-card-title">{t("settings.songRequests.title")}</h2>
        <Button asChild variant="outline" size="sm">
          <Link to="/">
            <ExternalLink aria-hidden="true" className="size-3.5" />
            {t("settings.songRequests.queueLink")}
          </Link>
        </Button>
      </div>
      {loadError ? <Alert variant="warning">{t("settings.songRequests.loadError")}</Alert> : null}
      <Card>
        <CardHeader>
          <CardTitle>{t("settings.songRequests.triggerTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-field p-3.5">
            <div>
              <FieldLabel htmlFor="sr-enabled" className="cursor-pointer font-semibold">
                {t("settings.songRequests.enabled")}
              </FieldLabel>
              <FieldHint>{t("settings.songRequests.enabledHint")}</FieldHint>
            </div>
            <Switch
              id="sr-enabled"
              checked={enabled}
              disabled={busy}
              onCheckedChange={(v) => void persist({ enabled: v })}
            />
          </div>
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-field p-3.5">
            <div>
              <FieldLabel htmlFor="sr-approval" className="cursor-pointer font-semibold">
                {t("settings.songRequests.approval")}
              </FieldLabel>
              <FieldHint>{t("settings.songRequests.approvalHint")}</FieldHint>
            </div>
            <Switch
              id="sr-approval"
              checked={approvalRequired}
              disabled={!enabled || busy}
              onCheckedChange={(v) => void persist({ approvalRequired: v })}
            />
          </div>
          <Field>
            <FieldLabel htmlFor="sr-max">{t("settings.songRequests.maxQueue")}</FieldLabel>
            <NumberInput
              id="sr-max"
              min={SONGREQUEST_QUEUE_LIMIT_MIN}
              max={SONGREQUEST_QUEUE_LIMIT_MAX}
              value={maxQueue}
              disabled={!enabled || busy}
              onValueChange={setMaxQueue}
              className="max-w-xs"
            />
            <FieldHint>{t("settings.songRequests.maxQueueHint")}</FieldHint>
          </Field>
          <Button
            variant="outline"
            size="sm"
            busy={busy}
            disabled={!enabled}
            onClick={() => void persist({})}
          >
            {t("common.save")}
          </Button>
        </CardContent>
      </Card>

      <PlaybackTargetCard />

      <MusicModeCard />
    </div>
  );
}

/**
 * Wiedergabeziel des Song-Players (16.11.2026): OBS-Musikquelle (eigene
 * Audiospur, z. B. ohne VOD) oder App-Fenster. Speichert sofort und lädt die
 * Store-Policy neu, damit ein laufender Player auf das neue Ziel wechselt.
 */
function PlaybackTargetCard(): React.JSX.Element {
  const { t } = useI18n();
  const [target, setTarget] = React.useState<SongRequestPlaybackTarget>(DEFAULT_SONGREQUEST_PLAYBACK_TARGET);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    settingsRepo
      .getAll()
      .then((all) => {
        if (!cancelled) setTarget(parseSongRequestPlaybackTarget(all["songrequests.playbackTarget"]));
      })
      .catch(() => undefined); // Lesefehler zeigt die Hauptkarte bereits an
    return () => {
      cancelled = true;
    };
  }, []);

  const change = async (value: string): Promise<void> => {
    const next = parseSongRequestPlaybackTarget(value);
    setBusy(true);
    try {
      await settingsRepo.set("songrequests.playbackTarget", next);
      setTarget(next);
      await useSongRequestStore.getState().loadPolicy();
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
        <CardTitle>{t("settings.songRequests.playback.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <Field>
          <FieldLabel htmlFor="sr-playback-target">{t("settings.songRequests.playback.label")}</FieldLabel>
          <Select value={target} disabled={busy} onValueChange={(v) => void change(v)}>
            <SelectTrigger id="sr-playback-target" className="max-w-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="obs">{t("settings.songRequests.playback.obs")}</SelectItem>
              <SelectItem value="app">{t("settings.songRequests.playback.app")}</SelectItem>
            </SelectContent>
          </Select>
          <FieldHint>
            {target === "obs" ? t("settings.songRequests.playback.obsHint") : t("settings.songRequests.playback.appHint")}
          </FieldHint>
        </Field>
        {target === "obs" ? (
          <Button asChild variant="outline" size="sm">
            <Link to="/overlays">
              <ExternalLink aria-hidden="true" className="size-3.5" />
              {t("settings.songRequests.playback.overlayLink")}
            </Link>
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}

function MusicModeCard(): React.JSX.Element {
  const { t } = useI18n();
  const [musicMode, setMusicMode] = React.useState<"youtube" | "lastfm">("youtube");
  const [lastfmUser, setLastfmUser] = React.useState("");
  const [lastfmApiKey, setLastfmApiKey] = React.useState("");
  const [savedMusic, setSavedMusic] = React.useState({
    musicMode: "youtube" as "youtube" | "lastfm",
    lastfmUser: "",
    lastfmApiKey: "",
  });
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    settingsRepo
      .getAll()
      .then((all) => {
        const mode = all["songrequests.musicMode"] === "lastfm" ? "lastfm" : "youtube";
        const user = typeof all["songrequests.lastfmUser"] === "string" ? all["songrequests.lastfmUser"] : "";
        const apiKey = typeof all["songrequests.lastfmApiKey"] === "string" ? all["songrequests.lastfmApiKey"] : "";
        setMusicMode(mode);
        setLastfmUser(user);
        setLastfmApiKey(apiKey);
        setSavedMusic({ musicMode: mode, lastfmUser: user, lastfmApiKey: apiKey });
      })
      .catch(() => undefined);
  }, []);

  const saveMusicSettings = async (): Promise<boolean> => {
    setSaving(true);
    try {
      const nextUser = lastfmUser.trim();
      const nextKey = lastfmApiKey.trim();
      await settingsRepo.setMany([
        ["songrequests.musicMode", musicMode],
        ["songrequests.lastfmUser", nextUser],
        ["songrequests.lastfmApiKey", nextKey],
      ]);
      setSavedMusic({ musicMode, lastfmUser: nextUser, lastfmApiKey: nextKey });
      toast.success(t("common.saved"));
      return true;
    } catch {
      toast.error(t("errors.saveFailed"));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const musicDirty =
    musicMode !== savedMusic.musicMode ||
    lastfmUser.trim() !== savedMusic.lastfmUser ||
    lastfmApiKey.trim() !== savedMusic.lastfmApiKey;

  useRegisterDirty("settings.songRequests.music", musicDirty, {
    onSave: saveMusicSettings,
    onReset: () => {
      setMusicMode(savedMusic.musicMode);
      setLastfmUser(savedMusic.lastfmUser);
      setLastfmApiKey(savedMusic.lastfmApiKey);
    },
  });

  const lastfmFields = (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field>
        <FieldLabel htmlFor="sr-lastfm-user">{t("settings.songRequests.musicMode.lastfmUser")}</FieldLabel>
        <Input
          id="sr-lastfm-user"
          value={lastfmUser}
          onChange={(e) => setLastfmUser(e.target.value)}
          placeholder="lastfm_username"
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="sr-lastfm-apikey">{t("settings.songRequests.musicMode.lastfmApiKey")}</FieldLabel>
        <Input
          id="sr-lastfm-apikey"
          type="password"
          autoComplete="off"
          value={lastfmApiKey}
          onChange={(e) => setLastfmApiKey(e.target.value)}
          placeholder="••••••••••••••••"
        />
      </Field>
    </div>
  );

  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>{t("settings.songRequests.musicMode.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <Field>
          <FieldLabel>{t("settings.songRequests.musicMode.label")}</FieldLabel>
          <SegmentedControl
            value={musicMode}
            ariaLabel={t("settings.songRequests.musicMode.label")}
            options={[
              { value: "youtube", label: t("settings.songRequests.musicMode.youtube") },
              { value: "lastfm", label: t("settings.songRequests.musicMode.lastfm") },
            ]}
            onChange={(v) => setMusicMode(v === "lastfm" ? "lastfm" : "youtube")}
          />
          <FieldHint>{t("settings.songRequests.musicMode.hint")}</FieldHint>
        </Field>
        {musicMode === "lastfm" ? (
          lastfmFields
        ) : (
          <details className="rounded-2xl border border-border/70 bg-secondary/20 px-3 py-2">
            <summary className="cursor-pointer select-none text-caption font-medium text-muted-foreground hover:text-foreground">
              {t("settings.songRequests.musicMode.configureLastfm")}
            </summary>
            <div className="pt-3">{lastfmFields}</div>
          </details>
        )}
        <Button size="sm" busy={saving} onClick={() => void saveMusicSettings()}>
          {t("common.save")}
        </Button>
      </CardContent>
    </Card>
  );
}
