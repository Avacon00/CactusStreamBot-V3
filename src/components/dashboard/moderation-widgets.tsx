/**
 * Widgets der Prototyp-Ansicht „Moderation“: Chat-Moderation, AutoMod-Warteschlange,
 * Shoutout / Raid. Alle Werte und Aktionen laufen über die echte Twitch-API
 * (chat/settings, chat/announcements, moderation/chat, moderation/shield_mode,
 * moderation/automod/message, chat/shoutouts, raids). Ohne Verbindung zeigen die
 * Widgets ehrlich, dass Twitch fehlt.
 */

import * as React from "react";
import { Check, CircleHelp, Eraser, Megaphone, Send, ShieldAlert, Ban } from "lucide-react";
import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { automodReasonLabel } from "@/lib/automod-label";
import { twitchErrorText } from "@/services/twitch/error-text";
import { SCOPES_AUTOMOD_QUEUE, SCOPES_CHAT_MODERATION, SCOPES_SHOUTOUT_RAID } from "@/hooks/use-twitch-scopes";
import { MissingScopeNotice } from "./missing-scope-notice";
import { cn } from "@/lib/utils";
import { triggerShoutoutOverlay } from "@/services/overlays/pub/chat";
import { twitchApi, type TwitchAnnouncementColor } from "@/services/twitch/api";
import { useChatSettingsStore } from "@/stores/useChatSettingsStore";
import { useChatStore } from "@/stores/useChatStore";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useTwitchModerationStore } from "@/stores/useTwitchModerationStore";

function NotConnected(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <p className="text-caption text-muted-foreground">
      {t("dashboard.modWidgets.notConnected")}{" "}
      <AppLink to="/settings/accounts" className="font-medium text-foreground underline underline-offset-2">
        {t("dashboard.chat.openAccounts")}
      </AppLink>
    </p>
  );
}

function useTwitchApiConnected(): boolean {
  return useConnectionStore((s) => s.twitch.api.state === "connected");
}

/* ─────────────────────────────── Chat-Moderation ─────────────────────────────── */

const ANNOUNCEMENT_COLORS: TwitchAnnouncementColor[] = ["primary", "blue", "green", "orange", "purple"];

