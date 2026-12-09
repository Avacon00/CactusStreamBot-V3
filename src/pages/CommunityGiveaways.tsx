import * as React from "react";
import { isCommandEligible, type Giveaway } from "@cactus/contracts";
import { formatDateTime, formatDuration } from "@cactus/core";
import { Check, Gift } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import {
  canRedrawGiveaway,
  DEFAULT_GIVEAWAY_RESPONSE_WINDOW_MINUTES,
  isGiveawayKeyword,
} from "@/services/community/giveaways";
import { useChatStore } from "@/stores/useChatStore";
import { useCommunityStore } from "@/stores/useCommunityStore";

type GiveawayAction = "draw" | "redraw" | "close";

function GiveawayForm(): React.JSX.Element {
  const { t } = useI18n();
  const createGiveaway = useCommunityStore((state) => state.createGiveaway);
  const [title, setTitle] = React.useState("");
  const [keyword, setKeyword] = React.useState("!join");
  const [responseWindow, setResponseWindow] = React.useState(String(DEFAULT_GIVEAWAY_RESPONSE_WINDOW_MINUTES));
  const [entryTimer, setEntryTimer] = React.useState("");
  const [subscribersOnly, setSubscribersOnly] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const valid = isGiveawayKeyword(keyword) && Number.isSafeInteger(Number(responseWindow)) &&
    Number(responseWindow) > 0 && Number.isSafeInteger(Number(entryTimer)) && Number(entryTimer) >= 0;

  async function start(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    setFailed(false);
    const ok = await createGiveaway({
      title,
      keyword,
      responseWindowMinutes: Number(responseWindow),
      entryWindowMinutes: Number(entryTimer),
      subscribersOnly,
    });
    setSaving(false);
    if (!ok) {
      setFailed(true);
      return;
    }
    setTitle("");
    toast.success(t("common.saved"));
  }

  return (
    <form onSubmit={(event) => void start(event)} className="space-y-3">
      <fieldset disabled={saving} className="grid min-w-0 gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="ga-title">{t("community.giveaway.optionalTitle")}</FieldLabel>
          <Input id="ga-title" value={title} onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="ga-keyword">{t("community.giveaway.keyword")}</FieldLabel>
          <Input
            id="ga-keyword" value={keyword} required aria-describedby="ga-keyword-hint"
            onChange={(event) => setKeyword(event.target.value)}
          />
          <FieldHint id="ga-keyword-hint">{t("community.giveaway.keywordHint")}</FieldHint>
        </Field>
        <Field>
          <FieldLabel htmlFor="ga-response-window">{t("community.giveaway.responseWindow")}</FieldLabel>
          <Input
            id="ga-response-window" type="number" min={1} step={1} required value={responseWindow}
            onChange={(event) => setResponseWindow(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="ga-entry-timer">{t("community.giveaway.entryTimer")}</FieldLabel>
          <Input
            id="ga-entry-timer" type="number" min={0} step={1} placeholder="0" value={entryTimer}
            aria-describedby="ga-entry-timer-hint" onChange={(event) => setEntryTimer(event.target.value)}
          />
          <FieldHint id="ga-entry-timer-hint">{t("community.giveaway.entryTimerHint")}</FieldHint>
        </Field>
        <FieldLabel className="flex items-center gap-2 sm:col-span-2" htmlFor="ga-subscribers">
          <Checkbox id="ga-subscribers" checked={subscribersOnly} onCheckedChange={(value) => setSubscribersOnly(value === true)} />
          {t("community.giveaway.subscribersOnly")}
        </FieldLabel>
      </fieldset>
      {failed ? <Alert variant="destructive">{t("errors.saveFailed")}</Alert> : null}
      <Button type="submit" busy={saving} disabled={!valid}>
        <Gift aria-hidden="true" className="size-4" />
        {t("community.giveaway.start")}
      </Button>
    </form>
  );
}

function WinnerChat({ winnerId, drawnAtMs }: { winnerId: string; drawnAtMs: number }): React.JSX.Element | null {
  const { t } = useI18n();
  const messages = useChatStore((state) => state.messages);
  const recent = React.useMemo(() => messages.filter((message) =>
    message.userId === winnerId && message.timestampMs >= drawnAtMs &&
    isCommandEligible(message) && !message.isRedemption && message.text.trim(),
  ).slice(-3), [messages, winnerId, drawnAtMs]);
  if (recent.length === 0) return null;

  return (
    <div className="space-y-2">
      <p className="text-caption font-medium">{t("community.giveaway.winnerChat")}</p>
      <ul className="space-y-1.5">
        {recent.map((message) => (
          <li key={message.id} className="rounded-xl bg-secondary px-3 py-2 text-caption [overflow-wrap:anywhere]">
            {message.text}
          </li>
        ))}
      </ul>
    </div>
  );
}

function GiveawayCard({
  giveaway,
  now,
  pendingAction,
  blocked,
  showChat,
  onAction,
}: {
  giveaway: Giveaway;
  now: number;
  pendingAction: GiveawayAction | undefined;
  blocked: boolean;
  showChat: boolean;
  onAction: (id: string, action: GiveawayAction) => Promise<void>;
}): React.JSX.Element {
  const { t, lang } = useI18n();
  const { status, entryClosesAtMs, responseDeadlineAtMs, winnerRespondedAtMs, winnerId, endedAtMs } = giveaway;
  const entriesClosed = status === "running" && entryClosesAtMs !== undefined && now >= entryClosesAtMs;
  const canRedraw = canRedrawGiveaway(giveaway, now);

  return (
    <Card>
      <CardContent className="space-y-2.5 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="min-w-0 text-label font-medium [overflow-wrap:anywhere]">{giveaway.title}</h3>
          <Badge variant={status === "running" && !entriesClosed ? "warning" : "outline"}>
            {entriesClosed ? t("community.giveaway.entriesClosed") : t(`community.giveaway.state.${status}`)}
          </Badge>
        </div>
        <p className="text-meta text-muted-foreground [overflow-wrap:anywhere]">
          !{giveaway.keyword.replace(/^!+/, "")} · {t(giveaway.entries.length === 1 ? "community.giveaway.entriesOne" : "community.giveaway.entries", { count: giveaway.entries.length })} · {formatDateTime(giveaway.createdAtMs, lang)}
        </p>
        {giveaway.subscribersOnly ? (
          <p className="text-caption text-muted-foreground">{t("community.giveaway.subscribersOnly")}</p>
        ) : null}
        {status === "running" && entryClosesAtMs !== undefined && !entriesClosed ? (
          <p className="text-caption tabular-nums">
            {t("community.giveaway.entriesCloseIn", { time: formatDuration(entryClosesAtMs - now, lang) })}
          </p>
        ) : null}
        {status === "running" && giveaway.responseWindowMinutes !== undefined ? (
          <p className="text-caption text-muted-foreground">
            {t("community.giveaway.configuredResponseWindow", {
              time: formatDuration(giveaway.responseWindowMinutes * 60_000, lang),
            })}
          </p>
        ) : null}
        {winnerId ? (
          <div className="space-y-1 rounded-xl border border-border bg-field p-3">
            <p className="text-label font-semibold [overflow-wrap:anywhere]">
              {t("community.giveaway.winner", { name: giveaway.winnerDisplayName || winnerId })}
            </p>
            {responseDeadlineAtMs !== undefined ? (
              <p className="text-caption text-muted-foreground tabular-nums">
                {winnerRespondedAtMs !== undefined
                  ? t("community.giveaway.respondedAt", { time: formatDateTime(winnerRespondedAtMs, lang) })
                  : now < responseDeadlineAtMs
                    ? t("community.giveaway.respondIn", { time: formatDuration(responseDeadlineAtMs - now, lang) })
                    : t("community.giveaway.responseExpired")}
              </p>
            ) : null}
          </div>
        ) : null}
        {showChat && winnerId && endedAtMs !== undefined ? <WinnerChat winnerId={winnerId} drawnAtMs={endedAtMs} /> : null}
        {status === "running" || canRedraw ? (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm" variant="outline" busy={pendingAction === "draw" || pendingAction === "redraw"} disabled={blocked}
              aria-label={t("community.actionFor", {
                action: t(canRedraw ? "community.giveaway.redraw" : "community.giveaway.draw"),
                title: giveaway.title,
              })}
              onClick={() => void onAction(giveaway.id, canRedraw ? "redraw" : "draw")}
            >
              {t(canRedraw ? "community.giveaway.redraw" : "community.giveaway.draw")}
            </Button>
            {status === "running" ? (
              <Button
                size="sm" variant="ghost" busy={pendingAction === "close"} disabled={blocked}
                aria-label={t("community.actionFor", { action: t("community.giveaway.close"), title: giveaway.title })}
                onClick={() => void onAction(giveaway.id, "close")}
              >
                {t("community.giveaway.close")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function GiveawaysTab(): React.JSX.Element {
  const { t } = useI18n();
  const { data, loading, error } = useCommunityStore((state) => state.giveaways);
  const loadGiveaways = useCommunityStore((state) => state.loadGiveaways);
  const [pending, setPending] = React.useState<{ id: string; action: GiveawayAction } | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [now, setNow] = React.useState(Date.now);

  const awaitingResponse = data.some((item) => item.winnerRespondedAtMs === undefined &&
    item.responseDeadlineAtMs !== undefined && item.responseDeadlineAtMs > now);
  const running = data.some((item) => item.status === "running");
  const hasCountdown = awaitingResponse || data.some((item) => item.status === "running" &&
    item.entryClosesAtMs !== undefined && item.entryClosesAtMs > now);
  const refreshActive = running || awaitingResponse;
  const latestWinner = data.find((item) => item.winnerId);

  React.useEffect(() => {
    if (!hasCountdown) return;
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [hasCountdown]);

  React.useEffect(() => {
    if (!refreshActive) return;
    const interval = window.setInterval(() => {
      if (!useCommunityStore.getState().giveaways.loading) void loadGiveaways();
    }, 2000);
    return () => window.clearInterval(interval);
  }, [refreshActive, loadGiveaways]);

  async function act(id: string, action: GiveawayAction): Promise<void> {
    setPending({ id, action });
    setFailed(false);
    const { drawGiveaway, closeGiveaway } = useCommunityStore.getState();
    const ok = action === "close" ? await closeGiveaway(id) : await drawGiveaway(id, action === "redraw");
    setNow(Date.now());
    setPending(null);
    if (!ok) {
      setFailed(true);
      void loadGiveaways();
    } else if (action !== "close") {
      const winner = useCommunityStore.getState().giveaways.data.find((item) => item.id === id);
      if (winner?.winnerId) toast.success(t("community.giveaway.winner", { name: winner.winnerDisplayName || winner.winnerId }));
      else toast.info(t("community.giveaway.noWinner"));
    }
  }

  return (
    <div className="space-y-3">
      <GiveawayForm />
      {failed ? <Alert variant="destructive">{t("errors.saveFailed")}</Alert> : null}
      {error ? (
        <Alert variant="destructive" onRetry={() => void loadGiveaways()}>{t("errors.loadFailed")}</Alert>
      ) : null}
      {data.length ? (
        <ul className="space-y-2">
          {data.map((giveaway) => (
            <li key={giveaway.id}>
              <GiveawayCard
                giveaway={giveaway} now={now} showChat={giveaway.id === latestWinner?.id}
                pendingAction={pending?.id === giveaway.id ? pending.action : undefined}
                blocked={pending !== null} onAction={act}
              />
            </li>
          ))}
        </ul>
      ) : !loading && !error ? <EmptyState icon={Gift} title={t("community.giveaway.empty")} compact /> : null}
    </div>
  );
}

function EvidenceForm({ giveaway, winnerId }: { giveaway: Giveaway; winnerId: string }): React.JSX.Element {
  const { t, lang } = useI18n();
  const saveEvidence = useCommunityStore((state) => state.saveGiveawayEvidence);
  const { evidence, endedAtMs } = giveaway;
  const [prizeReceived, setPrizeReceived] = React.useState(evidence?.prizeReceived ?? false);
  const [reason, setReason] = React.useState(evidence?.reason ?? "");
  const [moderatorNote, setModeratorNote] = React.useState(evidence?.moderatorNote ?? "");
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const fieldId = React.useId();
  const outcomeReason = prizeReceived ? "" : reason.trim();
  const valid = prizeReceived || outcomeReason !== "";
  const changed = evidence === undefined || evidence.prizeReceived !== prizeReceived ||
    evidence.reason !== outcomeReason || evidence.moderatorNote !== moderatorNote.trim();
  const time = evidence?.savedAtMs ?? endedAtMs;

  async function save(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!valid || !changed || saving) return;
    setSaving(true);
    setFailed(false);
    const ok = await saveEvidence(giveaway.id, winnerId, endedAtMs, { prizeReceived, reason: outcomeReason, moderatorNote });
    setSaving(false);
    if (ok) toast.success(t("common.saved"));
    else setFailed(true);
  }

  return (
    <Card>
      <CardContent className="space-y-3 p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-label font-medium [overflow-wrap:anywhere]">{giveaway.title} · {giveaway.winnerDisplayName || winnerId}</h3>
            {time !== undefined ? (
              <time className="text-meta text-muted-foreground" dateTime={new Date(time).toISOString()}>{formatDateTime(time, lang)}</time>
            ) : null}
          </div>
          <Badge variant={evidence ? "success" : "warning"}>
            {t(evidence ? "community.evidence.final" : "community.evidence.open")}
          </Badge>
        </div>
        <form onSubmit={(event) => void save(event)} className="space-y-3">
          <fieldset disabled={saving} className="min-w-0 space-y-3">
            <FieldLabel htmlFor={`${fieldId}-received`} className="flex items-center gap-2">
              <Checkbox
                id={`${fieldId}-received`} checked={prizeReceived} onCheckedChange={(value) => setPrizeReceived(value === true)}
              />
              {t("community.evidence.prizeReceived")}
            </FieldLabel>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-reason`}>{t("community.evidence.reason")}</FieldLabel>
              <Input
                id={`${fieldId}-reason`} disabled={prizeReceived} required={!prizeReceived}
                value={prizeReceived ? "" : reason} onChange={(event) => setReason(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-note`}>{t("community.evidence.moderatorNote")}</FieldLabel>
              <Textarea id={`${fieldId}-note`} value={moderatorNote} onChange={(event) => setModeratorNote(event.target.value)} />
            </Field>
          </fieldset>
          {failed ? <Alert variant="destructive">{t("errors.saveFailed")}</Alert> : null}
          <Button type="submit" variant="outline" busy={saving} disabled={!valid || !changed}>
            <Check aria-hidden="true" className="size-4" />
            {t("community.evidence.save")}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export function GiveawayEvidenceTab(): React.JSX.Element {
  const { t } = useI18n();
  const { data, loading, error } = useCommunityStore((state) => state.giveaways);
  const loadGiveaways = useCommunityStore((state) => state.loadGiveaways);
  const winners = data.filter((item) => item.status === "ended" && item.winnerId);
  const pending = winners.filter((item) => item.evidence === undefined).length;

  return (
    <>
      {error ? (
        <Alert variant="destructive" onRetry={() => void loadGiveaways()}>{t("errors.loadFailed")}</Alert>
      ) : null}
      {pending > 0 ? <p className="text-caption text-muted-foreground">{t("community.evidence.pending", { count: pending })}</p> : null}
      {winners.length ? (
        <ul className="space-y-2">
          {winners.map((giveaway) => giveaway.winnerId ? (
            <li key={`${giveaway.id}:${giveaway.winnerId}:${giveaway.endedAtMs ?? ""}`}>
              <EvidenceForm giveaway={giveaway} winnerId={giveaway.winnerId} />
            </li>
          ) : null)}
        </ul>
      ) : !loading && !error ? <p className="text-caption text-muted-foreground">{t("community.evidence.empty")}</p> : null}
    </>
  );
}
