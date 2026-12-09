/**
 * Support-Section (§07/§26): Versionen, Pfade, Doku, Über.
 * - Versionen kommen aus dem echten Tauri-IPC (app_version) — keine
 *   hartkodierten Werte.
 * - Pfade (config/media/backup/log) werden echt aufgelöst; im Streamer-Modus
 *   maskiert. „Öffnen" nutzt den nativen Dateimanager.
 */

import * as React from "react";
import { useNavigate } from "react-router";
import { BookOpen, ExternalLink, FolderOpen, Heart, Lightbulb, RotateCcw, Tv, Wand2 } from "lucide-react";
import type { AppPathKind, AppVersionInfo } from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FieldHint } from "@/components/ui/field";
import { toast } from "@/components/ui/toast";
import { DeckDiagnostics } from "@/components/settings/deck-diagnostics";
import { StorageHealthPanel } from "@/components/settings/storage-health-panel";
import { useI18n } from "@/i18n";
import { appService } from "@/services/app";
import { useUiStore } from "@/stores/useUiStore";
import { UpdateCard } from "./update-card";
import { UPDATES_PUBLISHED } from "@/services/updates";

/**
 * Ideen-Link: Solange kein eigenes Ideas-Repository existiert, gilt die
 * autorisierte Primärreferenz aus dem Briefing (§24). Vor einer Veröffentlichung
 * durch die echte Projekt-URL ersetzen — keine erfundene Adresse.
 */
const IDEAS_REPO_URL = "https://github.com/Avacon00/CactusStreamBot-V3/issues/new";

/** Echter Kanal der Streamerin (§26 Referenzkanal, Login aus support.twitchLink) — keine erfundene URL. */
const TWITCH_CHANNEL_URL = "https://twitch.tv/SirNugg3tron";

const PATH_KINDS: Array<{ kind: AppPathKind; labelKey: string }> = [
  { kind: "config", labelKey: "settings.supportPage.pathConfig" },
  { kind: "media", labelKey: "settings.supportPage.pathMedia" },
  { kind: "backup", labelKey: "settings.supportPage.pathBackup" },
  { kind: "log", labelKey: "settings.supportPage.pathLog" },
  { kind: "streamdeck", labelKey: "settings.supportPage.pathStreamdeck" },
];

