/**
 * Einklappbare Sidebar (§07):
 * - Bereiche: Dashboard, Befehle, Moderation, Community, Soundboard,
 *   Overlays & Browser-Quellen, Einstellungen.
 * - Tooltips bei eingeklappter Navigation, Tastaturbedienung (NavLink-Fokus, aria-current).
 * - Unten: getrennte Verbindungszustände für Twitch / OBS / Deck / YouTube.
 * - Streamer-Modus-Toggle (Details ausblenden).
 */

import { isPlatformLocked } from "@/lib/platform-locks";
import {
  AlertTriangle,
  BarChart3,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  Eye,
  EyeOff,
  LayoutDashboard,
  Loader2,
  Palette,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Users,
  Volume2,
  Workflow,
  X,
  Zap,
} from "lucide-react";
import type { ConnectionState } from "@cactus/contracts";
import * as React from "react";
import { Link, NavLink } from "react-router";
import { appService } from "@/services/app";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import cactusLogo from "@/assets/cactus-logo.png";
import { useUiStore } from "@/stores/useUiStore";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useI18n } from "@/i18n";
import { useDeck } from "@/hooks/use-deck";
import { useRemoteStatus } from "@/hooks/use-remote-status";
import { ConnectionBrandIcon, CONNECTION_TINT, deckConnectionPresentation, remoteConnectionPresentation } from "@/components/dashboard/deck-connection";
import { cn } from "@/lib/utils";
import { statusText } from "@/lib/status-text";

export interface NavItem {
  to: string;
  icon: React.ComponentType<{ className?: string }>;
  labelKey: string;
  tint: "mint" | "rosa" | "blau" | "gelb" | "lila" | "grau";
  end?: boolean;
  groupKey?: string;
}

/** Tint je Eintrag wie im Redesign-Prototyp (Symbolkachel in Pastellfarbe). */
export const NAV_ITEMS: NavItem[] = [
  {
    to: "/",
    icon: LayoutDashboard,
    labelKey: "nav.dashboard",
    tint: "lila",
    end: true,
    groupKey: "nav.groups.overview",
  },
  {
    to: "/commands",
    icon: Zap,
    labelKey: "nav.commandsShort",
    tint: "gelb",
    groupKey: "nav.groups.community",
  },
  {
    to: "/actions",
    icon: Workflow,
    labelKey: "nav.actions",
    tint: "gelb",
  },
  {
    to: "/moderation",
    icon: ShieldAlert,
    labelKey: "nav.moderation",
    tint: "rosa",
  },
  { to: "/community", icon: Users, labelKey: "nav.community", tint: "blau" },
  { to: "/stats", icon: BarChart3, labelKey: "nav.stats", tint: "lila" },
  { to: "/soundboard", icon: Volume2, labelKey: "nav.soundboard", tint: "mint" },
  {
    to: "/overlays",
    icon: Palette,
    labelKey: "nav.overlaysShort",
    tint: "lila",
  },
  {
    to: "/settings",
    icon: SlidersHorizontal,
    labelKey: "nav.settings",
    tint: "grau",
    groupKey: "nav.groups.system",
  },
];

const STATE_BADGE: Record<
  ConnectionState,
  { icon: React.ComponentType<{ className?: string }>; tint: NavItem["tint"] }
> = {
  connected: { icon: Check, tint: "mint" },
  degraded: { icon: AlertTriangle, tint: "gelb" },
  error: { icon: X, tint: "rosa" },
  disconnected: { icon: X, tint: "rosa" },
  checking: { icon: Loader2, tint: "blau" },
  reconnecting: { icon: RefreshCw, tint: "blau" },
  "not-configured": { icon: CircleDashed, tint: "grau" },
};

const COMPACT_VIEWPORT = "(max-width: 78rem), (max-height: 48rem)";

function subscribeToViewport(onChange: () => void): () => void {
  const media = window.matchMedia?.(COMPACT_VIEWPORT);
  media?.addEventListener?.("change", onChange);
  return () => media?.removeEventListener?.("change", onChange);
}

