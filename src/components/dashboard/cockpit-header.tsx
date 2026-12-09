import { DeckHeroHint } from "./deck-connection";
import { DashboardSetupProgress } from "./dashboard-setup-progress";
/**
 * CockpitHeader (§07/§08): Kompakter, einheitlicher Dashboard-Kopf.
 *
 * Bündelt Stream-Status (Live/Offline, echte Zuschauerzahl & Uptime aus
 * useLiveStreamStore), aktuellen Titel + Kategorie mit 1-Klick-Editor,
 * aktive Shield-Mode-Warnung, Go-Live-Verbindungs-Pills, Modus-Auswahl
 * und Layout-Bearbeitung — ohne einen separaten Go-Live-Kasten darüber.
 */

import * as React from "react";
import {
  LayoutGrid,
  ChevronUp,
  Circle,
  Heart,
  MessageCircle,
  Pencil,
  Plus,
  RotateCcw,
  ShieldAlert,
  Star,
} from "lucide-react";
import {
  DASHBOARD_MODES,
  type DashboardMode,
  type DashboardWidgetKind,
} from "@cactus/contracts";
import { formatNumber } from "@cactus/core";
import { AppLink } from "@/components/ui/app-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useUiStore } from "@/stores/useUiStore";
import { useLiveStreamStore } from "@/stores/useLiveStreamStore";
import { useChatStore } from "@/stores/useChatStore";
import { useSessionTotals } from "@/hooks/use-session-totals";
import { useTwitchModerationStore } from "@/stores/useTwitchModerationStore";
import { CactusIllustration } from "./cactus-illustration";
import { HeroCollapsedBar } from "./hero-collapsed-bar";
import { TwitchTokenPill } from "./twitch-token-pill";
import { ViewerStatTile } from "./viewer-stat-tile";

