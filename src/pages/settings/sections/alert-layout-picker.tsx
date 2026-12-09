/**
 * Auswahl der Alert-Darstellung mit Vorschau: je eine Kachel für Cactus-Karte, Datei + Text und nur
 * Datei. Jede Kachel zeigt die echte OBS-Seite (`/preview/alerts`) mit den gewählten Dateien, dem
 * Text und dem Aussehen der Alerts-Quelle, in der Größe der Quelle in OBS. Die Seite liest dabei
 * keinen Zustand des Gateways; sie zeigt nur, was ihr die App per postMessage schickt, und bleibt stumm.
 */

import * as React from "react";
import { Check } from "lucide-react";
import {
  ALERT_LAYOUTS,
  alertTierLabel,
  type AlertKind,
  type AlertLayout,
  type AlertTier,
  type AlertVariantConfig,
} from "@cactus/contracts";
import { AppLink } from "@/components/ui/app-link";
import { previewAlertEntry } from "@/hooks/use-overlays";
import { runtimeStrings } from "@/hooks/runtime-strings";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { isStalePairing, readOverlayOptions } from "@/services/gateway";
import { readObsSourceSize } from "@/services/obs/overlay-status";
import { OVERLAY_ROUTE_DIMENSIONS } from "@/services/overlays/dimensions";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useOverlayStore } from "@/stores/useOverlayStore";

interface Size {
  width: number;
  height: number;
}

const OBS_SIZE_POLL_MS = 5_000;
const VIEWER = "CactusViewer";

function defaultSize(): Size {
  const match = /^(\d+)\s*×\s*(\d+)/.exec(OVERLAY_ROUTE_DIMENSIONS.alerts);
  return match ? { width: Number(match[1]), height: Number(match[2]) } : { width: 800, height: 250 };
}

/** Titel und Text, wie sie ein echtes Ereignis dieser Art erzeugt. */
function sampleTexts(kind: AlertKind, tier: AlertTier | null): { title: string; message: string } {
  const strings = runtimeStrings();
  const level = alertTierLabel(tier ?? "1000");
  switch (kind) {
    case "follow": return strings.alertFollow(VIEWER);
    case "sub": return strings.alertSub(VIEWER, level, false);
    case "resub": return strings.alertResub(VIEWER, 12);
    case "gift": return strings.alertGift(VIEWER, 5, level);
    case "bits": return strings.alertBits(VIEWER, 100);
    case "raid": return strings.alertRaid(VIEWER, 42);
    case "redemption": return { title: "Hydrate!", message: VIEWER };
    case "hype_train": return strings.alertHypeTrain(2, 1500, 2000);
    case "ad_break": return strings.alertAdBreak(90);
    case "shield_mode": return strings.alertShieldMode(true, VIEWER);
  }
}