export function ChatModerationWidget(): React.JSX.Element {
  const { t } = useI18n();
  const connected = useTwitchApiConnected();
  const settings = useChatSettingsStore((s) => s.settings);
  const busyKey = useChatSettingsStore((s) => s.busyKey);
  const settingsError = useChatSettingsStore((s) => s.error);
  const load = useChatSettingsStore((s) => s.load);
  const toggle = useChatSettingsStore((s) => s.toggle);
  const shieldActive = useTwitchModerationStore((s) => s.shieldActive);
  const toggleShield = useTwitchModerationStore((s) => s.toggleShieldMode);
  const refreshLive = useTwitchModerationStore((s) => s.refreshLiveState);
  const clearLocalChat = useChatStore((s) => s.clear);
  const [shieldBusy, setShieldBusy] = React.useState(false);
  const [announcement, setAnnouncement] = React.useState("");
  const [color, setColor] = React.useState<TwitchAnnouncementColor>("primary");
  const [sending, setSending] = React.useState(false);
  const [confirmClear, setConfirmClear] = React.useState(false);
  const [clearing, setClearing] = React.useState(false);

  React.useEffect(() => {
    if (!connected) return;
    void load();
    if (useTwitchModerationStore.getState().shieldActive === null) void refreshLive();
  }, [connected, load, refreshLive]);

  React.useEffect(() => {
    if (!confirmClear) return;
    const timer = setTimeout(() => setConfirmClear(false), 5000);
    return () => clearTimeout(timer);
  }, [confirmClear]);

  async function sendAnnouncement(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!announcement.trim() || sending) return;
    setSending(true);
    try {
      await twitchApi.sendAnnouncement(announcement, color);
      setAnnouncement("");
      toast.success(t("dashboard.modWidgets.announcementSent"));
    } catch (err) {
      toast.error(twitchErrorText(err, t));
    } finally {
      setSending(false);
    }
  }

  async function clearChat(): Promise<void> {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    setClearing(true);
    try {
      await twitchApi.clearChat();
      clearLocalChat();
      toast.success(t("dashboard.modWidgets.chatCleared"));
    } catch (err) {
      toast.error(twitchErrorText(err, t));
    } finally {
      setClearing(false);
    }
  }

  const rows: Array<{ key: "slowMode" | "followerMode" | "emoteMode" | "subscriberMode"; label: string }> = [
    { key: "slowMode", label: t("dashboard.modWidgets.slow") },
    { key: "followerMode", label: t("dashboard.modWidgets.followers") },
    { key: "emoteMode", label: t("dashboard.modWidgets.emotes") },
    { key: "subscriberMode", label: t("dashboard.modWidgets.subscribers") },
  ];

  return (
    <Card className="dashboard-widget-card">
      <CardHeader>
        <CardTitle>{t("dashboard.widgets.chat-moderation")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {connected ? <MissingScopeNotice required={SCOPES_CHAT_MODERATION} /> : null}
        {!connected ? (
          <NotConnected />
        ) : (
          <>
            {settings ? (
              <ul className="space-y-2.5">
                {rows.map((row) => (
                  <li key={row.key} className="flex items-center justify-between gap-3">
                    <span id={`cm-${row.key}`} className="text-caption font-medium">
                      {row.label}
                      {row.key === "slowMode" && settings.slowMode && settings.slowModeWaitSec ? (
                        <span className="ml-1 text-meta text-muted-foreground">{settings.slowModeWaitSec}s</span>
                      ) : null}
                    </span>
                    <Switch
                      checked={settings[row.key]}
                      disabled={busyKey !== null}
                      onCheckedChange={() => void toggle(row.key)}
                      aria-labelledby={`cm-${row.key}`}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-caption text-muted-foreground" title={settingsError ?? undefined}>
                {settingsError ? t("dashboard.chat.modes.unavailable") : t("common.loading")}
              </p>
            )}
            {shieldActive !== null ? (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--tint-b)] bg-[var(--tint-f)] px-3 py-2.5">
                <span id="cm-shield" className="inline-flex items-center gap-2 text-caption font-semibold text-[var(--tint-i)]">
                  <ShieldAlert aria-hidden="true" className="size-4" />
                  {t("dashboard.modWidgets.shield")}
                </span>
                <Switch
                  checked={shieldActive}
                  disabled={shieldBusy}
                  aria-labelledby="cm-shield"
                  onCheckedChange={(next) => {
                    setShieldBusy(true);
                    void toggleShield(next)
                      .catch((err: unknown) => toast.error(twitchErrorText(err, t)))
                      .finally(() => setShieldBusy(false));
                  }}
                />
              </div>
            ) : null}
            <form
              className="space-y-2.5 rounded-xl border border-border/70 bg-[var(--tint-s)] p-3"
              onSubmit={(e) => void sendAnnouncement(e)}
            >
              <label htmlFor="cm-announcement" className="text-caption font-semibold">
                {t("dashboard.modWidgets.announcement")}
              </label>
              <Input
                id="cm-announcement"
                value={announcement}
                maxLength={500}
                onChange={(e) => setAnnouncement(e.target.value)}
                placeholder={t("dashboard.modWidgets.announcementPlaceholder")}
              />
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1.5" role="radiogroup" aria-label={t("dashboard.modWidgets.color")}>
                  {ANNOUNCEMENT_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      role="radio"
                      aria-checked={color === c}
                      aria-label={t(`dashboard.modWidgets.colors.${c}`)}
                      title={t(`dashboard.modWidgets.colors.${c}`)}
                      onClick={() => setColor(c)}
                      className={cn(
                        "announce-dot size-5 rounded-full border-2 transition-transform",
                        `announce-dot-${c}`,
                        color === c ? "scale-110 border-foreground" : "border-transparent",
                      )}
                    />
                  ))}
                </div>
                <Button type="submit" size="sm" className="ml-auto" busy={sending} disabled={!announcement.trim()}>
                  <Megaphone aria-hidden="true" className="size-4" />
                  {t("dashboard.modWidgets.send")}
                </Button>
              </div>
            </form>
            <Button
              type="button"
              variant={confirmClear ? "destructive" : "outline"}
              className="w-full"
              busy={clearing}
              onClick={() => void clearChat()}
            >
              <Eraser aria-hidden="true" className="size-4" />
              {t(confirmClear ? "dashboard.modWidgets.clearConfirm" : "dashboard.modWidgets.clear")}
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/* ─────────────────────────────── AutoMod-Warteschlange ─────────────────────────────── */

export function AutoModQueueWidget(): React.JSX.Element {
  const { t } = useI18n();
  const connected = useTwitchApiConnected();
  const queue = useTwitchModerationStore((s) => s.automodQueue);
  const decide = useTwitchModerationStore((s) => s.decideAutoMod);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const held = queue.filter((item) => item.status === "held");

  async function onDecide(messageId: string, action: "ALLOW" | "DENY"): Promise<void> {
    setBusyId(messageId);
    try {
      await decide(messageId, action);
    } catch (err) {
      toast.error(twitchErrorText(err, t));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card className="dashboard-widget-card">
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle>{t("dashboard.widgets.automod-queue")}</CardTitle>
        <span title={t("dashboard.modWidgets.automodHelp")} className="text-[var(--tint-i)]">
          <CircleHelp aria-hidden="true" className="size-4" />
          <span className="sr-only">{t("dashboard.modWidgets.automodHelp")}</span>
        </span>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {connected ? <MissingScopeNotice required={SCOPES_AUTOMOD_QUEUE} /> : null}
        {!connected ? (
          <NotConnected />
        ) : held.length === 0 ? (
          <EmptyState icon={Check} title={t("dashboard.modWidgets.automodEmpty")} compact />
        ) : (
          held.map((item) => (
            <article key={item.messageId} className="space-y-2 rounded-xl border border-border/70 bg-[var(--tint-f)] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-caption font-semibold">{item.userName}</span>
                {item.reason ? (
                  <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[length:10px] font-bold uppercase tracking-wide text-muted-foreground">
                    {automodReasonLabel(t, item.reason, item.level)}
                  </span>
                ) : null}
              </div>
              <p className="text-caption">{item.text}</p>
              <div className="grid grid-cols-2 gap-2">
                <Button size="sm" busy={busyId === item.messageId} onClick={() => void onDecide(item.messageId, "ALLOW")}>
                  <Check aria-hidden="true" className="size-4" />
                  {t("dashboard.modWidgets.allow")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busyId === item.messageId}
                  onClick={() => void onDecide(item.messageId, "DENY")}
                >
                  <Ban aria-hidden="true" className="size-4" />
                  {t("dashboard.modWidgets.deny")}
                </Button>
              </div>
            </article>
          ))
        )}
      </CardContent>
    </Card>
  );
}

/* ─────────────────────────────── Shoutout / Raid ─────────────────────────────── */

type RaidTarget = Awaited<ReturnType<typeof twitchApi.getChannelByLogin>>;
type SentEntry = { id: number; name: string; kind: "shoutout" | "raid"; atMs: number };

/** In dieser Sitzung gesendete Shoutouts/Raids (nur Anzeige, wird nicht gespeichert). */
const sentLog: SentEntry[] = [];

export function ShoutoutRaidWidget(): React.JSX.Element {
  const { t, lang } = useI18n();
  const connected = useTwitchApiConnected();
  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState<"shoutout" | "lookup" | "raid" | null>(null);
  const [target, setTarget] = React.useState<RaidTarget | null>(null);
  const [log, setLog] = React.useState<SentEntry[]>(() => [...sentLog]);
  const login = name.trim().replace(/^@/, "");

  function remember(kind: SentEntry["kind"], who: string): void {
    sentLog.unshift({ id: Date.now(), name: who, kind, atMs: Date.now() });
    sentLog.splice(8);
    setLog([...sentLog]);
  }

  async function shoutout(): Promise<void> {
    if (!login || busy) return;
    setBusy("shoutout");
    try {
      triggerShoutoutOverlay(login);
      await twitchApi.sendShoutout(login);
      remember("shoutout", login);
      toast.success(t("dashboard.quickActions.shoutoutSent", { channel: login }));
      setName("");
    } catch (err) {
      toast.error(twitchErrorText(err, t));
    } finally {
      setBusy(null);
    }
  }

  async function lookup(): Promise<void> {
    if (!login || busy) return;
    setBusy("lookup");
    try {
      setTarget(await twitchApi.getChannelByLogin(login));
    } catch (err) {
      setTarget(null);
      toast.error(twitchErrorText(err, t));
    } finally {
      setBusy(null);
    }
  }

  async function raid(): Promise<void> {
    if (!target || busy) return;
    setBusy("raid");
    try {
      await twitchApi.startRaid(target.login);
      remember("raid", target.displayName);
      toast.success(t("dashboard.quickActions.raidStarted", { channel: target.displayName }));
      setTarget(null);
      setName("");
    } catch (err) {
      toast.error(twitchErrorText(err, t));
    } finally {
      setBusy(null);
    }
  }

  const time = (ms: number): string =>
    new Date(ms).toLocaleTimeString(lang === "de" ? "de-DE" : "en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

  return (
    <Card className="dashboard-widget-card">
      <CardHeader>
        <CardTitle>{t("dashboard.widgets.shoutout-raid")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {connected ? <MissingScopeNotice required={SCOPES_SHOUTOUT_RAID} /> : null}
        {!connected ? (
          <NotConnected />
        ) : (
          <>
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void shoutout();
              }}
            >
              <Input
                aria-label={t("dashboard.quickActions.channelPlaceholder")}
                placeholder="@username"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setTarget(null);
                }}
                className="min-w-0 flex-1"
              />
              <Button type="submit" size="sm" variant="outline" busy={busy === "shoutout"} disabled={!login}>
                {t("dashboard.modWidgets.sendShoutout")}
              </Button>
            </form>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="raid-chip"
              busy={busy === "lookup"}
              disabled={!login}
              onClick={() => void lookup()}
            >
              <Send aria-hidden="true" className="size-4" />
              {t("dashboard.modWidgets.raid")}
            </Button>
            {target ? (
              <div className="space-y-2 rounded-xl border border-[var(--tint-b)] bg-[var(--tint-f)] p-3">
                <div className="flex items-center gap-3">
                  {target.profileImageUrl ? (
                    <img src={target.profileImageUrl} alt="" className="size-9 rounded-full" />
                  ) : (
                    <span className="size-9 rounded-full bg-[var(--tint-s)]" aria-hidden="true" />
                  )}
                  <div className="min-w-0">
                    <p className="truncate text-caption font-semibold">{target.displayName}</p>
                    <p className="truncate text-meta text-muted-foreground">{target.gameName}</p>
                  </div>
                </div>
                {target.title ? <p className="text-meta">{target.title}</p> : null}
                <Button size="sm" className="raid-chip" busy={busy === "raid"} onClick={() => void raid()}>
                  <Send aria-hidden="true" className="size-4" />
                  {t("dashboard.modWidgets.raidTo", { name: target.displayName })}
                </Button>
              </div>
            ) : null}
            {log.length ? (
              <ul className="space-y-1.5" aria-label={t("dashboard.modWidgets.sentLog")}>
                {log.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-1.5 text-meta"
                  >
                    <span className="truncate">
                      {entry.name}
                      <span className="ml-1 text-muted-foreground">
                        · {t(entry.kind === "raid" ? "dashboard.modWidgets.raid" : "dashboard.modWidgets.shoutoutShort")}
                      </span>
                    </span>
                    <span className="font-mono text-muted-foreground">{time(entry.atMs)}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
