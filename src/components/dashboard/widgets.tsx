import { ConnectionRow, DeckConnection } from "./deck-connection";
/**
 * Dashboard-Widgets (§07/§16).
 * Ehrliche Zustände: leer = leer, Fehler = Fehler mit Retry. Keine Test-Fixtures
 * in Produktansichten (§03/§06). Alert-Vorschau ist als TEST-Aktion gekennzeichnet
 * und läuft über den Gateway-Service.
 */

import { isPlatformLocked } from "@/lib/platform-locks";
import * as React from "react";
import { Link, useNavigate } from "react-router";
import {
  AppWindow,
  ExternalLink,
  ArrowDown,
  ArrowUpRight,
  Ban,
  Clock,
  Coins,
  Info,
  Maximize2,
  Megaphone,
  MoreHorizontal,
  Pause,
  Play,
  Radio,
  Star,
  Terminal,
  Trash2,
  Twitch,
  UserPlus,
  Youtube,
} from "lucide-react";
import type {
  DashboardWidget,
  DashboardWidgetKind,
  GoalItem,
  NormalizedChatMessage,
  SubathonState,
} from "@cactus/contracts";
import { REMOTE_ROUTE } from "@cactus/contracts";
import { formatDateTime, formatDuration } from "@cactus/core";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { Progress } from "@/components/ui/progress";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { ChatModeChips } from "./chat-mode-chips";
import { isServerNotice, serverNoticeText } from "./chat-notice";
import { keylightEntriesFromSettings } from "@/services/devices/keylight";
import { twitchErrorText } from "@/services/twitch/error-text";
import { isSyntheticMessageId } from "@/services/twitch/normalize";
import { settingsRepo } from "@/services/database/repositories/settings";
import { AutoModQueueWidget, ChatModerationWidget, ShoutoutRaidWidget } from "./moderation-widgets";
import { useChatStore } from "@/stores/useChatStore";
import { useCommunityStore } from "@/stores/useCommunityStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useUiStore } from "@/stores/useUiStore";
import { useOverlayStore } from "@/stores/useOverlayStore";
import { goalsService } from "@/services/community/goals";
import { gatewayService, isStalePairing } from "@/services/gateway";
import {
  createBuiltinEmoteMap,
  loadThirdPartyEmotes,
  tokenizeChatMessage,
} from "@/services/chat/emotes";
import { triggerShoutoutOverlay } from "@/services/overlays/pub/chat";
import { twitchApi } from "@/services/twitch/api";
import { twitchAuth } from "@/services/twitch/auth";
import { appService } from "@/services/app";
import { creatorLauncher, launcherErrorKey } from "@/services/creator-launcher";
import { cn } from "@/lib/utils";
import { statusText } from "@/lib/status-text";
import { ChatComposer } from "./chat-composer";
import { ChatGif } from "./chat-gif";
import { SongRequestControls } from "./song-request-controls";
import { ObsStatsWidget } from "./obs-stats-widget";
import { ActivityFeedWidget, SoundboardQuickWidget } from "./cockpit-widgets";
import { HypeTrainWidget } from "./hype-train-widget";
import { SessionKpiWidget } from "./session-kpi-widget";
import { StreamInfoWidget } from "./stream-info-widget";
import { SystemLoadWidget } from "./system-load-widget";
import { CreatorShortcutsWidget } from "./creator-shortcuts-widget";
import { KeyLightWidget } from "./keylight-widget";
import { QuickActionsWidget } from "./quick-actions-widget";
import { LiveQueuesWidget } from "./live-queues-widget";
import { SessionInfoEditor } from "./session-info-editor";
import {
  HEIGHT_TIER_TO_H,
  heightTierFromWidgetHeight,
  nextHeightTier,
  scrollListHeightClass,
  type WidgetHeightTier,
} from "./widget-height";

/**
 * Verbindungs-Widget (Prototyp): je Verbindung Symbolkachel, Name, Detail, Statuspille
 * und — wenn nötig — ein Knopf zur Einrichtung. Nur echte Zustände (§11); Stream Deck
 * zeigt den Gateway-Zustand der Plugin-Anbindung.
 */