export function SupportSection(): React.JSX.Element {
  const { t } = useI18n();
  const navigate = useNavigate();
  const streamerMode = useUiStore((s) => s.streamerMode);

  const [version, setVersion] = React.useState<AppVersionInfo | null>(null);
  const [paths, setPaths] = React.useState<Partial<Record<AppPathKind, string>>>({});
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<AppPathKind | null>(null);
  /** Externe Links (ideas/twitch) — Busy-Id je Link gegen Doppelklicks. */
  const [busyLink, setBusyLink] = React.useState<string | null>(null);
  const [confirmReset, setConfirmReset] = React.useState(false);

  const refresh = React.useCallback(async () => {
    try {
      const v = await appService.version();
      setVersion(v);
      const resolved: Partial<Record<AppPathKind, string>> = {};
      for (const { kind } of PATH_KINDS) {
        try {
          resolved[kind] = await appService.path(kind);
        } catch {
          // Einzelner Pfadfehler: Zeile bleibt leer — kein erfundener Pfad (§06).
        }
      }
      setPaths(resolved);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  const openPath = async (kind: AppPathKind): Promise<void> => {
    setBusy(kind);
    try {
      await appService.openPath(kind);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.generic"));
    } finally {
      setBusy(null);
    }
  };

  /**
   * Externe Links im SYSTEMBROWSER öffnen (plugin-opener, §26).
   * `<a target="_blank">` ist im Tauri-WebView unzuverlässig; Fehler werden
   * ehrlich als Toast gezeigt — kein stiller Misserfolg (§06).
   */
  const openLink = async (id: string, url: string): Promise<void> => {
    setBusyLink(id);
    try {
      await appService.openExternalUrl(url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.generic"));
    } finally {
      setBusyLink(null);
    }
  };

  return (
    <div className="space-y-4">
      <h2 className="text-card-title">{t("settings.supportPage.title")}</h2>

      {loadError ? (
        <Alert variant="destructive" onRetry={() => void refresh()} retryLabel={t("common.retry")}>
          {t("errors.loadFailed")}: <span className="break-ids">{loadError}</span>
        </Alert>
      ) : null}

      {/* Re-Entry in den Setup-Wizard: nach Abschluss/Überspringen ist der Wizard
          sonst nie wieder erreichbar (§07 Erststart-Wizard, jederzeit wiederholbar). */}
      <Card>
        <CardHeader>
          <CardTitle>{t("support.wizardRerunTitle")}</CardTitle>
          <CardDescription>{t("support.wizardRerunBody")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => navigate("/wizard")}>
            <Wand2 aria-hidden="true" className="size-4" />
            {t("support.wizardRerunButton")}
          </Button>
          <Button
            variant="outline"
            className="text-destructive-text hover:text-destructive-text"
            onClick={() => setConfirmReset(true)}
          >
            <RotateCcw aria-hidden="true" className="size-4" />
            {t("support.factoryReset.open")}
          </Button>
        </CardContent>
      </Card>
      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title={t("support.factoryReset.title")}
        description={t("support.factoryReset.description")}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("support.factoryReset.confirm")}
        variant="destructive"
        className="max-w-xl"
        onConfirm={appService.factoryReset}
        onError={(error) => {
          console.error("CactusBot factory reset could not be scheduled", error);
          toast.error(t("support.factoryReset.failed"));
        }}
      />

      <DeckDiagnostics />

      {UPDATES_PUBLISHED ? <UpdateCard /> : null}

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.supportPage.versionTitle")}</CardTitle>
        </CardHeader>
        <CardContent>
          {version ? (
            <dl className="grid gap-2 text-caption sm:grid-cols-3">
              <div>
                <dt className="text-meta text-muted-foreground">{t("settings.supportPage.appVersion")}</dt>
                <dd className="text-tech">{version.version}</dd>
              </div>
              <div>
                <dt className="text-meta text-muted-foreground">{t("settings.supportPage.tauriVersion")}</dt>
                <dd className="text-tech">{version.tauri}</dd>
              </div>
              {version.commit ? (
                <div>
                  <dt className="text-meta text-muted-foreground">Commit</dt>
                  <dd className="text-tech break-ids">{streamerMode ? "••••" : version.commit.slice(0, 12)}</dd>
                </div>
              ) : null}
            </dl>
          ) : (
            <p className="text-caption text-muted-foreground">{loadError ? "" : t("common.loading")}</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.supportPage.pathsTitle")}</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="divide-y divide-border rounded-2xl border border-border">
            {PATH_KINDS.map(({ kind, labelKey }) => (
              <li key={kind} className="flex items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <p className="text-label">{t(labelKey)}</p>
                  {paths[kind] ? (
                    <p className="text-meta text-muted-foreground break-ids" title={streamerMode ? undefined : paths[kind]}>
                      {streamerMode ? "••••" : paths[kind]}
                    </p>
                  ) : null}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  busy={busy === kind}
                  disabled={!paths[kind]}
                  onClick={() => void openPath(kind)}
                >
                  <FolderOpen aria-hidden="true" className="size-4" />
                  {t("settings.supportPage.openPath")}
                </Button>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      {/* Verloren gegangene Sekundär-Schreibvorgänge (Befund 11.11.): eigene
          Komponente, weil sie ihr Abo selbst verwaltet und testbar sein soll. */}
      <StorageHealthPanel />

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.supportPage.docsTitle")}</CardTitle>
          <CardDescription>{t("settings.supportPage.docsHint")}</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-start gap-2 text-caption text-muted-foreground">
            <BookOpen aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>docs/ — ARCHITECTURE.md · SECURITY.md · PARITY.md · TTS_OBS_GUIDE_DE.md · CONVENTIONS.md</span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("support.aboutTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="flex items-center gap-2 text-caption">
            <Heart aria-hidden="true" className="size-4 text-chart-3" />
            {t("support.footer")} — {t("support.author")}
            {version ? ` · ${t("support.version", { version: version.version })}` : ""}
          </p>
          <div>
            <div className="flex items-center gap-2">
              <Lightbulb aria-hidden="true" className="size-4 text-chart-4-text" />
              <p className="text-label">{t("support.ideasLabel")}</p>
            </div>
            <FieldHint>{t("support.ideasHint")}</FieldHint>
            <button
              type="button"
              disabled={busyLink !== null}
              onClick={() => void openLink("ideas", IDEAS_REPO_URL)}
              className="mt-1 inline-flex items-center gap-1 text-caption text-primary underline underline-offset-2 hover:text-primary-hover disabled:opacity-50"
            >
              <ExternalLink aria-hidden="true" className="size-3.5" />
              {t("support.ideasLink")}
            </button>
          </div>
          <div>
            <div className="flex items-center gap-2">
              <Tv aria-hidden="true" className="size-4 text-chart-2" />
              <p className="text-label">Twitch</p>
            </div>
            <button
              type="button"
              disabled={busyLink !== null}
              onClick={() => void openLink("twitch", TWITCH_CHANNEL_URL)}
              className="mt-1 inline-flex items-center gap-1 text-caption text-primary underline underline-offset-2 hover:text-primary-hover disabled:opacity-50"
            >
              <ExternalLink aria-hidden="true" className="size-3.5" />
              {t("support.twitchLink")}
            </button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