/** Größe der Alerts-Quelle in OBS; `null`, solange OBS sie nicht nennt. */
function useObsAlertSize(pairingUrl: string | null): Size | null {
  const connected = useConnectionStore((s) => s.obs.state === "connected");
  const [size, setSize] = React.useState<Size | null>(null);
  React.useEffect(() => {
    if (!connected || pairingUrl === null) {
      setSize(null);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (url: string): Promise<void> => {
      // Nicht lesbar: die Vorschau nennt dann ehrlich die Standardgröße.
      const next = await readObsSourceSize("alerts", url).catch(() => null);
      if (cancelled) return;
      setSize((current) => (current?.width === next?.width && current?.height === next?.height ? current : next));
      timer = setTimeout(() => void read(url), OBS_SIZE_POLL_MS);
    };
    void read(pairingUrl);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [connected, pairingUrl]);
  return size;
}

/** Die Overlay-Seite in Quellengröße, auf die Kachelbreite verkleinert. */
function PreviewFrame({ src, size, title, payload }: { src: string; size: Size; title: string; payload: string }): React.JSX.Element {
  const box = React.useRef<HTMLDivElement>(null);
  const frame = React.useRef<HTMLIFrameElement>(null);
  const [scale, setScale] = React.useState(0.25);

  React.useEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = (): void => {
      if (element.clientWidth > 0) setScale(element.clientWidth / size.width);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [size.width]);

  const send = React.useCallback((): void => {
    frame.current?.contentWindow?.postMessage(
      { type: "cactus-rehearsal", payload: { preview: JSON.parse(payload) as unknown } },
      new URL(src).origin,
    );
  }, [payload, src]);
  React.useEffect(send, [send]);

  return (
    // Dunkler Grund wie ein Spielbild: Die weiße Schrift des eigenen Designs bleibt in beiden App-Themes lesbar.
    <div ref={box} className="relative w-full overflow-hidden rounded-lg border border-border bg-[#262c36]" style={{ aspectRatio: `${size.width} / ${size.height}` }}>
      <iframe
        ref={frame}
        key={src}
        src={src}
        title={title}
        tabIndex={-1}
        onLoad={send}
        className="pointer-events-none absolute left-0 top-0 block border-0"
        style={{ width: size.width, height: size.height, transform: `scale(${scale})`, transformOrigin: "top left", colorScheme: "dark" }}
      />
    </div>
  );
}

export function AlertLayoutPicker({
  kind,
  tier,
  value,
  hasMedia,
  busy,
  onChange,
}: {
  kind: AlertKind;
  tier: AlertTier | null;
  /** Design mit der wirksamen Darstellung und dem aktuellen (auch ungespeicherten) Text. */
  value: AlertVariantConfig;
  hasMedia: boolean;
  busy: boolean;
  onChange: (layout: AlertLayout) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const gateway = useOverlayStore((s) => s.gateway);
  const pairing = useOverlayStore((s) => s.pairings.find((p) => p.route === "alerts"));
  const buttons = React.useRef<Array<HTMLButtonElement | null>>([]);

  React.useEffect(() => {
    if (useOverlayStore.getState().gateway === null) void useOverlayStore.getState().refresh();
  }, []);

  const usable = gateway?.running === true && !!gateway.baseUrl && pairing !== undefined && !isStalePairing(pairing, gateway);
  const obsSize = useObsAlertSize(usable ? pairing.url : null);
  const size = obsSize ?? defaultSize();

  let src: string | null = null;
  if (usable) {
    const url = new URL("/preview/alerts", gateway.baseUrl);
    // Aussehen wie in OBS; die Vorschau hält selbst an und bleibt stumm.
    const { duration: _duration, ...look } = readOverlayOptions(pairing.url);
    for (const [key, option] of Object.entries({ ...look, sound: "off", token: pairing.token })) url.searchParams.set(key, option);
    url.hash = "rehearsal";
    src = url.toString();
  }

  const texts = sampleTexts(kind, tier);
  const enabled = (layout: AlertLayout): boolean => !busy && (layout === "card" || hasMedia);

  const move = (event: React.KeyboardEvent, from: number): void => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const target = (from + step + ALERT_LAYOUTS.length) % ALERT_LAYOUTS.length;
    const layout = ALERT_LAYOUTS[target]!;
    if (!enabled(layout)) return;
    buttons.current[target]?.focus();
    onChange(layout);
  };

  return (
    <div className="space-y-1.5">
      <div role="radiogroup" aria-label={t("settings.alerts.layout")} className="grid max-w-4xl gap-3 sm:grid-cols-3">
        {ALERT_LAYOUTS.map((layout, index) => {
          const active = value.layout === layout;
          const name = t(`settings.alerts.layouts.${layout}`);
          const needsFile = layout !== "card" && !hasMedia;
          return (
            <button
              key={layout}
              ref={(element) => {
                buttons.current[index] = element;
              }}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={name}
              tabIndex={active ? 0 : -1}
              disabled={!enabled(layout)}
              onKeyDown={(event) => move(event, index)}
              onClick={() => onChange(layout)}
              className={cn(
                "flex min-w-0 flex-col gap-2 rounded-xl border-2 bg-card p-2 text-left transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
                active ? "border-primary" : "border-border/60 enabled:hover:border-primary/50",
              )}
            >
              {src === null ? null : needsFile ? (
                <span
                  className="grid w-full place-items-center rounded-lg border border-dashed border-border p-2 text-center text-caption text-muted-foreground"
                  style={{ aspectRatio: `${size.width} / ${size.height}` }}
                >
                  {t("settings.alerts.layoutPreview.needsFile")}
                </span>
              ) : (
                <PreviewFrame
                  src={src}
                  size={size}
                  title={t("settings.alerts.layoutPreview.title", { layout: name })}
                  payload={JSON.stringify(previewAlertEntry(kind, { ...value, layout }, texts.title, texts.message, tier))}
                />
              )}
              <span className="flex items-center justify-between gap-2 text-label font-semibold">
                {name}
                {active ? <Check aria-hidden="true" className="size-4 shrink-0 text-primary" /> : null}
              </span>
            </button>
          );
        })}
      </div>
      {src === null ? (
        <p className="text-caption text-muted-foreground">
          {t("settings.alerts.layoutPreview.unavailable")}{" "}
          <AppLink to="/overlays?route=alerts" className="font-medium text-foreground underline underline-offset-2">
            {t("settings.alerts.layoutPreview.pair")}
          </AppLink>
        </p>
      ) : (
        <p className="text-caption text-muted-foreground">
          {t(`settings.alerts.layoutPreview.${obsSize ? "sizeObs" : "sizeDefault"}`, { width: size.width, height: size.height })}
        </p>
      )}
    </div>
  );
}
