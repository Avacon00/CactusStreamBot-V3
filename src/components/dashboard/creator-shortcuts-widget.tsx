import * as React from "react";
import { AppWindow, Camera, ExternalLink, Link2, MessageCircle, Twitch, X, Youtube } from "lucide-react";
import { Link } from "react-router";

import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { CREATOR_SETTINGS_LINK, creatorLauncher, launcherErrorKey, type LauncherEntry, type LauncherIcon } from "@/services/creator-launcher";
import { useConnectionStore } from "@/stores/useConnectionStore";

const ICONS: Record<LauncherIcon, typeof Link2> = {
  discord: MessageCircle, instagram: Camera, x: X, twitch: Twitch, youtube: Youtube, link: ExternalLink, app: AppWindow,
};

export function CreatorShortcutsWidget(): React.JSX.Element {
  const { t } = useI18n();
  const [entries, setEntries] = React.useState<LauncherEntry[] | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<{ key: string; browserId?: string } | null>(null);

  React.useEffect(() => {
    let current = true;
    void creatorLauncher.config().then(
      (config) => { if (current) setEntries(Array.isArray(config?.entries) ? config.entries : []); },
      (err: unknown) => { if (current) setError({ key: launcherErrorKey(err) }); },
    );
    return () => { current = false; };
  }, []);

  async function open(entry: LauncherEntry): Promise<void> {
    setError(null);
    setBusyId(entry.id);
    try {
      const channel = useConnectionStore.getState().twitch.activeChannel;
      await creatorLauncher.open(entry.id, entry.target.kind === "twitch" ? channel : undefined);
      toast.success(t("creator.widget.started"));
    } catch (err) {
      const key = launcherErrorKey(err);
      const customBrowser = entry.target.kind !== "app" && entry.target.browser?.kind === "selected";
      setError({ key, browserId: key === "creator.errors.browserMissing"
        ? customBrowser ? "creator-browser-" + entry.id : "creator-default-browser"
        : undefined,
      });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card className="dashboard-widget-card h-full">
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>{t("dashboard.widgets.creator-shortcuts")}</CardTitle>
        <Link to={CREATOR_SETTINGS_LINK} className={buttonVariants("outline", "sm")} aria-label={t("creator.widget.editLabel")}>
          {t("creator.widget.edit")}
        </Link>
      </CardHeader>
      <CardContent className="space-y-3">
        {error && (
          <div role="alert" className="space-y-1 text-label text-destructive-text">
            <p>{t(error.key)}</p>
            {error.browserId && (
              <Link className="underline" to={`/settings/localControl?focus=${encodeURIComponent(error.browserId)}`}>
                {t("creator.widget.chooseBrowser")}
              </Link>
            )}
          </div>
        )}
        {entries === null && !error && <p role="status" className="text-label">{t("common.loading")}</p>}
        {entries?.length === 0 && <p className="text-label text-muted-foreground">{t("creator.widget.empty")}</p>}
        {entries && entries.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {entries.map((entry) => {
              const Icon = ICONS[entry.icon] ?? Link2;
              return (
                <Button key={entry.id} type="button" variant="secondary" size="sm" className="h-auto max-w-full py-1.5"
                  disabled={busyId !== null} busy={busyId === entry.id} onClick={() => void open(entry)}>
                  <Icon aria-hidden="true" className="size-4 shrink-0" />
                  <span className="min-w-0 whitespace-normal break-words text-left">{entry.name}</span>
                </Button>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
