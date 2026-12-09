/**
 * CommunityPage (§16/§17): Verlosungen, Umfragen, Predictions, Loyalty, Recap.
 * - Ziehungen/Auflösungen sind eindeutige Aktionen mit Bestätigung.
 * - Lesefehler je Bereich bleiben sichtbar und überschreiben keine Daten (§06).
 * - Recap: Lesefehler veröffentlicht niemals einen leeren Recap (§16).
 * - Loyalty läuft nur über Twitch-Chat (Hinweis sichtbar, §11).
 */

import * as React from "react";
import {
  Download,
  Gift,
  Plus,
  Star,
  Timer,
  Trash2,
  Trophy,
  Vote,
  X,
} from "lucide-react";
import type {
  GoalItem,
  LoyaltyAccount,
  LoyaltyShopItem,
  Poll,
  Prediction,
  SessionRecapEvent,
  SubathonState,
} from "@cactus/contracts";
import { formatDateTime, formatDuration, formatNumber } from "@cactus/core";
import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Progress } from "@/components/ui/progress";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { useCommunityStore } from "@/stores/useCommunityStore";
import { goalsService } from "@/services/community/goals";
import { loyaltyService } from "@/services/community/loyalty";
import { recapService } from "@/services/community/recap";
import { TWITCH_POLL_LIMITS, TWITCH_PREDICTION_LIMITS } from "@/services/twitch/api";
import { missingScopes } from "@/services/twitch/scopes";
import { GiveawayEvidenceTab, GiveawaysTab } from "./CommunityGiveaways";

/**
 * Entwurfszeile für Poll-Optionen und Prediction-Outcomes (Befund 11.11.):
 * Der Array-Index als React-key ließ beim Löschen einer mittleren Zeile Fokus
 * und IME-Zusammensetzung auf die Folgezeile springen, weil React deren
 * Eingabe wiederverwendete. Die Zeilen-ID ist stabil über Einfügen/Löschen.
 */
interface DraftLine {
  id: string;
  value: string;
}

function newDraftLines(count = 2): DraftLine[] {
  return Array.from({ length: count }, () => ({
    id: crypto.randomUUID(),
    value: "",
  }));
}

/** Dauern der offiziellen Twitch-Umfrage (Minuten) und der Einsatzzeit der Vorhersage (Sekunden), wie im Prototyp. */
const OFFICIAL_POLL_MINUTES = ["1", "2", "5", "10"] as const;
const OFFICIAL_PREDICTION_SECONDS = ["30", "60", "120", "300", "600", "1800"] as const;

/**
 * Offizielle Twitch-Funktionen brauchen einen Scope im gespeicherten Token. Ist der Scope bekannt und
 * fehlt, bleibt der Schalter gesperrt und erklärt warum; ist er unbekannt, entscheidet Twitch selbst.
 */
function useMissingScope(scope: string): boolean {
  const [missing, setMissing] = React.useState(false);
  React.useEffect(() => {
    let active = true;
    missingScopes([scope])
      .then((list) => {
        if (active) setMissing(list !== null && list.length > 0);
      })
      .catch(() => {
        if (active) setMissing(false);
      });
    return () => {
      active = false;
    };
  }, [scope]);
  return missing;
}

/** Chat-Stimmen und -Punkte ändern sich, während man zuschaut; die Liste liest sie solange nach. */
function useRefresh(active: boolean, load: () => Promise<void>, everyMs: number): void {
  React.useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => void load(), everyMs);
    return () => window.clearInterval(timer);
  }, [active, load, everyMs]);
}

/** Liest den Stand laufender offizieller Umfragen/Vorhersagen von Twitch (beim Öffnen und alle paar Sekunden). */
function useOfficialSync(): string | null {
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    let active = true;
    let inFlight = false;
    const run = async (): Promise<void> => {
      // Eine langsame Antwort von Twitch darf nicht von der nächsten Runde überholt werden.
      if (inFlight) return;
      const { polls, predictions, syncOfficial } = useCommunityStore.getState();
      const running =
        polls.data.some((p) => p.twitchId && p.status === "running") ||
        predictions.data.some((p) => p.twitchId && (p.status === "open" || p.status === "locked"));
      if (!running) {
        // Nichts mehr abzufragen: ein früherer Fehler gilt nicht mehr.
        if (active) setError(null);
        return;
      }
      inFlight = true;
      try {
        const failure = await syncOfficial();
        if (active) setError(failure);
      } finally {
        inFlight = false;
      }
    };
    void useCommunityStore.getState().loadAll().then(run);
    const timer = window.setInterval(() => void run(), 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);
  return error;
}

/** Schalter „offiziell auf Twitch“ mit Hinweis oder (bei fehlendem Scope) Begründung. */
function OfficialSwitch({ id, checked, onChange, label, hint, scope }: {
  id: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  hint: string;
  scope: string;
}): React.JSX.Element {
  const { t } = useI18n();
  const missing = useMissingScope(scope);
  return (
    <div className="space-y-1.5 rounded-2xl border border-border/60 bg-field p-3">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-label font-medium">
          {label}
        </label>
        <Switch
          id={id}
          checked={checked && !missing}
          disabled={missing}
          aria-describedby={`${id}-hint`}
          onCheckedChange={onChange}
        />
      </div>
      <p id={`${id}-hint`} className="text-caption text-muted-foreground">
        {missing ? t("community.official.scopeMissing", { scope }) : hint}
      </p>
    </div>
  );
}