function formatLiveUptime(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export interface CockpitHeaderProps {
  mode: DashboardMode;
  onModeChange: (next: DashboardMode) => void;
  editing: boolean;
  saving: boolean;
  dragging: boolean;
  editDisabled: boolean;
  onStartEdit: () => void;
  /** „Widgets verwalten“ öffnet das Fenster mit den Schaltern; ohne Handler startet es wie bisher den Bearbeiten-Modus. */
  onManageWidgets?: () => void;
  editButtonRef: React.RefObject<HTMLButtonElement | null>;
  availableWidgets: ReadonlyArray<{ kind: DashboardWidgetKind }>;
  onAddWidget: (option: { kind: DashboardWidgetKind }) => void;
  onSaveLayout: () => void;
  saveDisabled?: boolean;
  saveButtonRef?: React.RefObject<HTMLButtonElement | null>;
  onCancelEdit: () => void;
  onResetLayout: () => void;
}

export function CockpitHeader({
  mode,
  onModeChange,
  editing,
  saving,
  dragging,
  editDisabled,
  onStartEdit,
  onManageWidgets,
  editButtonRef,
  availableWidgets,
  onAddWidget,
  onSaveLayout,
  saveDisabled,
  saveButtonRef,
  onCancelEdit,
  onResetLayout,
}: CockpitHeaderProps): React.JSX.Element {
  const { t, lang } = useI18n();
  const formatLang = lang === "en" ? "en" : "de";

  const live = useLiveStreamStore((s) => s.live);
  const startedAtMs = useLiveStreamStore((s) => s.startedAtMs);

  const twitchReady = useConnectionStore(
    (s) => s.twitch.chat.state === "connected" && s.twitch.events.state === "connected" && s.twitch.api.state === "connected",
  );
  const twitchApiConnected = useConnectionStore(
    (s) => s.twitch.api.state === "connected",
  );
  const obsReady = useConnectionStore((s) => s.obs.state === "connected");

  const shieldActive = useTwitchModerationStore((s) => s.shieldActive);
  const toggleShieldMode = useTwitchModerationStore((s) => s.toggleShieldMode);

  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const [shieldBusy, setShieldBusy] = React.useState(false);
  const cockpitRef = React.useRef<HTMLElement>(null);

  React.useEffect(() => {
    if (!live || startedAtMs === null) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [live, startedAtMs]);

  const elapsedMs =
    live && startedAtMs !== null ? Math.max(0, nowMs - startedAtMs) : null;

  async function handleDisableShield(): Promise<void> {
    if (!twitchApiConnected || shieldBusy) return;
    setShieldBusy(true);
    try {
      await toggleShieldMode(false);
      toast.success(t("moderation.live.shieldDisabledToast"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setShieldBusy(false);
    }
  }

  const ready = twitchReady && obsReady;
  const running = live && ready;
  const heroTitle = running
    ? t("dashboard.hero.runningTitle")
    : live
      ? t("dashboard.hero.liveTitle")
      : t(ready ? "dashboard.hero.offlineTitle" : "dashboard.hero.prepareTitle");
  const heroText =
    elapsedMs !== null
      ? t(running ? "dashboard.hero.runningText" : "dashboard.hero.liveText", {
          uptime: formatLiveUptime(elapsedMs),
        })
      : t(ready ? "dashboard.hero.offlineText" : "dashboard.hero.prepareText");

  const nextStep = ready ? null : (
    <AppLink
      to={twitchReady ? "/settings/obs" : "/settings/accounts"}
      onClick={twitchReady ? undefined : () => useUiStore.getState().requestAccountEditor("twitch")}
      className="inline-flex min-h-8 items-center rounded-lg border border-border bg-field px-2.5 text-label font-semibold text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
    >
      {t(twitchReady ? "dashboard.hero.openObs" : "dashboard.hero.openTwitch")}
    </AppLink>
  );

  const liveControls = (
    <>
      {nextStep}
      {shieldActive === true ? (
        <Button
          type="button"
          variant="destructive"
          size="sm"
          className="h-6 gap-1 rounded-lg px-2 text-label"
          busy={shieldBusy}
          disabled={!twitchApiConnected || shieldBusy}
          onClick={() => void handleDisableShield()}
          title={t("moderation.live.shieldDisable")}
        >
          <ShieldAlert aria-hidden="true" className="size-3" />
          {t("dashboard.cockpit.shieldActive")}
        </Button>
      ) : null}
      <TwitchTokenPill />
    </>
  );

  const totals = useSessionTotals();
  const messages = useChatStore((s) => s.messages);
  const [chatPerMinute, setChatPerMinute] = React.useState<number | null>(null);
  React.useEffect(() => {
    const compute = (): void => {
      const since = Date.now() - 5 * 60_000;
      const recent = messages.filter(
        (m) => !m.isSystem && m.timestampMs >= since,
      ).length;
      setChatPerMinute(Math.round(recent / 5));
    };
    compute();
    const id = setInterval(compute, 15_000);
    return () => clearInterval(id);
  }, [messages]);
  const heroOpen = useUiStore((state) => state.dashboardHeroOpen);
  const setHeroOpen = useUiStore((state) => state.setDashboardHeroOpen);
  const dash = "–";

  const actions = editing ? (
    <div className="flex flex-wrap items-center gap-2.5">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            disabled={saving || dragging || !availableWidgets.length}
          >
            <Plus aria-hidden="true" className="size-4" />
            {t("dashboard.addWidget")}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {availableWidgets.map((option) => (
            <DropdownMenuItem
              key={option.kind}
              onSelect={() => onAddWidget(option)}
            >
              {t(`dashboard.widgets.${option.kind}`)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        type="button"
        variant="outline"
        onClick={onResetLayout}
        disabled={saving || dragging}
      >
        <RotateCcw aria-hidden="true" className="size-3.5" />
        {t("dashboard.resetLayout")}
      </Button>
      <Button
        type="button"
        ref={saveButtonRef}
        busy={saving}
        onClick={onSaveLayout}
        disabled={saveDisabled ?? (saving || dragging)}
      >
        {t("common.save")}
      </Button>
      <Button
        type="button"
        variant="ghost"
        onClick={onCancelEdit}
        disabled={saving || dragging}
      >
        {t("common.cancel")}
      </Button>
    </div>
  ) : (
    <div className="flex flex-wrap items-center gap-2.5">
      <Button
        type="button"
        ref={editButtonRef}
        variant="outline"
        size="page"
        onClick={onStartEdit}
        disabled={editDisabled}
      >
        <Pencil aria-hidden="true" className="size-[18px]" />
        {t("dashboard.editLayout")}
      </Button>
      <Button
        type="button"
        size="page"
        onClick={onManageWidgets ?? onStartEdit}
        disabled={editDisabled}
      >
        <LayoutGrid aria-hidden="true" className="size-[18px]" />
        {t("dashboard.manageWidgets")}
      </Button>
    </div>
  );

  const statTile = (
    tint: string,
    Icon: React.ComponentType<{ className?: string }>,
    label: string,
    value: string,
    note?: string,
  ): React.JSX.Element => (
    <div className={cn(tint, "flex flex-col gap-0.5 rounded-xl bg-card p-2.5")}>
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--tint-i)]">
        <span className="inline-flex size-6 items-center justify-center rounded-full bg-[var(--tint-f)]">
          <Icon aria-hidden="true" className="size-3.5" />
        </span>
        {label}
      </span>
      <span className="font-display text-[length:22px] font-semibold leading-none">{value}</span>
      {note ? (
        <span className="text-[length:11px] text-muted-foreground">{note}</span>
      ) : null}
    </div>
  );

  return (
    <>
      <header className="dashboard-page-header mb-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h1 className="text-page-title font-display">
            {t("dashboard.heading")}
          </h1>
          <p className="text-[length:13px] text-muted-foreground">{t("dashboard.subheading")}</p>
        </div>
        {actions}
      </header>

      <section
        ref={cockpitRef}
        data-glass-surface="cockpit"
        aria-label={t("dashboard.cockpit.aria")}
        className={cn(
          "tint-lila mb-3.5 flex flex-wrap items-center gap-x-4 gap-y-3 bg-[var(--tint-f)] shadow-card",
          heroOpen ? "rounded-xl p-3.5" : "rounded-xl px-3.5 py-2",
        )}
        style={{
          backgroundImage:
            "radial-gradient(circle, var(--hero-dot) 1.6px, transparent 1.7px)",
          backgroundSize: "22px 22px",
        }}
      >
        {heroOpen ? (
          <>
            <div className="flex min-w-0 flex-[1.1_1_22rem] items-center gap-3.5">
              <CactusIllustration className="h-[72px] w-[66px] shrink-0" trackingAreaRef={cockpitRef} />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  {live ? (
                    <span className="tint-rosa inline-flex items-center gap-1.5 rounded-full bg-[var(--tint-s)] py-0.5 pl-2 pr-2.5 text-xs font-bold uppercase tracking-[0.06em] text-[var(--tint-i)]">
                      <Circle aria-hidden="true" className="size-2 fill-current" />
                      {t("dashboard.live")}
                    </span>
                  ) : (
                    <Badge variant="outline" className="gap-1.5 font-medium">
                      <Circle
                        aria-hidden="true"
                        className="size-2 text-muted-foreground"
                      />
                      {t("dashboard.offline")}
                    </Badge>
                  )}
                  <button
                    type="button"
                    aria-expanded
                    onClick={() => setHeroOpen(false)}
                    className="inline-flex min-h-7 items-center gap-1 rounded-lg border border-[var(--tint-b)] bg-transparent px-2.5 text-xs font-semibold text-[var(--tint-i)] hover:bg-[var(--tint-s)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {t("dashboard.hero.collapse")}
                    <ChevronUp aria-hidden="true" className="size-3.5" />
                  </button>
                </div>
                <h2 className="font-display text-[length:18px] font-semibold leading-tight">
                  {heroTitle}
                </h2>
                <p className="text-[length:13px] text-muted-foreground">{heroText}</p>
                <div className="flex flex-wrap items-center gap-1.5">{liveControls}</div>
                <DeckHeroHint progress={(deckPaired) => <DashboardSetupProgress deckPaired={deckPaired} />} />
              </div>
            </div>
            <div className="dashboard-hero-stats min-w-0 flex-1 basis-[380px]">
              <div className="dashboard-hero-stats-grid">
              <ViewerStatTile />
              {statTile(
                "tint-lila",
                MessageCircle,
                t("dashboard.kpi.chatPerMinute"),
                chatPerMinute === null
                  ? dash
                  : formatNumber(chatPerMinute, formatLang),
                t("dashboard.kpi.last5Minutes"),
              )}
              {statTile(
                "tint-rosa",
                Heart,
                t("dashboard.kpi.newFollowers"),
                totals ? `+${formatNumber(totals.follows, formatLang)}` : dash,
                t("dashboard.kpi.thisSession"),
              )}
              {statTile(
                "tint-gelb",
                Star,
                t("dashboard.kpi.newSubs"),
                totals ? `+${formatNumber(totals.subs, formatLang)}` : dash,
                t("dashboard.kpi.thisSession"),
              )}
              </div>
            </div>
          </>
        ) : (
          <>
            <HeroCollapsedBar
              title={heroTitle}
              live={live}
              chatPerMinute={chatPerMinute}
              totals={totals}
              onExpand={() => setHeroOpen(true)}
            />
            <div className="flex flex-wrap items-center gap-2 empty:hidden">{liveControls}</div>
          </>
        )}
      </section>

      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <h2 className="font-display text-[length:15px] font-semibold">
            {t("dashboard.modeHeading", { mode: t(`dashboard.mode.${mode}`) })}
          </h2>
          <p className="text-[length:12.5px] text-muted-foreground">
            {t(`dashboard.modeDesc.${mode}`)}
          </p>
        </div>
        <div
          role="group"
          aria-label={t("dashboard.mode.label")}
          className="inline-flex flex-wrap gap-1 rounded-lg border border-border bg-field p-1"
        >
          {DASHBOARD_MODES.map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => onModeChange(m)}
              className={cn(
                "min-h-8 rounded-md px-3 text-[length:13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                mode === m
                  ? "bg-primary font-semibold text-primary-foreground"
                  : "font-medium text-muted-foreground hover:bg-card",
              )}
            >
              {t(`dashboard.mode.${m}`)}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