export function ConnectionStatusWidget(): React.JSX.Element {
  const { t } = useI18n();
  const conn = useConnectionStore();
  const streamerMode = useUiStore((s) => s.streamerMode);
  const [extras, setExtras] = React.useState<Record<"lastfm" | "discord" | "kofi" | "keylight", boolean> | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve(settingsRepo.getAll?.() ?? {})
      .then((all) => {
        if (cancelled || !all || typeof all !== "object") return;
        const map = all as Record<string, unknown>;
        const text = (key: string): boolean => typeof map[key] === "string" && (map[key] as string).trim() !== "";
        setExtras({
          lastfm: map["songrequests.musicMode"] === "lastfm" && text("songrequests.lastfmUser"),
          discord: map["discord.webhookEnabled"] === true,
          kofi: map["kofi.enabled"] === true,
          keylight: keylightEntriesFromSettings(map).length > 0,
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const rows: Array<{ id: "stream-deck" } | {
    id: "twitch-chat" | "twitch-events" | "obs" | "youtube";
    label: string;
    provider: "twitch" | "obs" | "youtube";
    state: import("@cactus/contracts").ConnectionState;
    detail?: string;
    to: string;
    action: string;
    corner?: "chat" | "events";
  }> = [
    {
      id: "twitch-chat",
      label: t("dashboard.connections.twitchChat"),
      provider: "twitch",
      corner: "chat",
      state: conn.twitch.chat.state,
      detail: statusText(t, conn.twitch.chat.detail),
      to: "/settings/accounts",
      action: t("dashboard.connections.connect"),
    },
    {
      id: "twitch-events",
      label: "Twitch EventSub",
      provider: "twitch",
      corner: "events",
      state: conn.twitch.events.state,
      detail: statusText(t, conn.twitch.events.detail),
      to: "/settings/accounts",
      action: t("dashboard.connections.connect"),
    },
    {
      id: "obs",
      label: t("dashboard.connections.obs"),
      provider: "obs",
      state: conn.obs.state,
      detail: statusText(t, conn.obs.detail),
      to: "/settings/obs",
      action: t("dashboard.connections.openObs"),
    },
    // DeckConnection owns its live gateway state.
    { id: "stream-deck" },
    {
      id: "youtube",
      label: "YouTube",
      provider: "youtube",
      state: conn.youtube.chat.state,
      detail: statusText(t, conn.youtube.chat.detail),
      to: "/settings/accounts",
      action: t("dashboard.connections.connect"),
    },
  ];

  return (
    <Card className="dashboard-widget-card">
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle>
          {t("dashboard.connections.title")}
        </CardTitle>
        <Link
          to="/settings/accounts"
          className="text-caption font-semibold text-[var(--tint-i)] underline underline-offset-4"
        >
          {t("dashboard.connections.openSetup")}
        </Link>
      </CardHeader>
      <CardContent className="space-y-2.5">
        <div>
          {rows.map((row) => {
            if (row.id === "stream-deck") return <DeckConnection key={row.id} />;
            const { id, label, provider, state, detail, to, action, corner } = row;
            return (
              <ConnectionRow
                key={id}
                id={id}
                label={label}
                provider={provider}
                state={state}
                corner={corner}
                detail={!streamerMode ? detail : undefined}
                action={provider === "youtube" && isPlatformLocked(provider) ? (
                  <span className="text-xs font-semibold text-muted-foreground">{t("common.comingLater")}</span>
                ) : state !== "connected" && state !== "checking" ? (
                  <Link to={to} className={buttonVariants("outline", "sm")}>
                    {action}
                    {to === "/settings/obs" ? (
                      <ArrowUpRight aria-hidden="true" className="size-3.5" />
                    ) : null}
                  </Link>
                ) : null}
              />
            );
          })}
        </div>
        <details className="border-t border-dashed border-border pt-2">
          <summary className="cursor-pointer text-xs font-semibold text-muted-foreground">
            {t("dashboard.connections.twitchApi")}
          </summary>
          <ConnectionRow
            id="twitch-api"
            label={t("dashboard.connections.twitchApi")}
            provider="twitch"
            state={conn.twitch.api.state}
            detail={!streamerMode ? statusText(t, conn.twitch.api.detail) : undefined}
            action={conn.twitch.api.state !== "connected" && conn.twitch.api.state !== "checking" ? (
              <Link to="/settings/accounts" className={buttonVariants("outline", "sm")}>
                {t("dashboard.connections.connect")}
              </Link>
            ) : null}
          />
        </details>
        {extras ? (
          <div className="space-y-1.5 border-t border-dashed border-border pt-2.5">
            <p className="text-xs font-semibold text-muted-foreground">
              {t("dashboard.connections.more")}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ["lastfm", "Last.fm", "/settings/songRequests"],
                  ["discord", "Discord", "/settings/localControl"],
                  ["kofi", "Ko-fi", "/settings/localControl"],
                  ["keylight", "Elgato Key Light", "/settings/localControl"],
                ] as const
              ).map(([key, name, to]) => (
                <Link
                  key={key}
                  to={to}
                  data-testid={`conn-more-${key}`}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium",
                    extras[key]
                      ? "tint-mint bg-[var(--tint-f)] text-[var(--tint-i)]"
                      : "bg-secondary text-muted-foreground hover:text-foreground",
                  )}
                >
                  {name}
                  <span aria-hidden="true">·</span>
                  {t(extras[key] ? "dashboard.chat.modes.on" : "dashboard.chat.modes.off")}
                </Link>
              ))}
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

type ChatProviderFilter = "all" | "twitch" | "youtube";

const CHAT_NAME_TINTS = ["mint", "rosa", "blau", "gelb", "lila"] as const;

/**
 * Pastell-Tint für einen Chat-Namen (Redesign v3, Etappe 1): stabil je Nutzer
 * (Hash der userId), unabhängig von der Twitch-Farbe, die oft schlecht lesbar ist.
 */
export function chatNameTint(
  userId: string,
  displayName: string,
): (typeof CHAT_NAME_TINTS)[number] {
  const key = userId !== "" ? userId : displayName;
  let hash = 0;
  for (let i = 0; i < key.length; i += 1)
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return CHAT_NAME_TINTS[hash % CHAT_NAME_TINTS.length] ?? "lila";
}

/**
 * FESTE Feed-Höhe je Stufe (Befund Generalprobe 16.11.2026): Mit max-h/min-h
 * wuchs das Widget mit jeder Nachricht, und S/M/L/XL wirkten erst bei vollem
 * Chat. Leer-, Filter- und Feed-Zustand teilen dieselbe Höhe — nichts springt.
 */
export const CHAT_HEIGHT_CLASS: Record<WidgetHeightTier, string> = {
  S: "h-72",
  M: "h-96",
  L: "h-[34rem]",
  XL: "h-[46rem]",
};

/**
 * Chat-Widget: gemeinsamer Feed (Twitch + YouTube), Filter-Pills,
 * Unread-Jump im Pause-Zustand, Inline-Moderation und Twitch-Eingabe.
 */
export function ChatWidget({
  widget,
}: { widget?: DashboardWidget } = {}): React.JSX.Element {
  const { t } = useI18n();
  const messages = useChatStore((s) => s.messages);
  const pause = useChatStore((s) => s.pause);
  const droppedCount = useChatStore((s) => s.droppedCount);
  const setPause = useChatStore((s) => s.setPause);
  const clear = useChatStore((s) => s.clear);
  const chatConnected = useConnectionStore(
    (s) =>
      s.twitch.chat.state === "connected" ||
      s.youtube.chat.state === "connected",
  );
  const twitchApiConnected = useConnectionStore(
    (s) => s.twitch.api.state === "connected",
  );
  const [chatSize, setChatSize] = React.useState<WidgetHeightTier>(() =>
    heightTierFromWidgetHeight(widget?.h),
  );
  const [providerFilter, setProviderFilter] =
    React.useState<ChatProviderFilter>("all");
  const [pauseAnchorId, setPauseAnchorId] = React.useState<string | null>(null);
  const [modBusyId, setModBusyId] = React.useState<string | null>(null);
  const [banCandidate, setBanCandidate] =
    React.useState<NormalizedChatMessage | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = React.useState(false);
  const [emoteMap, setEmoteMap] = React.useState(() => createBuiltinEmoteMap());
  const feedRef = React.useRef<HTMLDivElement | null>(null);
  const followChat = React.useRef(true);
  /** Kanal für „Twitch-Chat im eigenen Fenster" (aus den Konto-Einstellungen). */
  const [twitchChannel, setTwitchChannel] = React.useState("");
  const twitchChatState = useConnectionStore((s) => s.twitch.chat.state);
  const activeChannel = useConnectionStore((s) => s.twitch.activeChannel);
  const managerChannel = activeChannel && /^[a-z0-9_]+$/.test(activeChannel) ? activeChannel : null;
  const navigate = useNavigate();
  const managerLabel = t("dashboard.chat.openStreamManager", { channel: managerChannel ?? "" });

  async function openStreamManager(): Promise<void> {
    if (!managerChannel || useConnectionStore.getState().twitch.activeChannel !== managerChannel) return;
    try {
      await creatorLauncher.openTwitch(managerChannel);
      toast.success(t("dashboard.chat.streamManagerHandedOff"));
    } catch (error) {
      const key = launcherErrorKey(error);
      if (key === "creator.errors.browserMissing" || key === "creator.errors.failed") {
        toast.error(t(key === "creator.errors.failed" ? "dashboard.chat.openStreamManagerFailed" : key), {
          action: {
            label: t("creator.widget.chooseBrowser"),
            onClick: () => void navigate("/settings/localControl?focus=creator-default-browser"),
          },
        });
      } else {
        toast.error(t(key));
      }
    }
  }

  React.useEffect(() => {
    let cancelled = false;
    twitchAuth
      .loadConfig()
      .then((cfg) => {
        if (!cancelled) setTwitchChannel(cfg.channelName);
      })
      .catch(() => undefined); // ohne Kanal bleibt der Button deaktiviert
    return () => {
      cancelled = true;
    };
  }, [twitchChatState]);

  async function handleOpenTwitchChat(): Promise<void> {
    try {
      await appService.openTwitchChatWindow(twitchChannel);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }
  const latestId = messages.at(-1)?.id;

  const filteredMessages = React.useMemo(
    () =>
      providerFilter === "all"
        ? messages
        : messages.filter((m) => m.provider === providerFilter),
    [messages, providerFilter],
  );

  React.useEffect(() => {
    if (widget?.h !== undefined) {
      setChatSize(heightTierFromWidgetHeight(widget.h));
    }
  }, [widget?.h]);

  React.useEffect(() => {
    if (!pause) {
      setPauseAnchorId(null);
      return;
    }
    setPauseAnchorId((prev) => prev ?? messages.at(-1)?.id ?? "");
  }, [pause, messages]);

  const unreadWhilePaused = React.useMemo(() => {
    if (!pause || pauseAnchorId === null) return 0;
    if (pauseAnchorId === "") return filteredMessages.length;
    const anchorIndex = messages.findIndex((m) => m.id === pauseAnchorId);
    if (anchorIndex === -1) return filteredMessages.length;
    const newer = messages.slice(anchorIndex + 1);
    return providerFilter === "all"
      ? newer.length
      : newer.filter((m) => m.provider === providerFilter).length;
  }, [pause, pauseAnchorId, messages, filteredMessages, providerFilter]);

  const twitchChannelId = React.useMemo(
    () =>
      messages.find((m) => m.provider === "twitch" && /^\d+$/.test(m.channelId))
        ?.channelId,
    [messages],
  );

  React.useEffect(() => {
    let cancelled = false;
    void loadThirdPartyEmotes(twitchChannelId).then((loaded) => {
      if (!cancelled) setEmoteMap(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [twitchChannelId]);

  React.useEffect(() => {
    const feed = feedRef.current;
    if (!feed) followChat.current = true;
    else if (!pause && followChat.current) {
      feed.scrollTop = feed.scrollHeight;
    }
  }, [latestId, pause, providerFilter]);

  function handleCycleHeight(): void {
    const next = nextHeightTier(chatSize);
    setChatSize(next);
    if (!widget?.id) return;
    const store = useSettingsStore.getState();
    const baseLayout =
      store.draft?.dashboard.layout ?? store.settings?.dashboard.layout;
    if (!baseLayout) return;
    const nextH = HEIGHT_TIER_TO_H[next];
    const nextLayout = baseLayout.map((item) =>
      item.id === widget.id ? { ...item, h: nextH } : item,
    );
    const wasClean = !store.isDirty;
    store.setDashboardLayout(nextLayout);
    if (wasClean) {
      void store.save();
    }
  }

  function handleResumeToBottom(): void {
    followChat.current = true;
    setPause(false);
    const feed = feedRef.current;
    if (feed) feed.scrollTop = feed.scrollHeight;
  }

  async function runChatModAction(
    key: string,
    fn: () => Promise<void>,
    successMessage: string,
  ): Promise<void> {
    if (modBusyId !== null) return;
    setModBusyId(key);
    try {
      await fn();
      toast.success(successMessage);
    } catch (err) {
      toast.error(twitchErrorText(err, t));
    } finally {
      setModBusyId(null);
    }
  }

  return (
    <Card className="dashboard-widget-card">
      <CardHeader className="group/chat flex-col gap-2 space-y-0">
        <div className="flex flex-row items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <CardTitle>
              {t("dashboard.chat.title")}
            </CardTitle>
            <div
              className="flex flex-wrap gap-1.5"
              role="group"
              aria-label={t("dashboard.chat.filterAria")}
            >
              {(["twitch", "youtube"] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={providerFilter === key}
                  disabled={isPlatformLocked(key)}
                  title={isPlatformLocked(key) ? t("common.comingLater") : undefined}
                  onClick={() => setProviderFilter(providerFilter === key ? "all" : key)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full bg-card py-0.5 pl-2 pr-2.5 text-xs font-semibold text-foreground transition-colors hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-40 disabled:grayscale",
                    providerFilter === key
                      ? "shadow-[0_0_0_2px_var(--tint-p)]"
                      : providerFilter !== "all" && "opacity-60",
                  )}
                >
                  {key === "twitch" ? (
                    <Twitch
                      aria-hidden="true"
                      className="size-3.5 text-[var(--brand-twitch)]"
                    />
                  ) : null}
                  {key === "youtube" ? (
                    <Youtube
                      aria-hidden="true"
                      className="size-3.5 text-[var(--brand-youtube)]"
                    />
                  ) : null}
                  {t(`dashboard.chat.filters.${key}`)}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-1">
            {managerChannel ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="min-w-0 gap-1.5 font-mono text-label"
                title={managerLabel}
                aria-label={managerLabel}
                onClick={() => void openStreamManager()}
              >
                <span className="truncate">#{managerChannel}</span>
                <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
              </Button>
            ) : twitchChannel !== "" ? (
              <span className="font-mono text-meta text-muted-foreground">#{twitchChannel}</span>
            ) : null}
            <div className="flex max-w-0 items-center gap-1 overflow-hidden opacity-0 transition-all group-focus-within/chat:max-w-xl group-focus-within/chat:opacity-100 group-hover/chat:max-w-xl group-hover/chat:opacity-100">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-meta"
              disabled={twitchChannel === ""}
              onClick={() => void handleOpenTwitchChat()}
              title={
                twitchChannel === ""
                  ? t("dashboard.chat.openTwitchChatNoChannel")
                  : t("dashboard.chat.openTwitchChatHint")
              }
              aria-label={t("dashboard.chat.openTwitchChatHint")}
              data-testid="open-twitch-chat"
            >
              <AppWindow aria-hidden="true" className="size-3.5" />
              <span className="hidden sm:inline">
                {t("dashboard.chat.openTwitchChat")}
              </span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 font-mono text-meta"
              onClick={handleCycleHeight}
              aria-label={t("dashboard.chat.cycleHeight")}
              title={t("dashboard.chat.cycleHeight")}
            >
              <Maximize2 aria-hidden="true" className="size-3.5" />
              <span className="ml-1">{chatSize}</span>
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              onClick={() => setPause(!pause)}
              aria-label={
                pause ? t("dashboard.chat.resume") : t("dashboard.chat.pause")
              }
              aria-pressed={pause}
            >
              {pause ? (
                <Play aria-hidden="true" className="size-3.5" />
              ) : (
                <Pause aria-hidden="true" className="size-3.5" />
              )}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              disabled={messages.length === 0}
              onClick={() => setConfirmClearOpen(true)}
              aria-label={t("dashboard.chat.clear")}
            >
              <Trash2 aria-hidden="true" className="size-3.5" />
            </Button>
            </div>
          </div>
        </div>
        {twitchApiConnected ? <ChatModeChips /> : null}
      </CardHeader>
      <CardContent>
        {pause ? (
          /* text-warning-text statt text-warning (Befund 11.11.): --warning erreichte
             als 12px-Schrift auf bg-warning/10 über --card nur 2.96:1 (WCAG 1.4.3
             fordert 4.5:1). Die Fläche bleibt unverändert, nur die Schriftfarbe
             kommt aus der text-Variante (5.78:1). */
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md bg-warning/10 px-2 py-1 text-meta text-warning-text">
            <span>{t("dashboard.chat.paused")}</span>
            {unreadWhilePaused > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 gap-1 px-2 text-meta"
                onClick={handleResumeToBottom}
              >
                <ArrowDown aria-hidden="true" className="size-3" />
                {t("dashboard.chat.newMessages", { count: unreadWhilePaused })}
              </Button>
            ) : null}
          </div>
        ) : null}
        {droppedCount > 0 ? (
          <p className="mb-2 text-meta text-muted-foreground">
            {t("dashboard.chat.dropped", { count: droppedCount })}
          </p>
        ) : null}
        {messages.length === 0 ? (
          <div
            data-testid="chat-feed-empty"
            className={cn(
              CHAT_HEIGHT_CLASS[chatSize],
              "flex flex-wrap content-center items-center justify-between gap-2 rounded-lg bg-secondary/45 px-3 py-2",
            )}
          >
            <p className="text-caption text-muted-foreground">
              {t("dashboard.chat.empty")}
            </p>
            {!chatConnected ? (
              <Link
                to="/settings/accounts"
                className={buttonVariants("outline", "sm")}
              >
                {t("dashboard.chat.openAccounts")}
                <ArrowUpRight aria-hidden="true" className="size-3.5" />
              </Link>
            ) : null}
          </div>
        ) : filteredMessages.length === 0 ? (
          <div
            className={cn(
              CHAT_HEIGHT_CLASS[chatSize],
              "flex items-center rounded-lg bg-secondary/45 px-3 py-2",
            )}
          >
            <p className="text-caption text-muted-foreground">
              {t("dashboard.chat.filterEmpty")}
            </p>
          </div>
        ) : (
          <div
            ref={feedRef}
            data-testid="chat-feed"
            aria-label={t("dashboard.chat.ariaFeed")}
            className={cn(
              CHAT_HEIGHT_CLASS[chatSize],
              "space-y-1.5 overflow-y-auto pr-1",
            )}
            onScroll={(event) => {
              const feed = event.currentTarget;
              followChat.current =
                feed.scrollHeight - feed.scrollTop - feed.clientHeight <= 24;
            }}
          >
            {filteredMessages.map((m) => {
              const segments = tokenizeChatMessage(m.text, m.emotes, emoteMap, m.gifs);
              const timeStr = new Date(m.timestampMs).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              });
              // Nur anbieten, was Twitch ausführen kann: gegen den Kanalinhaber und gegen eigene Zeilen gibt es
              // keine Maßnahme. Löschen braucht zudem eine Twitch-ID (selbst gesendete Zeilen haben keine) und
              // ist bei Moderatoren gesperrt.
              const canModerate =
                twitchApiConnected &&
                m.provider === "twitch" &&
                !m.isSystem &&
                !m.isOwnEcho &&
                !m.roles.includes("broadcaster") &&
                Boolean(m.userId);
              const canDelete =
                m.messageId !== "" && !isSyntheticMessageId(m.messageId) && !m.roles.includes("moderator");
              if (isServerNotice(m)) {
                return (
                  <div
                    key={m.id}
                    data-testid="chat-server-notice"
                    className={cn("flex items-center gap-2 rounded-xl bg-secondary/40 px-3 py-1.5 text-caption text-muted-foreground", pause && "opacity-60")}
                  >
                    <Info aria-hidden="true" className="size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 break-words">{serverNoticeText(m, t) ?? m.text}</span>
                    <span className="shrink-0 tabular-nums">{timeStr}</span>
                  </div>
                );
              }
              return (
                <div
                  key={m.id}
                  className={cn(
                    "group flex items-start gap-2 chat-text",
                    pause && "opacity-60",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "chat-avatar mt-0.5 grid size-7 shrink-0 place-items-center rounded-full text-xs font-semibold",
                      `chat-name-${chatNameTint(m.userId, m.displayName)}`,
                    )}
                  >
                    {m.displayName.trim().charAt(0).toUpperCase() || "?"}
                  </span>
                  <div
                    className={cn(
                      "chat-bubble min-w-0 flex-1 rounded-xl px-3 py-1.5",
                      `chat-name-${chatNameTint(m.userId, m.displayName)}`,
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        {m.provider === "twitch" ? (
                          <Twitch
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-[var(--brand-twitch)]"
                          />
                        ) : (
                          <Youtube
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-[var(--brand-youtube)]"
                          />
                        )}
                        <span className="sr-only">
                          {m.provider === "twitch"
                            ? t("dashboard.chat.twitchBadge")
                            : t("dashboard.chat.youtubeBadge")}
                        </span>
                        <span
                          className="chat-name-text min-w-0 break-words text-[length:13px] font-semibold"
                          data-testid="chat-name"
                        >
                          {m.displayName}
                        </span>
                        {m.roles.includes("broadcaster") ? (
                          <span
                            className="chat-role"
                            title={t("dashboard.chat.roleBroadcaster")}
                          >
                            {t("dashboard.chat.roleShort.broadcaster")}
                          </span>
                        ) : null}
                        {m.roles.includes("moderator") ? (
                          <span
                            className="chat-role"
                            title={t("dashboard.chat.roleModerator")}
                          >
                            {t("dashboard.chat.roleShort.moderator")}
                          </span>
                        ) : null}
                        {m.roles.includes("vip") ? (
                          <span
                            className="chat-role"
                            title={t("dashboard.chat.roleVip")}
                          >
                            {t("dashboard.chat.roleShort.vip")}
                          </span>
                        ) : null}
                        {m.roles.includes("subscriber") ? (
                          <span
                            className="chat-role"
                            title={t("dashboard.chat.roleSubscriber")}
                          >
                            {t("dashboard.chat.roleShort.subscriber")}
                          </span>
                        ) : null}
                      </span>
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                        {timeStr}
                      </span>
                    </div>
                    <div className="mt-0.5 text-foreground">
                      {segments.length === 1 && segments[0]?.type === "text" ? (
                        <span className="break-words">{m.text}</span>
                      ) : (
                        <span className="break-words">
                          {segments.map((seg, idx) =>
                            seg.type === "text" ? (
                              <React.Fragment key={idx}>
                                {seg.text}
                              </React.Fragment>
                            ) : seg.type === "gif" ? (
                              <ChatGif key={`${idx}-gif`} url={seg.url} title={seg.title} />
                            ) : (
                              <img
                                key={`${idx}-${seg.code}`}
                                src={seg.url}
                                alt={seg.code}
                                title={`${seg.code} (${seg.provider.toUpperCase()})`}
                                loading="lazy"
                                className="mx-0.5 inline-block h-6 w-auto align-middle select-none"
                              />
                            ),
                          )}
                        </span>
                      )}
                      {m.bits ? (
                        <Badge
                          variant="outline"
                          className="ml-1.5 px-1 py-0 text-meta"
                        >
                          {t("dashboard.chat.bits", { count: String(m.bits) })}
                        </Badge>
                      ) : null}
                    </div>
                  </div>

                  {canModerate ? (
                    <div className="flex shrink-0 items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                      {canDelete ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-6"
                          disabled={modBusyId !== null}
                          aria-label={t("dashboard.chat.modDelete", {
                            name: m.displayName,
                          })}
                          title={t("dashboard.chat.modDelete", {
                            name: m.displayName,
                          })}
                          onClick={() =>
                            void runChatModAction(
                              m.id,
                              () => twitchApi.deleteChatMessage(m.messageId),
                              t("dashboard.chat.modDeletedToast"),
                            )
                          }
                        >
                          <Trash2 aria-hidden="true" className="size-3.5" />
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-6"
                        disabled={modBusyId !== null}
                        aria-label={t("dashboard.chat.modTimeout60", {
                          name: m.displayName,
                        })}
                        title={t("dashboard.chat.modTimeout60", {
                          name: m.displayName,
                        })}
                        onClick={() =>
                          void runChatModAction(
                            m.id,
                            () =>
                              twitchApi.timeoutUser(
                                m.userId,
                                60,
                                t("dashboard.chat.modReason"),
                              ),
                            t("dashboard.chat.modTimedOutToast", {
                              name: m.displayName,
                              seconds: 60,
                            }),
                          )
                        }
                      >
                        <Clock aria-hidden="true" className="size-3.5" />
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-6"
                            disabled={modBusyId !== null}
                            aria-label={t("dashboard.chat.modMore", {
                              name: m.displayName,
                            })}
                          >
                            <MoreHorizontal
                              aria-hidden="true"
                              className="size-3.5"
                            />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onSelect={() =>
                              void runChatModAction(
                                m.id,
                                () =>
                                  twitchApi.timeoutUser(
                                    m.userId,
                                    600,
                                    t("dashboard.chat.modReason"),
                                  ),
                                t("dashboard.chat.modTimedOutToast", {
                                  name: m.displayName,
                                  seconds: 600,
                                }),
                              )
                            }
                          >
                            <Clock aria-hidden="true" className="size-3.5" />
                            {t("dashboard.chat.modTimeout600Label")}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() =>
                              void runChatModAction(
                                m.id,
                                async () => {
                                  triggerShoutoutOverlay(m.displayName);
                                  await twitchApi.sendShoutout(m.displayName);
                                },
                                t("dashboard.quickActions.shoutoutSent", {
                                  channel: m.displayName,
                                }),
                              )
                            }
                          >
                            <Megaphone
                              aria-hidden="true"
                              className="size-3.5"
                            />
                            {t("dashboard.chat.modShoutoutLabel")}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            destructive
                            onSelect={() => setBanCandidate(m)}
                          >
                            <Ban aria-hidden="true" className="size-3.5" />
                            {t("dashboard.chat.modBanLabel")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
        <ChatComposer />
        <ConfirmDialog
          open={banCandidate !== null}
          onOpenChange={(open) => {
            if (!open) setBanCandidate(null);
          }}
          title={t("dashboard.chat.banConfirmTitle", {
            name: banCandidate?.displayName ?? "",
          })}
          description={t("dashboard.chat.banConfirmDesc")}
          confirmLabel={t("dashboard.chat.modBanLabel")}
          cancelLabel={t("common.cancel")}
          variant="destructive"
          onConfirm={async () => {
            if (!banCandidate) return;
            await twitchApi.banUser(
              banCandidate.userId,
              t("dashboard.chat.modReason"),
            );
            toast.success(
              t("dashboard.chat.modBannedToast", {
                name: banCandidate.displayName,
              }),
            );
            setBanCandidate(null);
          }}
          onError={(err) =>
            toast.error(err instanceof Error ? err.message : String(err))
          }
        />
        <ConfirmDialog
          open={confirmClearOpen}
          onOpenChange={setConfirmClearOpen}
          title={t("dashboard.chat.clearConfirmTitle")}
          description={t("dashboard.chat.clearConfirmDesc")}
          confirmLabel={t("dashboard.chat.clear")}
          cancelLabel={t("common.cancel")}
          variant="destructive"
          onConfirm={() => {
            clear();
            setConfirmClearOpen(false);
          }}
        />
      </CardContent>
    </Card>
  );
}

/** Session-Widget: laufende/letzte Session aus dem Recap. */
function SessionInfoWidget(): React.JSX.Element {
  const { t, lang } = useI18n();
  const recap = useCommunityStore((s) => s.recap);

  const data = recap.data;
  const isLiveSession = data !== null && !data.endedAtMs;
  return (
    <Card className="dashboard-widget-card">
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle>
          {t("dashboard.session.title")}
        </CardTitle>
        <div className="flex items-center gap-1.5">
          {data ? (
            <Badge
              variant={isLiveSession ? "success" : "outline"}
              className="px-1.5 py-0 text-meta"
            >
              {isLiveSession
                ? t("community.recap.running")
                : t("community.recap.finalized")}
            </Badge>
          ) : null}
          <SessionInfoEditor />
        </div>
      </CardHeader>
      <CardContent>
        {recap.loading ? (
          <p className="text-caption text-muted-foreground">
            {t("common.loading")}
          </p>
        ) : recap.error ? (
          // §06/§16: Lesefehler nie als leere Session ausgeben.
          <p className="text-caption text-destructive-text break-ids">
            {recap.error}
          </p>
        ) : data ? (
          <div className="space-y-2">
            <dl className="grid grid-cols-1 gap-2 text-caption sm:grid-cols-3">
              <div className="rounded-2xl border border-border/60 bg-secondary/35 px-2.5 py-2">
                <dt className="flex items-center gap-1 text-meta text-muted-foreground">
                  <Clock aria-hidden="true" className="size-3" />
                  {t("dashboard.session.startedAt")}
                </dt>
                <dd className="mt-0.5 font-medium tabular-nums">
                  {formatDateTime(data.startedAtMs, lang)}
                </dd>
              </div>
              <div className="rounded-2xl border border-border/60 bg-secondary/35 px-2.5 py-2">
                <dt className="flex items-center gap-1 text-meta text-muted-foreground">
                  <Radio aria-hidden="true" className="size-3" />
                  {t("dashboard.session.duration")}
                </dt>
                <dd className="mt-0.5 font-medium tabular-nums">
                  {formatDuration(
                    (data.endedAtMs ?? Date.now()) - data.startedAtMs,
                    lang,
                  )}
                </dd>
              </div>
              <div className="rounded-2xl border border-border/60 bg-secondary/35 px-2.5 py-2">
                <dt className="flex items-center gap-1 text-meta text-muted-foreground">
                  <Terminal aria-hidden="true" className="size-3" />
                  {t(data.events.length === 1 ? "dashboard.session.eventsOne" : "dashboard.session.events", { count: data.events.length })}
                </dt>
                <dd className="mt-0.5 font-medium">
                  {data.endedAtMs
                    ? t("community.recap.finalized")
                    : t("community.recap.running")}
                </dd>
              </div>
            </dl>
            <p className="text-meta text-muted-foreground">
              {t("dashboard.session.recapHint")}
            </p>
          </div>
        ) : (
          <EmptyState icon={Radio} title={t("dashboard.noSession")} compact />
        )}
      </CardContent>
    </Card>
  );
}

/** Alert-Vorschau: echte Test-Aktion über den Gateway, als Test gekennzeichnet (§16). */
function AlertsPreviewWidget(): React.JSX.Element {
  const { t } = useI18n();
  const gateway = useOverlayStore((s) => s.gateway);
  const pairings = useOverlayStore((s) => s.pairings);
  const paired =
    gateway?.running &&
    pairings.some(
      (pairing) =>
        pairing &&
        (pairing.route === "alerts" || pairing.route === REMOTE_ROUTE) &&
        !isStalePairing(pairing, gateway),
    );
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const send = async (kind: "follow" | "sub" | "bits"): Promise<void> => {
    setBusy(kind);
    setError(null);
    try {
      await gatewayService.sendTestAlert(kind);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className="dashboard-widget-card">
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle>
          {t("dashboard.alertsPreview.title")}
        </CardTitle>
        <Badge variant="outline" className="px-1.5 py-0 text-meta">
          OBS Alert
        </Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-caption text-muted-foreground">
          {t(
            paired
              ? "dashboard.alertsPreview.body"
              : "dashboard.alertsPreview.unpaired",
          )}
        </p>
        {paired ? (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              className="border-destructive/35 hover:bg-destructive/10"
              disabled={busy !== null}
              busy={busy === "follow"}
              onClick={() => void send("follow")}
            >
              <UserPlus
                aria-hidden="true"
                className="size-4 text-destructive-text"
              />
              {t("dashboard.alertsPreview.testFollow")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="border-warning/35 hover:bg-warning/10"
              disabled={busy !== null}
              busy={busy === "sub"}
              onClick={() => void send("sub")}
            >
              <Star aria-hidden="true" className="size-4 text-warning-text" />
              {t("dashboard.alertsPreview.testSub")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="border-chart-4/35 hover:bg-chart-4/10"
              disabled={busy !== null}
              busy={busy === "bits"}
              onClick={() => void send("bits")}
            >
              <Coins aria-hidden="true" className="size-4 text-chart-4-text" />
              {t("dashboard.alertsPreview.testBits")}
            </Button>
          </div>
        ) : null}
        {!paired || error ? (
          <Link to="/overlays" className={buttonVariants("outline", "sm")}>
            {t("dashboard.alertsPreview.openOverlays")}
            <ArrowUpRight aria-hidden="true" className="size-3.5" />
          </Link>
        ) : null}
        {error ? (
          <p
            className="text-caption text-destructive-text break-ids"
            role="alert"
          >
            {error}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Ziele-Widget: echte Ziele & Subathon aus goalsService; leer wenn nichts eingerichtet (§03). */
function GoalsWidget({
  widget,
}: { widget?: DashboardWidget } = {}): React.JSX.Element {
  const { t, lang } = useI18n();
  const [goals, setGoals] = React.useState<GoalItem[]>([]);
  const [subathon, setSubathon] = React.useState<SubathonState | null>(null);
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  React.useEffect(() => {
    let cancelled = false;
    const refresh = (): void => {
      void Promise.all([goalsService.listGoals(), goalsService.getSubathon()])
        .then(([g, s]) => {
          if (cancelled) return;
          setGoals(g);
          setSubathon(s);
          setNowMs(Date.now());
        })
        .catch(() => {
          // Lesefehler → bestehenden Stand belassen (§06)
        });
    };
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const hasSubathon = subathon !== null && subathon.endsAtMs !== null;
  const subathonRemaining =
    hasSubathon && subathon.endsAtMs !== null
      ? Math.max(0, subathon.endsAtMs - nowMs)
      : 0;

  return (
    <Card className="dashboard-widget-card">
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle>{t("dashboard.goals.title")}</CardTitle>
        <Link to="/community" className={buttonVariants("ghost", "sm")}>
          {t("dashboard.goals.manage")}
          <ArrowUpRight aria-hidden="true" className="size-3.5" />
        </Link>
      </CardHeader>
      <CardContent className="space-y-3">
        {hasSubathon ? (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-2.5 py-1.5 text-caption">
            <span className="truncate font-medium">{subathon.label}</span>
            <span className="text-tech font-semibold">
              {subathonRemaining > 0
                ? formatDuration(subathonRemaining, lang)
                : t("community.goals.subathonEnded")}
            </span>
          </div>
        ) : null}
        {goals.length === 0 ? (
          <EmptyState icon={Star} title={t("dashboard.goals.empty")} compact />
        ) : (
          <ul
            className={cn(
              "space-y-2.5 overflow-y-auto pr-1",
              scrollListHeightClass(widget?.h),
            )}
          >
            {goals.map((g) => {
              const pct = Math.min(
                100,
                Math.max(0, Math.round((g.current / g.target) * 100)),
              );
              return (
                <li key={g.id} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-caption">
                    <span className="truncate font-medium">{g.label}</span>
                    <span className="shrink-0 text-tech text-muted-foreground">
                      {g.current} / {g.target} ({pct}%)
                    </span>
                  </div>
                  <Progress value={pct} />
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export const WIDGET_COMPONENTS: Record<
  DashboardWidgetKind,
  React.ComponentType<{ widget?: DashboardWidget }>
> = {
  "connection-status": ConnectionStatusWidget,
  chat: ChatWidget,
  // Die Bedienfläche ersetzt die reine Anzeige: sie zeigt laufenden Titel,
  // Warteschlange und Freigabepuffer und kann sie auch verändern.
  "song-queue": SongRequestControls,
  "session-info": SessionInfoWidget,
  "alerts-preview": AlertsPreviewWidget,
  "activity-feed": ActivityFeedWidget,
  "soundboard-quick": SoundboardQuickWidget,
  "obs-stats": ObsStatsWidget,
  "system-load": SystemLoadWidget,
  keylight: KeyLightWidget,
  "creator-shortcuts": CreatorShortcutsWidget,
  "hype-train": HypeTrainWidget,
  "session-kpi": SessionKpiWidget,
  "stream-info": StreamInfoWidget,
  "quick-actions": QuickActionsWidget,
  "live-queues": LiveQueuesWidget,
  "chat-moderation": ChatModerationWidget,
  "automod-queue": AutoModQueueWidget,
  "shoutout-raid": ShoutoutRaidWidget,
  goals: GoalsWidget,
};