export default function CommunityPage(): React.JSX.Element {
  const { t } = useI18n();
  const saveError = useCommunityStore((state) => state.saveError);
  const syncError = useOfficialSync();

  return (
    <>
      <PageHeader
        title={t("community.title")}
        subtitle={t("community.subtitle")}
      />
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <div className="min-w-0 space-y-5">
          <CollapsibleSection
            id="com-giveaways"
            tint="gelb"
            title={t("community.sections.giveaways.title")}
            subtitle={t("community.sections.giveaways.subtitle")}
          >
            <GiveawaysTab />
          </CollapsibleSection>
          <CollapsibleSection
            id="com-giveaway-evidence"
            tint="grau"
            title={t("community.evidence.title")}
          >
            <GiveawayEvidenceTab />
          </CollapsibleSection>
        </div>
        <div className="min-w-0 space-y-5">
          <CollapsibleSection
            id="com-polls"
            tint="blau"
            title={t("community.sections.polls.title")}
            subtitle={t("community.sections.polls.subtitle")}
          >
            <PollsTab />
          </CollapsibleSection>
          <CollapsibleSection
            id="com-predictions"
            tint="rosa"
            title={t("community.sections.predictions.title")}
            subtitle={t("community.sections.predictions.subtitle")}
          >
            <PredictionsTab />
          </CollapsibleSection>
        </div>
      </div>
      <div className="mt-5 space-y-5">
        <CollapsibleSection
          id="com-loyalty"
          tint="mint"
          title={t("community.tabs.loyalty")}
          defaultOpen={false}
        >
          <LoyaltyTab />
        </CollapsibleSection>
        <CollapsibleSection
          id="com-goals"
          tint="gelb"
          title={t("community.tabs.goals")}
          defaultOpen={false}
        >
          <GoalsSubathonTab />
        </CollapsibleSection>
        <CollapsibleSection
          id="com-recap"
          tint="grau"
          title={t("community.tabs.recap")}
          defaultOpen={false}
        >
          <RecapTab />
        </CollapsibleSection>
      </div>
      {saveError ? (
        <Alert variant="destructive" className="mt-4">
          {saveError}
        </Alert>
      ) : null}
      {syncError ? (
        <Alert variant="destructive" className="mt-4">
          {t("community.official.syncFailed", { message: syncError })}
        </Alert>
      ) : null}
    </>
  );
}

/* ── Polls ──────────────────────────────────────────────────────────── */

