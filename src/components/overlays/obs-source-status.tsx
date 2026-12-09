import * as React from "react";
import type { OverlayRoute } from "@cactus/contracts";
import { Button } from "@/components/ui/button";
import { AppLink } from "@/components/ui/app-link";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { useI18n } from "@/i18n";
import { readObsOverlayStatus, type ObsOverlayStatus } from "@/services/obs/overlay-status";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useOverlayStore } from "@/stores/useOverlayStore";
import { useUiStore } from "@/stores/useUiStore";

interface Inventory {
  status: "disconnected" | "loading" | "ready" | "error";
  sources: ObsOverlayStatus;
  refresh(): void;
}

export function useObsOverlayInventory(): Inventory {
  const connected = useConnectionStore(state => state.obs.state === "connected");
  const pairings = useOverlayStore(state => state.pairings);
  const [revision, setRevision] = React.useState(0);
  const [result, setResult] = React.useState<Omit<Inventory, "refresh">>({ status: "loading", sources: {} });
  const refresh = React.useCallback(() => setRevision(value => value + 1), []);

  React.useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const urls: Partial<Record<OverlayRoute, string>> = {};
    for (const pairing of pairings) if (pairing.route !== "remote") urls[pairing.route] = pairing.url;

    async function read(): Promise<void> {
      try {
        const sources = await readObsOverlayStatus(urls);
        if (!cancelled) setResult({ status: "ready", sources });
      } catch {
        if (!cancelled) setResult({ status: "error", sources: {} });
      }
      if (!cancelled) timer = setTimeout(() => void read(), 8000);
    }

    setResult({ status: "loading", sources: {} });
    void read();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [connected, pairings, revision]);

  return connected ? { ...result, refresh } : { status: "disconnected", sources: {}, refresh };
}

export function ObsSourceStatus({ route, inventory }: { route: OverlayRoute; inventory: Inventory }): React.JSX.Element {
  const { t } = useI18n();
  const sources = inventory.sources[route] ?? [];
  const open = useUiStore(state => state.obsStatusOpen);
  const setOpen = useUiStore(state => state.setObsStatusOpen);
  return (
    <CollapsibleSection id="obs-source-status" tint="grau" title={t("overlays.obsStatus.title")}
      open={open} onOpenChange={setOpen}
      headerAction={inventory.status === "disconnected" ? (
        <AppLink to="/settings/obs" className="text-caption text-primary underline underline-offset-2">{t("overlays.obsStatus.connect")}</AppLink>
      ) : (
        <Button type="button" variant="ghost" size="sm" busy={inventory.status === "loading"} onClick={inventory.refresh}>
          {t("overlays.obsStatus.refresh")}
        </Button>
      )}>
      {inventory.status !== "ready" ? (
        <p className="text-caption text-muted-foreground" role="status">{t(`overlays.obsStatus.${inventory.status}`)}</p>
      ) : sources.length === 0 ? (
        <p className="text-caption text-muted-foreground">{t("overlays.obsStatus.missing")}</p>
      ) : (
        <ul className="grid gap-2">
          {sources.map(source => (
            <li key={source.name} className="grid gap-1 rounded-lg bg-card px-3 py-2">
              <div className="flex flex-wrap justify-between gap-2">
                <span className="min-w-0 break-ids text-sm font-medium">{source.name}</span>
                <span className="text-caption text-muted-foreground">{t(source.muted === null ? "overlays.obsStatus.muteUnknown"
                  : source.muted ? "overlays.obsStatus.muted" : "overlays.obsStatus.unmuted")}</span>
              </div>
              {source.urlMatchesPairing === false ? <p className="text-caption text-warning-text">{t("overlays.obsStatus.urlMismatch")}</p> : null}
              {source.scenes.length ? (
                <ul className="flex flex-wrap gap-1.5">
                  {source.scenes.map(scene => (
                    <li key={scene.name} className="rounded-md border border-border px-2 py-1 text-caption">
                      <span className="font-medium">{scene.name}</span>
                      {" · "}{t(scene.visible ? "overlays.obsStatus.visible" : "overlays.obsStatus.hidden")}
                      {scene.program ? ` · ${t("overlays.obsStatus.program")}` : ""}
                    </li>
                  ))}
                </ul>
              ) : <p className="text-caption text-muted-foreground">{t("overlays.obsStatus.noScene")}</p>}
            </li>
          ))}
        </ul>
      )}
    </CollapsibleSection>
  );
}