function isCompactViewport(): boolean {
  return window.matchMedia?.(COMPACT_VIEWPORT)?.matches ?? false;
}

export function AppSidebar(): React.JSX.Element {
  const { t } = useI18n();
  const userCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const compactViewport = React.useSyncExternalStore(subscribeToViewport, isCompactViewport);
  const collapsed = userCollapsed || compactViewport;
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const streamerMode = useUiStore((s) => s.streamerMode);
  const toggleStreamerMode = useUiStore((s) => s.toggleStreamerMode);

  const twitch = useConnectionStore((s) => s.twitch);
  const youtube = useConnectionStore((s) => s.youtube);
  const obs = useConnectionStore((s) => s.obs);

  const deck = useDeck();
  const deckPresentation = deckConnectionPresentation(deck);
  const remotePresentation = remoteConnectionPresentation(useRemoteStatus());
  const connections: {
    id: string;
    label: string;
    provider: "twitch" | "obs" | "deck" | "youtube" | "remote";
    /** Zählt in „x von y aktiv“ mit? Das optionale Handy zählt nicht, sonst stünde dort dauernd „von 5“. */
    counted?: boolean;
    /** Gesperrte Plattform: ausgegraut und ohne Ziel. */
    locked?: boolean;
    /** Ziel beim Klick: die Einstellung, in der sich die Verbindung (neu) einrichten lässt. */
    to: string;
    editor?: "twitch" | "youtube";
    state: ConnectionState;
    statusLabel?: string;
    detail?: string;
  }[] = [
    { id: "twitch", label: "Twitch", provider: "twitch", to: "/settings/accounts", editor: "twitch", state: twitch.chat.state, detail: twitch.chat.detail },
    { id: "obs", label: "OBS", provider: "obs", to: "/settings/obs", state: obs.state, detail: obs.detail },
    { id: "deck", label: "Stream Deck", provider: "deck", to: "/settings/localControl", state: deckPresentation.state, statusLabel: t(deckPresentation.detailKey) },
    {
      id: "youtube", label: "YouTube", provider: "youtube", to: "/settings/accounts", editor: "youtube", state: youtube.chat.state, detail: youtube.chat.detail,
      ...(isPlatformLocked("youtube")
        ? { locked: true, counted: false, state: "not-configured" as const, statusLabel: t("common.comingLater"), detail: undefined }
        : {}),
    },
    {
      id: "remote",
      label: t("nav.remote.label"),
      provider: "remote",
      counted: false,
      to: "/settings/localControl",
      state: remotePresentation.state,
      statusLabel: t(remotePresentation.detailKey, { count: String(remotePresentation.count) }),
    },
  ];
  const [version, setVersion] = React.useState<string | null>(null);
  React.useEffect(() => {
    appService.version().then(
      (v) => setVersion(v.version),
      () => undefined,
    );
  }, []);
  const counted = connections.filter((c) => c.counted !== false);
  const active = counted.filter((c) => c.state === "connected").length;

  return (
    <aside
      data-glass-surface="sidebar"
      className={cn(
        "flex h-full shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-150",
        compactViewport
          ? "w-[3.25rem] items-center gap-1 px-1 py-2"
          : collapsed
          ? "w-[3.75rem] items-center gap-2.5 px-1.5 py-3"
          : "w-[14.5rem] gap-3.5 px-2.5 py-3.5",
      )}
      aria-label={t("nav.sidebarAria")}
    >
      {/* Kopf: Logo + Name + Collapse */}
      {collapsed ? (
        <>
          <img src={cactusLogo} alt="" className="h-8 w-8 object-contain" />
          {!compactViewport && <button
            type="button"
            className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={toggleSidebar}
            aria-label={t("nav.expand")}
          >
            <ChevronRight aria-hidden="true" className="size-4" />
          </button>}
        </>
      ) : (
        <div className="flex min-h-9 items-center gap-2 px-1">
          <img
            src={cactusLogo}
            alt=""
            className="h-8 w-8 shrink-0 object-contain"
          />
          <div className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className="font-display text-[length:15.5px] font-semibold tracking-tight text-foreground">CactusBot</span>
            <span className="whitespace-nowrap text-[length:11px] leading-tight text-muted-foreground">
              {t("nav.tagline")}
            </span>
          </div>
          <button
            type="button"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={toggleSidebar}
            aria-label={t("nav.collapse")}
          >
            <ChevronLeft aria-hidden="true" className="size-4" />
          </button>
        </div>
      )}

      {/* Navigation */}
      <nav
        className="min-h-0 flex-1 overflow-y-auto"
        aria-label={t("nav.mainAria")}
      >
        <ul
          className={cn("flex flex-col gap-0.5", collapsed && "items-center")}
        >
          {NAV_ITEMS.map(
            ({ to, icon: Icon, labelKey, tint, end, groupKey }, index) => {
              const label = t(labelKey);
              const link = (
                <NavLink
                  to={to}
                  end={end}
                  aria-label={collapsed ? label : undefined}
                  className={cn(
                    `tint-${tint} group flex items-center gap-2.5 rounded-lg text-[length:13.5px] text-muted-foreground transition-colors`,
                    "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                    "aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-semibold aria-[current=page]:text-sidebar-accent-foreground",
                    compactViewport
                      ? "mx-auto size-8 justify-center p-0"
                      : collapsed
                        ? "mx-auto size-9 justify-center p-0"
                      : "min-h-9 px-2.5 py-1.5 font-medium",
                  )}
                >
                  <Icon aria-hidden="true" className="size-[18px] shrink-0 text-[var(--tint-i)]" />
                  {!collapsed ? (
                    <span className="truncate">{label}</span>
                  ) : null}
                </NavLink>
              );
              return (
                <li key={to} className={cn(collapsed && "w-full")}>
                  {groupKey ? (
                    collapsed ? (
                      index > 0 && !compactViewport ? (
                        <span
                          aria-hidden="true"
                          className="mx-auto my-1 block h-px w-6 bg-sidebar-border"
                        />
                      ) : null
                    ) : (
                      <div
                        role="presentation"
                        className={cn(
                          "px-2.5 pb-1 text-[length:11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground",
                          index > 0 && "pt-2.5",
                        )}
                      >
                        {t(groupKey)}
                      </div>
                    )
                  ) : null}
                  {collapsed ? (
                    // Tooltips bei eingeklappter Navigation (§07)
                    <Tooltip>
                      <TooltipTrigger asChild>{link}</TooltipTrigger>
                      <TooltipContent side="right">{label}</TooltipContent>
                    </Tooltip>
                  ) : (
                    link
                  )}
                </li>
              );
            },
          )}
        </ul>
      </nav>

      <div className={cn("flex flex-col", compactViewport ? "gap-1" : "gap-2", collapsed && "items-center")}>
        {/* Verbindungszustände (§07): Icon + Plakette, nie nur Farbe. */}
        <section
          className={cn(
            "flex flex-col gap-2 bg-card shadow-[0_0_0_1px_var(--border)]",
            collapsed ? "rounded-xl p-1" : "rounded-xl p-2.5",
          )}
          aria-label={t("nav.connectionsAria")}
        >
          {!collapsed ? (
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="font-display text-[length:13px] font-semibold">
                {t("nav.connections")}
              </h2>
              <span className="text-[length:11px] text-muted-foreground">
                {t("nav.connectionsActive", {
                  active,
                  total: counted.length,
                })}
              </span>
            </div>
          ) : null}
          <div className={cn("flex", collapsed ? "flex-col gap-1.5" : compactViewport ? "gap-1" : " items-center justify-between pb-0.5 pr-0.5")}>
            {connections.map(({ id, label, provider, to, editor, state, statusLabel, detail, locked }) => {
              const badge = STATE_BADGE[state];
              const BadgeIcon = badge.icon;
              return (
                <Tooltip key={id}>
                  <TooltipTrigger asChild>
                    <Link
                      to={to}
                      aria-disabled={locked || undefined}
                      data-locked={locked || undefined}
                      onClick={(event) => {
                        if (locked) event.preventDefault();
                        else useUiStore.getState().requestAccountEditor(editor ?? null);
                      }}
                      className={cn(CONNECTION_TINT[provider], compactViewport ? "size-7" : "size-8", "relative inline-flex items-center justify-center rounded-lg bg-[var(--tint-f)] text-[var(--tint-i)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", locked && "cursor-not-allowed opacity-50 grayscale")}
                    >
                      <ConnectionBrandIcon provider={provider} className="size-4" />
                      <span
                        aria-hidden="true"
                        className={cn(
                          `tint-${badge.tint} absolute -bottom-0.5 -right-0.5 inline-flex size-3.5 items-center justify-center rounded-full border border-card bg-[var(--tint-s)] text-[var(--tint-i)]`,
                        )}
                      >
                        <BadgeIcon
                          className={cn(
                            "size-2.5",
                            state === "connected" || state === "error" || state === "disconnected"
                              ? "[&_*]:stroke-[2.75]"
                              : "[&_*]:stroke-[2.25]",
                            (state === "checking" ||
                              state === "reconnecting") &&
                              "animate-spin",
                          )}
                        />
                      </span>
                      <span className="sr-only">
                        {label}: {statusLabel ?? t(`states.${state}`)}
                      </span>
                    </Link>
                  </TooltipTrigger>
                  <TooltipContent side="right">
                    <p>
                      {label}: {statusLabel ?? t(`states.${state}`)}
                    </p>
                    {detail && !streamerMode ? (
                      <p className="break-ids text-muted-foreground">
                        {statusText(t, detail)}
                      </p>
                    ) : null}
                    {streamerMode ? (
                      <p className="text-muted-foreground">
                        {t("streamerMode.detailsHidden")}
                      </p>
                    ) : null}
                    <p className="text-muted-foreground">{t("nav.connectionOpen")}</p>
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        </section>

        {/* Streamer-Modus */}
        {collapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className={cn("tint-grau inline-flex items-center justify-center rounded-lg border border-dashed border-[var(--tint-b)] text-[var(--tint-i)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", compactViewport ? "size-7" : "size-8")}
                onClick={toggleStreamerMode}
                aria-pressed={streamerMode}
                aria-label={t("streamerMode.toggle")}
              >
                {streamerMode ? (
                  <EyeOff aria-hidden="true" className="size-4" />
                ) : (
                  <Eye aria-hidden="true" className="size-4" />
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">
              {t("streamerMode.toggle")}
            </TooltipContent>
          </Tooltip>
        ) : (
          <button
            type="button"
            className={cn(
              streamerMode ? "tint-lila" : "tint-grau",
              "flex min-h-10 items-center gap-2 rounded-xl border border-dashed border-[var(--tint-b)] px-2.5 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            )}
            onClick={toggleStreamerMode}
            aria-pressed={streamerMode}
          >
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-[var(--tint-f)] text-[var(--tint-i)]">
              {streamerMode ? (
                <EyeOff aria-hidden="true" className="size-3.5" />
              ) : (
                <Eye aria-hidden="true" className="size-3.5" />
              )}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
              <span className="flex items-center justify-between gap-1.5">
                <span className="truncate text-xs font-semibold text-foreground">
                  {t("streamerMode.toggle")}
                </span>
                <span className="shrink-0 rounded-md bg-[var(--tint-f)] px-1.5 py-0.5 text-[length:10.5px] font-semibold leading-none text-[var(--tint-i)]">
                  {streamerMode ? t("streamerMode.on") : t("streamerMode.off")}
                </span>
              </span>
              <span className="truncate text-[length:10.5px] leading-tight text-muted-foreground">
                {t("streamerMode.hint")}
              </span>
            </span>
          </button>
        )}
        {!collapsed && version ? (
          <p className="ml-1 font-mono text-[length:11px] text-muted-foreground">
            {t("nav.version", { version })}
          </p>
        ) : null}
      </div>
    </aside>
  );
}
