/**
 * „Widgets verwalten“ (Prototyp, Dashboard): ein Fenster von rechts mit einer Zeile je Widget — Name,
 * Stufe (Kern / Optional / Setup), Beschreibung, Widget-ID und Schalter. Die Schalter wirken sofort
 * auf dem Dashboard („in Echtzeit“).
 *
 * Die Komponente kennt nur die Anzeige. Was ein Schalter bewirkt (Layout speichern oder nur in der
 * aktuellen Ansicht ausblenden), entscheidet die Dashboard-Seite.
 */

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { DashboardWidgetKind } from "@cactus/contracts";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

export type WidgetTier = "core" | "optional" | "setup";

/** Reihenfolge und Stufe wie im Prototyp (13 Widgets), danach die Widgets, die nur die App kennt. */
export const WIDGET_MANAGER_ORDER: ReadonlyArray<{ kind: DashboardWidgetKind; tier: WidgetTier }> = [
  { kind: "chat", tier: "core" },
  { kind: "activity-feed", tier: "core" },
  { kind: "hype-train", tier: "optional" },
  { kind: "song-queue", tier: "core" },
  { kind: "connection-status", tier: "core" },
  { kind: "soundboard-quick", tier: "core" },
  { kind: "stream-info", tier: "core" },
  { kind: "obs-stats", tier: "setup" },
  { kind: "system-load", tier: "setup" },
  { kind: "session-kpi", tier: "optional" },
  { kind: "chat-moderation", tier: "optional" },
  { kind: "automod-queue", tier: "optional" },
  { kind: "shoutout-raid", tier: "core" },
  { kind: "keylight", tier: "optional" },
  { kind: "creator-shortcuts", tier: "optional" },
  { kind: "quick-actions", tier: "optional" },
  { kind: "live-queues", tier: "optional" },
  { kind: "goals", tier: "optional" },
  { kind: "session-info", tier: "optional" },
  { kind: "alerts-preview", tier: "optional" },
];

const TIER_TINT: Record<WidgetTier, string> = { core: "tint-mint", optional: "tint-blau", setup: "tint-gelb" };

export interface WidgetManagerItem {
  kind: DashboardWidgetKind;
  tier: WidgetTier;
  on: boolean;
  /** Schalter gesperrt, mit Begründung (z. B. „letztes Widget“ oder „in dieser Ansicht nicht vorgesehen“). */
  disabledReason?: string;
}

export function WidgetManagerPanel({ open, onOpenChange, items, onToggle, footnote }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly WidgetManagerItem[];
  onToggle: (kind: DashboardWidgetKind, next: boolean) => void;
  footnote?: string;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/45" />
        <DialogPrimitive.Content
          data-testid="widget-manager"
          className={cn(
            "fixed inset-y-0 right-0 z-50 flex w-[min(440px,100%)] flex-col border-l border-border bg-card text-card-foreground",
            "shadow-[-12px_0_32px_rgba(0,0,0,0.25)] focus:outline-none",
          )}
        >
          <div className="flex items-start gap-3 border-b border-border/60 py-3.5 pl-4 pr-3.5">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <DialogPrimitive.Title className="font-display text-base font-semibold leading-tight">
                {t("dashboard.manager.title")}
              </DialogPrimitive.Title>
              <DialogPrimitive.Description className="text-xs text-muted-foreground">
                {t("dashboard.manager.description")}
              </DialogPrimitive.Description>
            </div>
            <DialogPrimitive.Close
              aria-label={t("common.close")}
              title={t("common.close")}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
            >
              <X aria-hidden="true" className="size-4" />
            </DialogPrimitive.Close>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 pb-4 pt-3.5">
            {items.map((item) => {
              const name = t(`dashboard.manager.names.${item.kind}`);
              const stateLabel = t(item.on ? "dashboard.manager.on" : "dashboard.manager.off");
              return (
                <div
                  key={item.kind}
                  data-testid={`widget-manager-${item.kind}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-field p-3"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[length:14px] font-semibold">{name}</h3>
                      <span
                        className={cn(
                          TIER_TINT[item.tier],
                          "rounded-full border border-[var(--tint-b)] bg-[var(--tint-f)] px-2.5 py-px text-[length:11px] font-bold uppercase tracking-[0.06em] text-[var(--tint-i)]",
                        )}
                      >
                        {t(`dashboard.manager.tiers.${item.tier}`)}
                      </span>
                    </div>
                    <p className="text-[length:13px] text-muted-foreground">{t(`dashboard.manager.tierHints.${item.tier}`)}</p>
                    <p className="font-mono text-[length:12px] text-muted-foreground/80">
                      {t("dashboard.manager.widgetId", { id: item.kind })}
                    </p>
                    {item.disabledReason ? (
                      <p className="text-[length:12px] text-muted-foreground">{item.disabledReason}</p>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={item.on}
                    aria-label={`${name}: ${stateLabel}`}
                    disabled={item.disabledReason !== undefined}
                    onClick={() => onToggle(item.kind, !item.on)}
                    data-state={item.on ? "checked" : "unchecked"}
                    className={cn(
                      "inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors",
                      "shadow-[inset_0_-2px_0_rgba(0,0,0,0.12)] disabled:cursor-not-allowed disabled:opacity-50",
                      "data-[state=checked]:bg-primary data-[state=unchecked]:bg-input",
                      "focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "pointer-events-none block size-5 rounded-full bg-popover shadow-card transition-transform",
                        item.on ? "translate-x-5" : "translate-x-0",
                      )}
                    />
                  </button>
                </div>
              );
            })}
            {footnote ? <p className="text-caption text-muted-foreground">{footnote}</p> : null}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
