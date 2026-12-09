/**
 * Theme-Galerie der Overlays-Seite: ein Knopf in der Karte „Aussehen“ öffnet einen Dialog mit einer Kachel je
 * Theme. Jede Kachel zeigt das Overlay mit seinen Beispieldaten im jeweiligen Theme (verkleinerte
 * Design-Vorschau) — die Vorschauen laden erst, wenn der Dialog offen ist.
 *
 * - „Für alle Overlays“: die Cactus-Themes, die auf jedem Overlay einen eigenen Look haben.
 * - „Nur für dieses Overlay“: ältere Themes, die es nur für einzelne Overlays gibt.
 * Ohne Vorschau (Streamer-Modus, Overlay ohne Beispieldaten, gesperrte Kopplung) zeigen die Kacheln nur Namen.
 */

import * as React from "react";
import { Check, Palette } from "lucide-react";
import type { OverlayRoute } from "@cactus/contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { OVERLAY_ROUTE_DIMENSIONS } from "@/services/overlays/dimensions";

/** Breite und Höhe der Browserquelle in Pixeln („800 × 250 px“); unlesbar ⇒ 800 × 450. */
function sourceSize(route: OverlayRoute): { width: number; height: number } {
  const match = /^(\d+)\s*×\s*(\d+)/.exec(OVERLAY_ROUTE_DIMENSIONS[route]);
  return match ? { width: Number(match[1]), height: Number(match[2]) } : { width: 800, height: 450 };
}

/** Das Overlay in Originalgröße, auf die Kachelbreite herunterskaliert. */
function TilePreview({ route, url, title }: { route: OverlayRoute; url: string; title: string }): React.JSX.Element {
  const { width, height } = sourceSize(route);
  const box = React.useRef<HTMLDivElement>(null);
  const [scale, setScale] = React.useState(0.3);

  React.useEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = (): void => {
      if (element.clientWidth > 0) setScale(element.clientWidth / width);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [width]);

  return (
    <div
      ref={box}
      className="overlay-preview-frame relative w-full overflow-hidden rounded-xl border border-border"
      style={{ aspectRatio: `${width} / ${height}` }}
    >
      <iframe
        title={title}
        src={url}
        tabIndex={-1}
        loading="lazy"
        className="pointer-events-none absolute left-0 top-0 block border-0"
        style={{
          width,
          height,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
          colorScheme: "dark",
          backgroundColor: "transparent",
        }}
      />
    </div>
  );
}

export function ThemeGallery({
  route,
  value,
  themes,
  previewUrl,
  hiddenByStreamerMode,
  disabled,
  onSelect,
}: {
  route: OverlayRoute;
  /** Aktuell gewähltes Theme (die Vorgabe der Route, wenn keins gewählt ist). */
  value: string;
  themes: readonly string[];
  /** URL der Design-Vorschau für ein Theme; `null` ⇒ keine Vorschau (nur Namen). */
  previewUrl: ((theme: string) => string | null) | null;
  /** Der Streamer-Modus ist der Grund für die fehlende Vorschau. */
  hiddenByStreamerMode: boolean;
  disabled: boolean;
  onSelect: (theme: string) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [open, setOpen] = React.useState(false);
  const tiles = React.useRef<Array<HTMLButtonElement | null>>([]);

  const universal = themes.filter((theme) => theme.startsWith("cactus-"));
  const own = themes.filter((theme) => !theme.startsWith("cactus-"));
  const ordered = [...universal, ...own];
  const selected = Math.max(0, ordered.indexOf(value));

  const choose = (theme: string): void => {
    onSelect(theme);
    setOpen(false);
  };

  const move = (event: React.KeyboardEvent<HTMLButtonElement>, from: number): void => {
    const last = ordered.length - 1;
    const target =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? (from === last ? 0 : from + 1)
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? (from === 0 ? last : from - 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (target === null) return;
    event.preventDefault();
    tiles.current[target]?.focus();
  };

  const tile = (theme: string, index: number): React.JSX.Element => {
    const active = theme === value;
    const url = previewUrl?.(theme) ?? null;
    const name = t(`overlays.params.themes.${theme}`);
    const hint = theme.startsWith("cactus-") ? t(`overlays.params.themeHints.${theme}`) : "";
    return (
      <button
        key={theme}
        ref={(element) => {
          tiles.current[index] = element;
        }}
        type="button"
        role="radio"
        aria-checked={active}
        tabIndex={index === selected ? 0 : -1}
        data-testid={`theme-tile-${theme}`}
        onKeyDown={(event) => move(event, index)}
        onClick={() => choose(theme)}
        className={cn(
          "flex min-w-0 flex-col gap-2 rounded-xl border-2 bg-field p-2.5 text-left transition-colors",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          active ? "border-primary" : "border-border/60 hover:border-primary/50",
        )}
      >
        {url ? (
          <TilePreview
            route={route}
            url={url}
            title={t("overlays.params.previewTitle", { route: name })}
          />
        ) : null}
        <span className="flex items-center justify-between gap-2">
          <span className="min-w-0">
            <span className="block text-label font-semibold">{name}</span>
            {hint ? <span className="block text-caption text-muted-foreground">{hint}</span> : null}
          </span>
          {active ? <Check aria-hidden="true" className="size-4 shrink-0 text-primary" /> : null}
        </span>
      </button>
    );
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="w-full justify-between px-3"
        disabled={disabled}
        aria-label={t("overlays.params.theme")}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Palette aria-hidden="true" className="size-4 shrink-0" />
          <span className="truncate">{t(`overlays.params.themes.${value}`)}</span>
        </span>
        <span className="text-caption text-muted-foreground">{t("overlays.params.themeChange")}</span>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-4xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {t("overlays.params.themeGallery.title", { route: t(`overlays.routes.names.${route}`) })}
            </DialogTitle>
            <DialogDescription>
              {previewUrl
                ? t("overlays.params.themeGallery.description")
                : t(`overlays.params.themeGallery.${hiddenByStreamerMode ? "streamerHidden" : "noPreview"}`)}
            </DialogDescription>
          </DialogHeader>
          <div role="radiogroup" aria-label={t("overlays.params.theme")} className="space-y-4">
            <section aria-label={t("overlays.params.themeGallery.universal")} className="space-y-2">
              <h3 className="text-label font-semibold">{t("overlays.params.themeGallery.universal")}</h3>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {universal.map((theme, index) => tile(theme, index))}
              </div>
            </section>
            {own.length > 0 ? (
              <section aria-label={t("overlays.params.themeGallery.only")} className="space-y-2">
                <h3 className="text-label font-semibold">{t("overlays.params.themeGallery.only")}</h3>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {own.map((theme, index) => tile(theme, universal.length + index))}
                </div>
              </section>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