function PollsTab(): React.JSX.Element {
  const { t, lang } = useI18n();
  const { data, loading, error } = useCommunityStore((s) => s.polls);
  const loadPolls = useCommunityStore((s) => s.loadPolls);
  useRefresh(data.some((p) => !p.twitchId && p.status === "running"), loadPolls, 2_000);
  const [question, setQuestion] = React.useState("");
  const [options, setOptions] = React.useState<DraftLine[]>(newDraftLines);
  const [official, setOfficial] = React.useState(false);
  const [minutes, setMinutes] = React.useState<(typeof OFFICIAL_POLL_MINUTES)[number]>("5");
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const missingScope = useMissingScope("channel:manage:polls");
  const useOfficial = official && !missingScope;
  const pollLimits = TWITCH_POLL_LIMITS;

  const create = async (): Promise<void> => {
    setBusyId("new");
    const input = {
      question: question.trim(),
      options: options.map((o) => o.value.trim()).filter(Boolean),
    };
    const ok = useOfficial
      ? await useCommunityStore.getState().createOfficialPoll({ ...input, durationSeconds: Number(minutes) * 60 })
      : await useCommunityStore.getState().createPoll(input);
    setBusyId(null);
    if (ok) {
      setQuestion("");
      setOptions(newDraftLines());
      toast.success(t("common.saved"));
    }
  };

  /** Mindestens zwei ausgefüllte Optionen — für Create-Sperre und Hinweis. */
  const hasMinOptions =
    options.filter((o) => o.value.trim() !== "").length >= 2;

  return (
    <div className="space-y-3">
      <div className="space-y-3">
        <Field>
          <FieldLabel htmlFor="poll-q">
            {t("community.poll.question")}
          </FieldLabel>
          <Input
            id="poll-q"
            value={question}
            maxLength={useOfficial ? pollLimits.title : undefined}
            onChange={(e) => setQuestion(e.target.value)}
          />
        </Field>
        <Field role="group" aria-labelledby="poll-options-label">
          <FieldLabel id="poll-options-label">{t("community.poll.options")}</FieldLabel>
          <div className="space-y-2">
            {options.map((opt, i) => (
              <div key={opt.id} className="flex items-center gap-2">
                <Input
                  value={opt.value}
                  maxLength={useOfficial ? pollLimits.choiceTitle : undefined}
                  onChange={(e) =>
                    setOptions(
                      options.map((o) =>
                        o.id === opt.id ? { ...o, value: e.target.value } : o,
                      ),
                    )
                  }
                  aria-label={`${t("community.poll.options")} ${i + 1}`}
                />
                {options.length > 2 ? (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-8 shrink-0"
                    onClick={() =>
                      setOptions(options.filter((o) => o.id !== opt.id))
                    }
                    aria-label={t("common.remove")}
                  >
                    <X aria-hidden="true" className="size-4" />
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            disabled={useOfficial && options.length >= pollLimits.maxChoices}
            onClick={() =>
              setOptions([...options, { id: crypto.randomUUID(), value: "" }])
            }
          >
            <Plus aria-hidden="true" className="size-4" />
            {t("community.poll.addOption")}
          </Button>
        </Field>
        <OfficialSwitch
          id="poll-official"
          checked={official}
          onChange={setOfficial}
          label={t("community.official.pollToggle")}
          hint={t("community.official.pollHint", {
            title: pollLimits.title,
            option: pollLimits.choiceTitle,
            max: pollLimits.maxChoices,
          })}
          scope="channel:manage:polls"
        />
        {useOfficial ? (
          <Field>
            <FieldLabel>{t("community.official.duration")}</FieldLabel>
            <SegmentedControl
              ariaLabel={t("community.official.duration")}
              value={minutes}
              onChange={setMinutes}
              options={OFFICIAL_POLL_MINUTES.map((m) => ({
                value: m,
                label: t("community.official.minutes", { count: m }),
              }))}
            />
          </Field>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            busy={busyId === "new"}
            onClick={() => void create()}
            disabled={!question.trim() || !hasMinOptions || (useOfficial && options.length > pollLimits.maxChoices)}
          >
            {t("community.poll.start")}
          </Button>
        </div>
        {!hasMinOptions ? (
          <p className="text-caption text-muted-foreground">
            {t("community.poll.minOptions")}
          </p>
        ) : null}
      </div>
      {useOfficial ? null : <Alert variant="info">{t("community.poll.localNote")}</Alert>}
      {error ? (
        <Alert
          variant="destructive"
          onRetry={() => void loadPolls()}
          retryLabel={t("common.retry")}
        >
          {t("errors.loadFailed")}
        </Alert>
      ) : null}
      {data.length === 0 && !loading ? (
        <EmptyState icon={Vote} title={t("community.poll.empty")} />
      ) : (
        <ul className="space-y-2">
          {data.map((p: Poll) => {
            const total = p.options.reduce((sum, o) => sum + o.votes, 0);
            return (
              <li key={p.id}>
                <Card>
                  <CardContent className="space-y-2 p-3">
                    <div className="flex items-center gap-2">
                      <h3 className="text-label font-medium">{p.question}</h3>
                      <Badge
                        variant={p.status === "running" ? "neutral" : "outline"}
                      >
                        {t(`community.poll.state.${p.status}`)}
                      </Badge>
                      {p.twitchId ? <Badge variant="outline">{t("community.official.badge")}</Badge> : null}
                    </div>
                    <ul className="space-y-1.5">
                      {p.options.map((o) => (
                        <li key={o.index} className="flex items-center gap-2">
                          <span className="w-40 shrink-0 truncate text-caption">
                            {o.label}
                          </span>
                          <Progress
                            value={total > 0 ? (o.votes / total) * 100 : 0}
                            className="h-2 flex-1"
                            aria-label={o.label}
                          />
                          <span className="w-24 shrink-0 text-right text-meta text-muted-foreground">
                            {t(o.votes === 1 ? "community.poll.votesOne" : "community.poll.votes", {
                              count: formatNumber(o.votes, lang),
                            })}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {p.status === "running" ? (
                      <div className="flex justify-end">
                        <Button
                          size="sm"
                          variant="ghost"
                          busy={busyId === p.id}
                          aria-label={t("community.actionFor", { action: t("community.poll.close"), title: p.question })}
                          onClick={async () => {
                            setBusyId(p.id);
                            await useCommunityStore.getState().closePoll(p.id);
                            setBusyId(null);
                          }}
                        >
                          {t("community.poll.close")}
                        </Button>
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ── Predictions ────────────────────────────────────────────────────── */

function PredictionsTab(): React.JSX.Element {
  const { t, lang } = useI18n();
  const { data, loading, error } = useCommunityStore((s) => s.predictions);
  const loadPredictions = useCommunityStore((s) => s.loadPredictions);
  const [title, setTitle] = React.useState("");
  const [outcomes, setOutcomes] = React.useState<DraftLine[]>(newDraftLines);
  const [resolveTarget, setResolveTarget] = React.useState<Prediction | null>(
    null,
  );
  const [cancelTarget, setCancelTarget] = React.useState<Prediction | null>(null);
  const [windowSeconds, setWindowSeconds] = React.useState<(typeof OFFICIAL_PREDICTION_SECONDS)[number]>("300");
  const [busyId, setBusyId] = React.useState<string | null>(null);
  // Nur offizielle Twitch-Vorhersagen: Für eine lokale mit Chat-Punkten gibt es keinen Weg zu tippen. Vorhandene
  // lokale bleiben in der Liste bedienbar.
  const missingScope = useMissingScope("channel:manage:predictions");
  const predictionLimits = TWITCH_PREDICTION_LIMITS;

  const create = async (): Promise<void> => {
    setBusyId("new");
    const ok = await useCommunityStore.getState().createOfficialPrediction({
      title: title.trim(),
      outcomes: outcomes.map((o) => o.value.trim()).filter(Boolean),
      windowSeconds: Number(windowSeconds),
    });
    setBusyId(null);
    if (ok) {
      setTitle("");
      setOutcomes(newDraftLines());
      toast.success(t("common.saved"));
    }
  };

  /** Mindestens zwei ausgefüllte Outcomes — für die Create-Sperre. */
  const hasMinOutcomes =
    outcomes.filter((o) => o.value.trim() !== "").length >= 2;

  const resolve = async (outcomeId: string): Promise<void> => {
    if (!resolveTarget) return;
    setBusyId(resolveTarget.id);
    const ok = await useCommunityStore
      .getState()
      .resolvePrediction(resolveTarget.id, outcomeId);
    setBusyId(null);
    if (ok) {
      setResolveTarget(null);
      toast.success(t("common.saved"));
    }
  };

  return (
    <div className="space-y-3">
      <div className="space-y-3">
        <Field>
          <FieldLabel htmlFor="pred-title">
            {t("community.prediction.title")}
          </FieldLabel>
          <Input
            id="pred-title"
            value={title}
            maxLength={predictionLimits.title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        <Field role="group" aria-labelledby="prediction-outcomes-label">
          <FieldLabel id="prediction-outcomes-label">{t("community.prediction.outcomes")}</FieldLabel>
          <div className="space-y-2">
            {outcomes.map((o, i) => (
              <div key={o.id} className="flex items-center gap-2">
                <Input
                  value={o.value}
                  maxLength={predictionLimits.outcomeTitle}
                  onChange={(e) =>
                    setOutcomes(
                      outcomes.map((x) =>
                        x.id === o.id ? { ...x, value: e.target.value } : x,
                      ),
                    )
                  }
                  aria-label={`${t("community.prediction.outcomes")} ${i + 1}`}
                />
                {outcomes.length > 2 ? (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-8 shrink-0"
                    onClick={() =>
                      setOutcomes(outcomes.filter((x) => x.id !== o.id))
                    }
                    aria-label={t("common.remove")}
                  >
                    <X aria-hidden="true" className="size-4" />
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            disabled={outcomes.length >= predictionLimits.maxOutcomes}
            onClick={() =>
              setOutcomes([...outcomes, { id: crypto.randomUUID(), value: "" }])
            }
          >
            <Plus aria-hidden="true" className="size-4" />
            {t("community.prediction.addOutcome")}
          </Button>
        </Field>
        <p className="text-caption text-muted-foreground">
          {missingScope
            ? t("community.official.scopeMissing", { scope: "channel:manage:predictions" })
            : t("community.official.predictionHint", {
                title: predictionLimits.title,
                outcome: predictionLimits.outcomeTitle,
                max: predictionLimits.maxOutcomes,
              })}
        </p>
        <Field>
          <FieldLabel>{t("community.official.window")}</FieldLabel>
          <SegmentedControl
            ariaLabel={t("community.official.window")}
            value={windowSeconds}
            onChange={setWindowSeconds}
            options={OFFICIAL_PREDICTION_SECONDS.map((sec) => ({
              value: sec,
              label: Number(sec) < 60
                ? t("community.official.seconds", { count: sec })
                : t("community.official.minutes", { count: Number(sec) / 60 }),
            }))}
          />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button
            busy={busyId === "new"}
            onClick={() => void create()}
            disabled={missingScope || !title.trim() || !hasMinOutcomes || outcomes.length > predictionLimits.maxOutcomes}
          >
            {t("community.prediction.start")}
          </Button>
        </div>
      </div>
      {error ? (
        <Alert
          variant="destructive"
          onRetry={() => void loadPredictions()}
          retryLabel={t("common.retry")}
        >
          {t("errors.loadFailed")}
        </Alert>
      ) : null}
      {data.length === 0 && !loading ? (
        <EmptyState icon={Trophy} title={t("community.prediction.empty")} />
      ) : (
        <ul className="space-y-2">
          {data.map((p: Prediction) => (
            <li key={p.id}>
              <Card>
                <CardContent className="space-y-2 p-3">
                  <div className="flex items-center gap-2">
                    <h3 className="text-label font-medium">{p.title}</h3>
                    <Badge
                      variant={p.status === "open" ? "neutral" : "outline"}
                    >
                      {t(`community.prediction.state.${p.status}`)}
                    </Badge>
                    {p.twitchId ? <Badge variant="outline">{t("community.official.badge")}</Badge> : null}
                    <span className="text-meta font-normal text-muted-foreground">
                      {formatDateTime(p.createdAtMs, lang)}
                    </span>
                  </div>
                  <ul className="space-y-1">
                    {p.outcomes.map((o) => (
                      <li
                        key={o.id}
                        className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2 py-1"
                      >
                        <span className="text-caption">
                          {o.title}
                          {p.winnerOutcomeId === o.id ? (
                            <Badge className="ml-2">
                              {t("community.prediction.winningOutcome")}
                            </Badge>
                          ) : null}
                        </span>
                        <span className="text-meta text-muted-foreground">
                          {t(o.backers === 1 ? "community.prediction.participantsOne" : "community.prediction.participants", {
                            count: formatNumber(o.backers, lang),
                          })}{" "}
                          · {formatNumber(o.points, lang)}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {p.status === "open" || p.status === "locked" ? (
                    <div className="flex flex-wrap justify-end gap-2">
                      {/* Auflösen aus "open" UND "locked": lokal gibt es keinen Pflicht-Lock. */}
                      {p.status === "open" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          busy={busyId === `lock:${p.id}`}
                          aria-label={t("community.actionFor", { action: t("community.prediction.lock"), title: p.title })}
                          onClick={async () => {
                            setBusyId(`lock:${p.id}`);
                            await useCommunityStore.getState().lockPrediction(p.id);
                            setBusyId(null);
                          }}
                        >
                          {t("community.prediction.lock")}
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={t("community.actionFor", { action: t("community.prediction.resolve"), title: p.title })}
                        onClick={() => setResolveTarget(p)}
                      >
                        {t("community.prediction.resolve")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t("community.actionFor", { action: t("community.prediction.cancel"), title: p.title })}
                        onClick={() => setCancelTarget(p)}
                      >
                        {t("community.prediction.cancel")}
                      </Button>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={cancelTarget !== null}
        onOpenChange={(o) => {
          if (!o) setCancelTarget(null);
        }}
        title={t("community.prediction.cancelConfirm", { title: cancelTarget?.title ?? "" })}
        description={t(cancelTarget?.twitchId ? "community.prediction.cancelBodyOfficial" : "community.prediction.cancelBody")}
        confirmLabel={t("community.prediction.cancelAction")}
        cancelLabel={t("common.back")}
        variant="destructive"
        onConfirm={async () => {
          if (!cancelTarget) return;
          const ok = await useCommunityStore.getState().cancelPrediction(cancelTarget.id);
          if (ok) setCancelTarget(null);
        }}
      />

      {/* Auflösungs-Dialog */}
      <Dialog
        open={resolveTarget !== null}
        onOpenChange={(o) => !o && setResolveTarget(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("community.prediction.resolve")}</DialogTitle>
            <DialogDescription>{resolveTarget?.title}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            {resolveTarget?.outcomes.map((o) => (
              <Button
                key={o.id}
                variant="outline"
                className="w-full justify-start"
                busy={busyId === resolveTarget?.id}
                onClick={() => void resolve(o.id)}
              >
                {o.title}
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ── Loyalty ────────────────────────────────────────────────────────── */

function LoyaltyTab(): React.JSX.Element {
  const { t, lang } = useI18n();
  const { data, loading, error } = useCommunityStore((s) => s.loyalty);
  const loadLoyalty = useCommunityStore((s) => s.loadLoyalty);
  useRefresh(true, loadLoyalty, 5_000);
  const [config, setConfig] = React.useState<{
    enabled: boolean;
    pointsPerMessage: number;
  } | null>(null);
  const [shopItems, setShopItems] = React.useState<LoyaltyShopItem[]>([]);
  const [shopCode, setShopCode] = React.useState("");
  const [shopTitle, setShopTitle] = React.useState("");
  const [shopCost, setShopCost] = React.useState("100");
  const [adjustTarget, setAdjustTarget] = React.useState<LoyaltyAccount | null>(
    null,
  );
  const [deleteShopTarget, setDeleteShopTarget] =
    React.useState<LoyaltyShopItem | null>(null);
  const [delta, setDelta] = React.useState("0");
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const savedPpmRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    loyaltyService
      .getConfig()
      .then((c) => {
        setConfig(c);
        savedPpmRef.current = c ? c.pointsPerMessage : null;
      })
      .catch(() => setConfig(null));
    loyaltyService
      .listShopItems()
      .then(setShopItems)
      .catch(() => setShopItems([]));
  }, []);

  const persistShop = async (next: LoyaltyShopItem[]): Promise<boolean> => {
    setBusy(true);
    const ok = await loyaltyService.saveShopItems(next);
    setBusy(false);
    if (ok) {
      setShopItems(next);
      toast.success(t("common.saved"));
      return true;
    }
    toast.error(t("errors.saveFailed"));
    return false;
  };

  const addShopItem = async (): Promise<void> => {
    const code = shopCode.trim().replace(/^!+/, "").toLowerCase();
    const title = shopTitle.trim();
    const cost = Math.trunc(Number(shopCost));
    if (!code || !title || !Number.isFinite(cost) || cost <= 0) return;
    if (shopItems.some((i) => i.code === code)) return;
    const ok = await persistShop([
      ...shopItems,
      { id: crypto.randomUUID(), code, title, cost, enabled: true },
    ]);
    if (ok) {
      setShopCode("");
      setShopTitle("");
      setShopCost("100");
    }
  };

  const saveConfig = async (
    patch: Partial<{ enabled: boolean; pointsPerMessage: number }>,
  ): Promise<void> => {
    if (!config) return;
    const next = { ...config, ...patch };
    const isEnabledPatch = patch.enabled !== undefined;
    if (!isEnabledPatch && savedPpmRef.current === next.pointsPerMessage)
      return;
    setBusy(true);
    const ok = await loyaltyService.saveConfig(next);
    setBusy(false);
    if (ok) {
      setConfig(next);
      savedPpmRef.current = next.pointsPerMessage;
      toast.success(t("common.saved"));
    } else {
      toast.error(t("errors.saveFailed"));
    }
  };

  const adjust = async (): Promise<void> => {
    if (!adjustTarget) return;
    setBusy(true);
    const ok = await useCommunityStore
      .getState()
      .adjustLoyalty(
        adjustTarget.userId,
        Number(delta),
        reason.trim() || t("community.loyalty.adjust"),
      );
    setBusy(false);
    if (ok) {
      setAdjustTarget(null);
      setDelta("0");
      setReason("");
      toast.success(t("common.saved"));
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>{t("community.loyalty.title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-caption text-muted-foreground">
            {t("community.loyalty.note")}
          </p>
          {config ? (
            <>
              <div className="flex items-center justify-between">
                <FieldLabel htmlFor="loy-enabled" className="cursor-pointer">
                  {t("community.loyalty.enabled")}
                </FieldLabel>
                <Switch
                  id="loy-enabled"
                  checked={config.enabled}
                  disabled={busy}
                  onCheckedChange={(v) => void saveConfig({ enabled: v })}
                />
              </div>
              <Field className="max-w-xs">
                <FieldLabel htmlFor="loy-ppm">
                  {t("community.loyalty.pointsPerMessage")}
                </FieldLabel>
                <NumberInput
                  id="loy-ppm"
                  min={0}
                  value={config.pointsPerMessage}
                  onValueChange={(value) => setConfig({ ...config, pointsPerMessage: Math.max(0, value) })}
                  onBlur={() => void saveConfig({})}
                />
              </Field>
            </>
          ) : (
            <p className="text-caption text-destructive-text">
              {t("errors.loadFailed")}
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("community.loyalty.shop.title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-caption text-muted-foreground">
            {t("community.loyalty.shop.hint")}
          </p>
          <div className="grid gap-2 sm:grid-cols-[140px_1fr_110px_auto] sm:items-end">
            <Field>
              <FieldLabel htmlFor="shop-code">
                {t("community.loyalty.shop.code")}
              </FieldLabel>
              <Input
                id="shop-code"
                value={shopCode}
                onChange={(e) => setShopCode(e.target.value)}
                placeholder="hydrate"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="shop-title">
                {t("community.loyalty.shop.itemTitle")}
              </FieldLabel>
              <Input
                id="shop-title"
                value={shopTitle}
                onChange={(e) => setShopTitle(e.target.value)}
                placeholder="Wasser trinken"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="shop-cost">
                {t("community.loyalty.shop.cost")}
              </FieldLabel>
              <Input
                id="shop-cost"
                type="number"
                min={1}
                value={shopCost}
                onChange={(e) => setShopCost(e.target.value)}
              />
            </Field>
            <Button
              size="sm"
              busy={busy}
              disabled={
                !shopCode.trim() || !shopTitle.trim() || Number(shopCost) <= 0
              }
              onClick={() => void addShopItem()}
            >
              <Plus aria-hidden="true" className="size-4" />
              {t("common.add")}
            </Button>
          </div>
          {shopItems.length === 0 ? (
            <EmptyState
              icon={Gift}
              title={t("community.loyalty.shop.empty")}
              compact
            />
          ) : (
            <ul className="divide-y divide-border">
              {shopItems.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Switch
                      checked={item.enabled}
                      disabled={busy}
                      onCheckedChange={(v) =>
                        void persistShop(
                          shopItems.map((x) =>
                            x.id === item.id ? { ...x, enabled: v } : x,
                          ),
                        )
                      }
                      aria-label={item.title}
                    />
                    <code className="rounded bg-muted px-1.5 py-0.5 text-meta text-tech">
                      !redeem {item.code}
                    </code>
                    <span className="truncate text-caption font-medium">
                      {item.title}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-meta text-tech text-muted-foreground">
                      {formatNumber(item.cost, lang)} pts
                    </span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 text-destructive-text"
                      disabled={busy}
                      onClick={() => setDeleteShopTarget(item)}
                      aria-label={t("common.delete")}
                    >
                      <Trash2 aria-hidden="true" className="size-4" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <ConfirmDialog
            open={deleteShopTarget !== null}
            onOpenChange={(o) => {
              if (!o) setDeleteShopTarget(null);
            }}
            title={t("community.loyalty.shop.deleteConfirm", {
              title: deleteShopTarget?.title ?? "",
            })}
            description={t("common.deleteConfirmBody")}
            confirmLabel={t("common.delete")}
            cancelLabel={t("common.cancel")}
            variant="destructive"
            busy={busy}
            onConfirm={async () => {
              if (!deleteShopTarget) return;
              const ok = await persistShop(
                shopItems.filter((x) => x.id !== deleteShopTarget.id),
              );
              if (ok) setDeleteShopTarget(null);
            }}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            {t(data.length === 1 ? "community.loyalty.accountsOne" : "community.loyalty.accounts", {
              count: formatNumber(data.length, lang),
            })}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {error ? (
            <Alert
              variant="destructive"
              onRetry={() => void loadLoyalty()}
              retryLabel={t("common.retry")}
            >
              {t("errors.loadFailed")}
            </Alert>
          ) : null}
          {data.length === 0 && !loading ? (
            <EmptyState
              icon={Trophy}
              title={t("community.loyalty.empty")}
              compact
            />
          ) : (
            <ul className="divide-y divide-border">
              {data.map((a) => (
                <li
                  key={a.userId}
                  className="flex items-center justify-between gap-2 py-2"
                >
                  <p className="min-w-0 flex-1 truncate text-caption font-medium">
                    {a.displayName || a.userId}
                  </p>
                  <span className="text-label font-semibold text-tech">
                    {formatNumber(a.points, lang)}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setAdjustTarget(a)}
                  >
                    {t("community.loyalty.adjust")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={adjustTarget !== null}
        onOpenChange={(o) => !o && setAdjustTarget(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("community.loyalty.adjust")}</DialogTitle>
            <DialogDescription>{adjustTarget?.displayName}</DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="loy-delta">
              {t("community.loyalty.adjustDelta")}
            </FieldLabel>
            <Input
              id="loy-delta"
              type="number"
              value={delta}
              onChange={(e) => setDelta(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="loy-reason">
              {t("community.loyalty.adjustReason")}
            </FieldLabel>
            <Input
              id="loy-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAdjustTarget(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              busy={busy}
              onClick={() => void adjust()}
              disabled={Number(delta) === 0}
            >
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ── Ziele & Subathon ──────────────────────────────────────────────── */

function GoalsSubathonTab(): React.JSX.Element {
  const { t, lang } = useI18n();
  const [goals, setGoals] = React.useState<GoalItem[]>([]);
  const [subathon, setSubathon] = React.useState<SubathonState>({
    label: "Subathon",
    endsAtMs: null,
  });
  const [label, setLabel] = React.useState("");
  const [current, setCurrent] = React.useState("0");
  const [target, setTarget] = React.useState("50");
  const [subathonMinutes, setSubathonMinutes] = React.useState("60");
  const [subathonLabel, setSubathonLabel] = React.useState("Subathon");
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const [busy, setBusy] = React.useState(false);
  const [deleteGoalTarget, setDeleteGoalTarget] =
    React.useState<GoalItem | null>(null);
  const [resetSubathonOpen, setResetSubathonOpen] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    const load = (first: boolean): void => {
      void Promise.all([goalsService.listGoals(), goalsService.getSubathon()])
        .then(([g, s]) => {
          if (cancelled) return;
          setGoals(g);
          setSubathon(s);
          // Nur beim Öffnen: Eine Eingabe im Namensfeld darf kein Ereignis überschreiben.
          if (first) setSubathonLabel(s.label);
        })
        .catch(() => undefined);
    };
    load(true);
    // Follows, Subs und Bits während der Anzeige nachziehen.
    const unsubscribe = goalsService.onChange(() => load(false));
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      cancelled = true;
      unsubscribe();
      clearInterval(timer);
    };
  }, []);

  const changeGoals = async (
    change: (stored: GoalItem[]) => GoalItem[],
  ): Promise<void> => {
    setBusy(true);
    const next = await goalsService.updateGoals(change);
    setBusy(false);
    if (next) {
      setGoals(next);
      toast.success(t("common.saved"));
    } else {
      toast.error(t("errors.saveFailed"));
    }
  };

  const addGoal = async (): Promise<void> => {
    const cleanLabel = label.trim();
    const curVal = Math.max(0, Number(current) || 0);
    const targetVal = Number(target);
    if (!cleanLabel || !Number.isFinite(targetVal) || targetVal <= 0) return;
    const added: GoalItem = {
      id: crypto.randomUUID(),
      label: cleanLabel,
      current: curVal,
      target: targetVal,
    };
    await changeGoals((stored) => [...stored, added]);
    setLabel("");
    setCurrent("0");
  };

  const changeSubathon = async (
    change: (stored: SubathonState) => SubathonState,
  ): Promise<void> => {
    setBusy(true);
    const next = await goalsService.updateSubathon(change);
    setBusy(false);
    if (next) {
      setSubathon(next);
      toast.success(t("common.saved"));
    } else {
      toast.error(t("errors.saveFailed"));
    }
  };

  const startOrExtendSubathon = async (addMinutes: number): Promise<void> => {
    await changeSubathon((stored) => {
      const base =
        stored.endsAtMs && stored.endsAtMs > Date.now()
          ? stored.endsAtMs
          : Date.now();
      return {
        ...stored,
        label: subathonLabel.trim() || "Subathon",
        endsAtMs: base + Math.max(1, Math.trunc(addMinutes)) * 60_000,
      };
    });
  };

  const remainingMs =
    subathon.endsAtMs !== null ? Math.max(0, subathon.endsAtMs - nowMs) : 0;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Star aria-hidden="true" className="size-4" />
            {t("community.goals.title")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-caption text-muted-foreground">
            {t("community.goals.manualNote")}
          </p>
          <div className="grid gap-2 sm:grid-cols-[1fr_110px_110px_auto] sm:items-end">
            <Field>
              <FieldLabel htmlFor="goal-label">
                {t("community.goals.label")}
              </FieldLabel>
              <Input
                id="goal-label"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={t("community.goals.labelPlaceholder")}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="goal-current">
                {t("community.goals.current")}
              </FieldLabel>
              <Input
                id="goal-current"
                type="number"
                min={0}
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="goal-target">
                {t("community.goals.target")}
              </FieldLabel>
              <Input
                id="goal-target"
                type="number"
                min={1}
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              />
            </Field>
            <Button
              size="sm"
              busy={busy}
              disabled={
                !label.trim() || Number(target) <= 0 || goals.length >= 10
              }
              onClick={() => void addGoal()}
            >
              <Plus aria-hidden="true" className="size-4" />
              {t("common.add")}
            </Button>
          </div>
          {goals.length === 0 ? (
            <EmptyState
              icon={Star}
              title={t("dashboard.goals.empty")}
              compact
            />
          ) : (
            <ul className="space-y-2">
              {goals.map((g) => {
                const pct = Math.min(
                  100,
                  Math.max(0, Math.round((g.current / g.target) * 100)),
                );
                return (
                  <li
                    key={g.id}
                    className="space-y-1.5 rounded-2xl border border-border p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-label font-medium">{g.label}</span>
                      <div className="flex items-center gap-1.5">
                        <span className="text-meta text-tech text-muted-foreground">
                          {g.current} / {g.target} ({pct}%)
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy || g.current <= 0}
                          onClick={() =>
                            void changeGoals((stored) =>
                              stored.map((x) =>
                                x.id === g.id
                                  ? {
                                      ...x,
                                      current: Math.max(0, x.current - 1),
                                    }
                                  : x,
                              ),
                            )
                          }
                        >
                          -1
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            void changeGoals((stored) =>
                              stored.map((x) =>
                                x.id === g.id
                                  ? { ...x, current: x.current + 1 }
                                  : x,
                              ),
                            )
                          }
                        >
                          +1
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-8 text-destructive-text"
                          disabled={busy}
                          onClick={() => setDeleteGoalTarget(g)}
                          aria-label={t("common.delete")}
                        >
                          <Trash2 aria-hidden="true" className="size-4" />
                        </Button>
                      </div>
                    </div>
                    <Progress value={pct} />
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Timer aria-hidden="true" className="size-4" />
            {t("community.goals.subathonTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-muted/30 p-3">
            <span className="text-label font-medium">{subathon.label}</span>
            <span className="text-section-title font-semibold text-tech">
              {subathon.endsAtMs === null
                ? t("community.goals.subathonIdle")
                : remainingMs > 0
                  ? formatDuration(remainingMs, lang)
                  : t("community.goals.subathonEnded")}
            </span>
          </div>
          <div className="grid gap-2 sm:grid-cols-[1fr_140px_auto_auto_auto] sm:items-end">
            <Field>
              <FieldLabel htmlFor="subathon-label">
                {t("community.goals.label")}
              </FieldLabel>
              <Input
                id="subathon-label"
                value={subathonLabel}
                onChange={(e) => setSubathonLabel(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="subathon-mins">
                {t("common.minutes")}
              </FieldLabel>
              <Input
                id="subathon-mins"
                type="number"
                min={1}
                value={subathonMinutes}
                onChange={(e) => setSubathonMinutes(e.target.value)}
              />
            </Field>
            <Button
              size="sm"
              busy={busy}
              onClick={() =>
                void startOrExtendSubathon(Number(subathonMinutes) || 60)
              }
            >
              {subathon.endsAtMs !== null && remainingMs > 0
                ? t("community.goals.subathonExtend")
                : t("community.goals.subathonStart")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              busy={busy}
              onClick={() => void startOrExtendSubathon(5)}
            >
              +5m
            </Button>
            <Button
              size="sm"
              variant="ghost"
              busy={busy}
              disabled={subathon.endsAtMs === null}
              onClick={() => setResetSubathonOpen(true)}
            >
              {t("community.goals.subathonReset")}
            </Button>
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={deleteGoalTarget !== null}
        onOpenChange={(o) => {
          if (!o) setDeleteGoalTarget(null);
        }}
        title={t("community.goals.deleteConfirm", {
          label: deleteGoalTarget?.label ?? "",
        })}
        description={t("common.deleteConfirmBody")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        variant="destructive"
        busy={busy}
        onConfirm={async () => {
          if (!deleteGoalTarget) return;
          const { id } = deleteGoalTarget;
          await changeGoals((stored) => stored.filter((x) => x.id !== id));
          setDeleteGoalTarget(null);
        }}
      />

      <ConfirmDialog
        open={resetSubathonOpen}
        onOpenChange={setResetSubathonOpen}
        title={t("community.goals.subathonResetConfirm")}
        description={t("community.goals.subathonResetConfirmDesc")}
        confirmLabel={t("community.goals.subathonReset")}
        cancelLabel={t("common.cancel")}
        variant="destructive"
        busy={busy}
        onConfirm={async () => {
          await changeSubathon((stored) => ({
            ...stored,
            label: subathonLabel.trim() || "Subathon",
            endsAtMs: null,
          }));
          setResetSubathonOpen(false);
        }}
      />
    </div>
  );
}

/* ── Recap ──────────────────────────────────────────────────────────── */

function RecapTab(): React.JSX.Element {
  const { t, lang } = useI18n();
  const { data, loading, error } = useCommunityStore((s) => s.recap);
  const loadRecap = useCommunityStore((s) => s.loadRecap);
  const [busy, setBusy] = React.useState(false);
  const [confirmFinalizeOpen, setConfirmFinalizeOpen] = React.useState(false);

  const finalize = async (): Promise<void> => {
    setBusy(true);
    try {
      await recapService.finalize();
      await loadRecap();
      toast.success(t("community.recap.finalized"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.generic"));
    } finally {
      setBusy(false);
    }
  };

  const exportJson = (): void => {
    if (!data) return;
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `cactus-recap-${new Date(data.startedAtMs).toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle>{t("community.recap.title")}</CardTitle>
        {data ? (
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={exportJson}>
              <Download aria-hidden="true" className="size-4" />
              {t("community.recap.export")}
            </Button>
            {!data.endedAtMs ? (
              <Button
                size="sm"
                busy={busy}
                onClick={() => setConfirmFinalizeOpen(true)}
              >
                {t("community.recap.finalize")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </CardHeader>
      <ConfirmDialog
        open={confirmFinalizeOpen}
        onOpenChange={setConfirmFinalizeOpen}
        title={t("community.recap.finalizeConfirm")}
        description={t("community.recap.finalizeConfirmDesc")}
        confirmLabel={t("community.recap.finalize")}
        cancelLabel={t("common.cancel")}
        busy={busy}
        onConfirm={async () => {
          await finalize();
          setConfirmFinalizeOpen(false);
        }}
      />
      <CardContent className="space-y-3">
        {error ? (
          // §16: Lesefehler nie als leeren Recap ausgeben.
          <Alert
            variant="destructive"
            onRetry={() => void loadRecap()}
            retryLabel={t("common.retry")}
          >
            {t("errors.loadFailed")}: <span className="break-ids">{error}</span>
          </Alert>
        ) : loading && !data ? (
          <p className="text-caption text-muted-foreground">
            {t("common.loading")}
          </p>
        ) : !data ? (
          <EmptyState icon={Gift} title={t("community.recap.empty")} compact />
        ) : (
          <>
            <p className="text-caption text-muted-foreground">
              {t("community.recap.startedAt", {
                time: formatDateTime(data.startedAtMs, lang),
              })}
              {data.endedAtMs
                ? ` · ${t("community.recap.endedAt", { time: formatDateTime(data.endedAtMs, lang) })}`
                : ` · ${t("community.recap.running")}`}
              {" · "}
              {t(data.events.length === 1 ? "community.recap.eventsOne" : "community.recap.events", {
                count: formatNumber(data.events.length, lang),
              })}
            </p>
            <ul className="max-h-96 space-y-1 overflow-y-auto pr-1">
              {data.events.map((e: SessionRecapEvent, i: number) => (
                <li
                  key={i}
                  className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-caption odd:bg-muted/30"
                >
                  <span>{recapEventLabel(e, t)}</span>
                  <span className="shrink-0 text-meta text-tech">
                    {formatDateTime(e.atMs, lang)}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Recap-Ereignis → verständlicher Text (alle 13 Kinds, ohne Lücken). */
/** Twitch nennt Abo-Stufen "1000", "2000", "3000". */
function tierLabel(tier: string, t: (key: string, vars?: Record<string, string | number>) => string): string {
  return /^[123]000$/.test(tier) ? t("community.recap.tier", { tier: Number(tier) / 1000 }) : tier;
}

function recapEventLabel(
  e: SessionRecapEvent,
  t: (key: string, vars?: Record<string, string | number>) => string,
): string {
  switch (e.kind) {
    case "follow":
      return `${t("community.recap.kinds.follow")}: ${e.displayName}`;
    case "sub":
      return `${t("community.recap.kinds.sub")}: ${e.displayName}${e.tier ? ` (${tierLabel(e.tier, t)})` : ""}`;
    case "resub":
      return `${t("community.recap.kinds.resub")}: ${e.displayName}${e.months ? ` ×${e.months}` : ""}`;
    case "giftsub":
      return `${t("community.recap.kinds.giftsub", { count: e.count })}: ${e.displayName}`;
    case "raid":
      return `${t("community.recap.kinds.raid", { viewers: e.viewers })}: ${e.displayName}`;
    case "bits":
      return `${t("community.recap.kinds.bits", { amount: e.amount })}: ${e.displayName}`;
    case "reward-redemption":
      return `${t("community.recap.kinds.reward-redemption")}: ${e.rewardTitle}`;
    case "command-run":
      return t("community.recap.kinds.command-run", {
        commandName: e.commandName,
      });
    case "tts-spoken":
      return `${t("community.recap.kinds.tts-spoken")} (${e.textLength})`;
    case "song-played":
      return `${t("community.recap.kinds.song-played")}: ${e.title}`;
    case "poll-created":
      return t("community.recap.kinds.poll-created");
    case "giveaway-drawn":
      return t("community.recap.kinds.giveaway-drawn");
    case "mod-action":
      return `${t("community.recap.kinds.mod-action")}: ${["timeout", "delete", "ban"].includes(e.action) ? t(`moderation.actions.${e.action}`) : e.action} (${e.success ? "✓" : "✗"})`;
  }
}
