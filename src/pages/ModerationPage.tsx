/**
 * ModerationPage (§12): Regeln (Kappung, Links, Wortlisten), Testlauf, Verlauf.
 * - Lokale Auswertung über @cactus/core ist eine EMPFEHLUNG; der Verlauf zeigt
 *   ehrlich, ob die Provider-Aktion erfolgreich war (§12).
 * - Regeln liegen als JSON unter settings["moderation.rules"]; Save-Fehler
 *   behalten den lokalen Entwurf (§06).
 * - Der Test-Tab ist als Test gekennzeichnet und führt KEINE echten Aktionen aus.
 */

import * as React from "react";
import {
  FlaskConical,
  Plus,
  ScrollText,
  ShieldCheck,
  Trash2,
  Pencil,
} from "lucide-react";
import type {
  BotProtectionConfig,
  ChatRole,
  ModActionKind,
  ModRule,
  ModRuleKind,
  ModViolation,
} from "@cactus/contracts";
import { formatDateTime } from "@cactus/core";
import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { BotProtectionFields } from "@/components/moderation/bot-protection-fields";
import { AutoModSettings } from "@/components/moderation/automod-settings";
import { EscalationCard } from "@/components/moderation/escalation-card";
import { FilterModules } from "@/components/moderation/filter-modules";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { moderationService, type ModLogEntry } from "@/services/moderation";

const FALLBACK_BOT_PROTECTION: BotProtectionConfig = {
  enabled: false,
  windowSeconds: 15,
  minUniqueUsers: 4,
  action: "timeout",
  timeoutSeconds: 600,
};
import { invalidateRulesCache } from "@/services/moderation/gate";
import { TwitchLivePanel } from "@/components/moderation/twitch-live-panel";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useTwitchModerationStore } from "@/stores/useTwitchModerationStore";
import { useRegisterDirty } from "@/stores/useUnsavedStore";

const KINDS: ModRuleKind[] = ["caps", "links", "blacklist", "whitelist", "repeat", "emotes", "symbols", "length"];
const ACTIONS: ModActionKind[] = ["delete", "timeout", "ban"];
const ROLES: ChatRole[] = [
  "everyone",
  "subscriber",
  "vip",
  "moderator",
  "broadcaster",
];

type RuleDraft = Omit<ModRule, "id">;

/**
 * Zahlen-Input für Regel-Parameter (Befund 11.11.): `Number("")` ist 0 — ein
 * kurz geleertes Feld speicherte `maxCapsPercent: 0`, und die Regel traf damit
 * JEDEN Beitrag mit auch nur einem Großbuchstaben. Leer/NaN behält den
 * Altwert, sonst wird auf den erlaubten Bereich geklemmt.
 */
function clampNumberInput(
  raw: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const trimmed = raw.trim();
  if (trimmed === "") return fallback;
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function defaultParams(kind: ModRuleKind): ModRule["params"] {
  switch (kind) {
    case "caps":
      return { maxCapsPercent: 70, maxConsecutiveCaps: 15, minTextLength: 20 };
    case "links":
      return { allowList: [], blockList: [], blockAllLinks: true };
    case "blacklist":
    case "whitelist":
      return { terms: [] };
    case "repeat":
      return { maxRepeats: 3, windowSeconds: 30 };
    case "emotes":
      return { maxEmotes: 10 };
    case "symbols":
      return { maxSymbolPercent: 50, minTextLength: 10 };
    case "length":
      return { maxLength: 300 };
  }
}

interface ParamField {
  key: string;
  min: number;
  max: number;
}

/** Reine Zahlen-Regeln: ein Eingabefeld je Parameter, Beschriftung `moderation.fields.<key>`. */
const NUMBER_FIELDS: Partial<Record<ModRuleKind, readonly ParamField[]>> = {
  repeat: [
    { key: "maxRepeats", min: 2, max: 20 },
    { key: "windowSeconds", min: 5, max: 600 },
  ],
  emotes: [{ key: "maxEmotes", min: 1, max: 100 }],
  symbols: [
    { key: "maxSymbolPercent", min: 10, max: 100 },
    { key: "minTextLength", min: 0, max: 500 },
  ],
  length: [{ key: "maxLength", min: 10, max: 500 }],
};

/** Wie bei den Caps-Feldern: Rohtext bis zum Verlassen des Felds, dann klemmen (Befund 11.11.). */
function NumberParamFields({
  kind,
  fields,
  params,
  onChange,
}: {
  kind: ModRuleKind;
  fields: readonly ParamField[];
  params: Record<string, number>;
  onChange: (patch: Record<string, number>) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [raw, setRaw] = React.useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.key, String(params[f.key] ?? f.min)])),
  );
  return (
    <div className="space-y-2">
      <p className="text-caption text-muted-foreground">{t(`moderation.kindHints.${kind}`)}</p>
      <div className="grid grid-cols-2 gap-3">
        {fields.map((f) => (
          <Field key={f.key}>
            <FieldLabel htmlFor={`param-${f.key}`}>{t(`moderation.fields.${f.key}`)}</FieldLabel>
            <Input
              id={`param-${f.key}`}
              type="number"
              min={f.min}
              max={f.max}
              value={raw[f.key] ?? ""}
              onChange={(e) => setRaw((prev) => ({ ...prev, [f.key]: e.target.value }))}
              onBlur={() => {
                const clamped = clampNumberInput(raw[f.key] ?? "", params[f.key] ?? f.min, f.min, f.max);
                setRaw((prev) => ({ ...prev, [f.key]: String(clamped) }));
                onChange({ [f.key]: clamped });
              }}
            />
          </Field>
        ))}
      </div>
    </div>
  );
}

function newRuleDraft(kind: ModRuleKind = "caps"): RuleDraft {
  return { kind, enabled: true, params: defaultParams(kind), action: "delete" };
}

export default function ModerationPage(): React.JSX.Element {
  const { t, lang } = useI18n();

  const [rules, setRules] = React.useState<ModRule[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [log, setLog] = React.useState<ModLogEntry[]>([]);

  const [editorOpen, setEditorOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<ModRule | null>(null);
  const [draft, setDraft] = React.useState<RuleDraft>(newRuleDraft);
  const [saving, setSaving] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<ModRule | null>(null);
  /** Busy-Sperre der Löschbestätigung (Befund 11.11.) — Muster wie `saving`. */
  const [deleting, setDeleting] = React.useState(false);
  const [botProtection, setBotProtection] = React.useState<BotProtectionConfig>(
    { ...FALLBACK_BOT_PROTECTION },
  );
  const [savedBotProtection, setSavedBotProtection] =
    React.useState<BotProtectionConfig>({ ...FALLBACK_BOT_PROTECTION });
  const [savingBot, setSavingBot] = React.useState(false);

  const botProtectionDirty = React.useMemo(
    () => JSON.stringify(botProtection) !== JSON.stringify(savedBotProtection),
    [botProtection, savedBotProtection],
  );

  const reload = React.useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [r, l, bp] = await Promise.all([
        moderationService.loadRules(),
        moderationService.listLog(),
        typeof moderationService.loadBotProtection === "function"
          ? moderationService
              .loadBotProtection()
              .catch(() => ({ ...FALLBACK_BOT_PROTECTION }))
          : Promise.resolve({ ...FALLBACK_BOT_PROTECTION }),
      ]);
      setRules(r);
      setLog(l);
      setBotProtection(bp);
      setSavedBotProtection(bp);
    } catch (err) {
      // §06: Lesefehler anzeigen, Bestand nicht leeren.
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const saveBot = async (): Promise<boolean> => {
    if (typeof moderationService.saveBotProtection !== "function") return true;
    setSavingBot(true);
    const ok = await moderationService.saveBotProtection(botProtection);
    setSavingBot(false);
    if (ok) {
      invalidateRulesCache();
      setSavedBotProtection(botProtection);
      toast.success(t("common.saved"));
    } else {
      toast.error(t("errors.saveFailed"));
    }
    return ok;
  };

  useRegisterDirty("moderation.botProtection", botProtectionDirty, {
    onSave: saveBot,
    onReset: () => setBotProtection(savedBotProtection),
  });

  const twitchConnected = useConnectionStore((state) => state.twitch.api.state === "connected");
  React.useEffect(() => {
    void reload();
  }, [reload]);
  React.useEffect(() => {
    if (twitchConnected) void useTwitchModerationStore.getState().refreshLiveState();
  }, [twitchConnected]);

  const persist = async (next: ModRule[], includeBot = false): Promise<boolean> => {
    setSaving(true);
    const ok = includeBot
      ? await moderationService.saveRules(next, botProtection)
      : await moderationService.saveRules(next);
    setSaving(false);
    if (ok) {
      setRules(next);
      if (includeBot) setSavedBotProtection(botProtection);
      // Die Chat-Laufzeit cacht die Regeln 10 s (use-commands.getRulesCached).
      // Ohne diesen Aufruf wirkte eine gespeicherte Regel bis zu 10 Sekunden
      // nicht — und ein vorheriger Lesefehler blieb als Negativ-Cache stehen.
      invalidateRulesCache();
      return true;
    }
    toast.error(t("errors.saveFailed"));
    return false;
  };

  const saveRule = async (): Promise<void> => {
    const next = editing
      ? rules.map((r) => (r.id === editing.id ? { ...editing, ...draft } : r))
      : [...rules, { ...draft, id: crypto.randomUUID() }];
    if (await persist(next)) {
      setEditorOpen(false);
      toast.success(t("moderation.saved"));
    }
  };

  const toggleRule = (rule: ModRule, enabled: boolean): void => {
    void persist(rules.map((r) => (r.id === rule.id ? { ...r, enabled } : r)));
  };

  const applyDefaultPresets = async (): Promise<void> => {
    const existingKinds = new Set(rules.map((r) => r.kind));
    const additions: ModRule[] = [];
    if (!existingKinds.has("links")) {
      additions.push({ ...newRuleDraft("links"), id: crypto.randomUUID() });
    }
    if (!existingKinds.has("caps")) {
      additions.push({ ...newRuleDraft("caps"), id: crypto.randomUUID() });
    }
    if (additions.length === 0) {
      toast.info(t("moderation.presets.alreadyPresent"));
      return;
    }
    if (await persist([...rules, ...additions])) {
      toast.success(
        t("moderation.presets.applied", { count: additions.length }),
      );
    }
  };

  const removeRule = async (): Promise<void> => {
    // Ohne Sperre löste ein Doppelklick zwei parallele saveRules-Aufrufe aus
    // (Befund 11.11.); der zweite schrieb dieselbe gefilterte Liste erneut.
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      if (await persist(rules.filter((r) => r.id !== deleteTarget.id))) {
        toast.success(t("moderation.deleted"));
        setDeleteTarget(null);
      }
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <PageHeader
        title={t("moderation.title")}
        subtitle={t("moderation.subtitle")}
      />

      {loadError ? (
        <Alert
          variant="destructive"
          onRetry={() => void reload()}
          retryLabel={t("common.retry")}
        >
          {t("errors.loadFailed")}:{" "}
          <span className="break-ids">{loadError}</span>
        </Alert>
      ) : null}

      <div className="mt-4 space-y-5">
        {/* Zwei unabhängige Spalten statt Zeilen: so entstehen keine großen Lücken neben kürzeren Karten. */}
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-5">
          <FilterModules
            rules={rules}
            saving={saving || savingBot}
            extraDirty={botProtectionDirty}
            onSave={async (next) => {
              const ok = await persist(next, botProtectionDirty);
              if (ok) toast.success(t("moderation.saved"));
              return ok;
            }}
            extra={
              // Wie die drei Module darüber: Titel, Beschreibung und Schalter in einer Karte, darunter die Felder.
              <div className="flex flex-col gap-3 rounded-xl border border-border bg-background p-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="flex items-center gap-2 font-display text-[length:14px] font-semibold">
                      <span>{t("moderation.botProtection.title")}</span>
                      {botProtectionDirty ? (
                        <Badge variant="warning">{t("common.unsaved")}</Badge>
                      ) : null}
                    </h3>
                    <p className="text-caption text-muted-foreground">
                      {t("moderation.botProtection.hint")}
                    </p>
                  </div>
                  <Switch
                    id="bot-protection-enabled"
                    checked={botProtection.enabled}
                    disabled={saving || savingBot}
                    onCheckedChange={(v) =>
                      setBotProtection((prev) => ({ ...prev, enabled: v }))
                    }
                    aria-label={t("moderation.botProtection.enabled")}
                  />
                </div>
                <BotProtectionFields config={botProtection} onChange={setBotProtection}
                  disabled={saving || savingBot || !botProtection.enabled} />
              </div>
            }
          />
          <EscalationCard />
          <CollapsibleSection
            id="mod-rules"
            tint="gelb"
            title={t("moderation.rulesTitle")}
            subtitle={t("moderation.rulesSubtitle")}
          >
            <div className="mb-3 flex flex-wrap gap-2.5">
              <Button
                variant="outline"
                disabled={saving}
                onClick={() => void applyDefaultPresets()}
              >
                <ShieldCheck aria-hidden="true" className="size-4" />
                {t("moderation.presets.apply")}
              </Button>
              <Button
                onClick={() => {
                  setEditing(null);
                  setDraft(newRuleDraft());
                  setEditorOpen(true);
                }}
              >
                <Plus aria-hidden="true" className="size-4" />
                {t("moderation.rule.new")}
              </Button>
            </div>
            {rules.length === 0 && !loading ? (
              <EmptyState
                icon={ShieldCheck}
                title={t("moderation.empty.title")}
                description={t("moderation.empty.body")}
                action={
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={saving}
                    onClick={() => void applyDefaultPresets()}
                  >
                    <ShieldCheck aria-hidden="true" className="size-4" />
                    {t("moderation.presets.apply")}
                  </Button>
                }
              />
            ) : (
              <ul className="space-y-2">
                {rules.map((rule) => (
                  <li key={rule.id}>
                    <Card>
                      <CardContent className="flex flex-wrap items-center gap-3 p-3">
                        <Switch
                          checked={rule.enabled}
                          onCheckedChange={(v) => toggleRule(rule, v)}
                          aria-label={`${t("common.enabled")}: ${t(`moderation.kinds.${rule.kind}`)}`}
                        />
                        <div className="min-w-0 flex-1">
                          <p className="flex flex-wrap items-center gap-2">
                            <Badge variant="outline">
                              {t(`moderation.kinds.${rule.kind}`)}
                            </Badge>
                            <Badge variant="neutral">
                              {t(`moderation.actions.${rule.action}`)}
                            </Badge>
                            {rule.action === "timeout" &&
                            rule.timeoutSeconds ? (
                              <span className="text-meta text-muted-foreground">
                                {rule.timeoutSeconds}s
                              </span>
                            ) : null}
                          </p>
                          <p className="mt-0.5 truncate text-meta text-muted-foreground">
                            {ruleSummary(rule, ", ", t)}
                          </p>
                        </div>
                        <div className="flex gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-8"
                            onClick={() => {
                              setEditing(rule);
                              setDraft({
                                kind: rule.kind,
                                enabled: rule.enabled,
                                params: rule.params,
                                action: rule.action,
                                timeoutSeconds: rule.timeoutSeconds,
                              });
                              setEditorOpen(true);
                            }}
                            aria-label={t("common.edit")}
                          >
                            <Pencil aria-hidden="true" className="size-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-8 text-destructive-text hover:text-destructive-text"
                            onClick={() => setDeleteTarget(rule)}
                            aria-label={t("common.delete")}
                          >
                            <Trash2 aria-hidden="true" className="size-4" />
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  </li>
                ))}
              </ul>
            )}
          </CollapsibleSection>
          </div>
          <div className="min-w-0 space-y-5">
            <TwitchLivePanel view="unbans" />
            <CollapsibleSection id="mod-twitch-queues" tint="blau" title={t("moderation.live.queueTitle")} defaultOpen={false}>
              <TwitchLivePanel view="queues" />
            </CollapsibleSection>
          <CollapsibleSection
            id="mod-test"
            tint="blau"
            title={t("moderation.tabs.test")}
            defaultOpen={false}
          >
            <TestTab rules={rules} />
          </CollapsibleSection>
          <CollapsibleSection
            id="mod-log"
            tint="grau"
            title={t("moderation.tabs.log")}
            defaultOpen={false}
          >
            {log.length === 0 ? (
              <EmptyState icon={ScrollText} title={t("moderation.log.empty")} />
            ) : (
              <ul className="space-y-1">
                {log.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex flex-wrap items-center gap-2 rounded-xl border border-border px-3 py-2 text-caption"
                  >
                    <span className="text-tech text-muted-foreground">
                      {formatDateTime(entry.atMs, lang)}
                    </span>
                    <span className="font-medium">{entry.displayName}</span>
                    <Badge variant="outline">
                      {t(`moderation.actions.${entry.action}`)}
                    </Badge>
                    <Badge variant={entry.success ? "success" : "danger"}>
                      {entry.success
                        ? t("moderation.log.success")
                        : t("moderation.log.failed")}
                    </Badge>
                    {entry.error ? (
                      <span className="text-meta text-destructive-text break-ids">
                        {entry.error}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </CollapsibleSection>
          </div>
        </div>
        <AutoModSettings />
      </div>

      {/* ── Regel-Editor ─────────────────────────────────────────── */}
      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editing ? t("moderation.rule.edit") : t("moderation.rule.new")}
            </DialogTitle>
          </DialogHeader>
          <RuleEditor
            draft={draft}
            setDraft={setDraft}
            editing={editing !== null}
          />
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setEditorOpen(false)}
              disabled={saving}
            >
              {t("common.cancel")}
            </Button>
            <Button busy={saving} onClick={() => void saveRule()}>
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Löschbestätigung ─────────────────────────────────────── */}
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={t("moderation.rule.deleteConfirm", {
          name: t(`moderation.kinds.${deleteTarget?.kind ?? "caps"}`),
        })}
        description={t("common.deleteConfirmBody")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        variant="destructive"
        busy={deleting}
        onConfirm={() => void removeRule()}
      />
    </>
  );
}

/** Kompakte Parameter-Zusammenfassung je Regelart (übersetzt, Befund 11.11.). */
function ruleSummary(
  rule: ModRule,
  sep: string,
  t: ReturnType<typeof useI18n>["t"],
): string {
  switch (rule.kind) {
    case "caps": {
      const p = rule.params as {
        maxCapsPercent: number;
        maxConsecutiveCaps: number;
        minTextLength: number;
      };
      return t("moderation.summary.caps", {
        percent: String(p.maxCapsPercent),
        consecutive: String(p.maxConsecutiveCaps),
        minLength: String(p.minTextLength),
      });
    }
    case "links": {
      const p = rule.params as {
        allowList: string[];
        blockList: string[];
        blockAllLinks: boolean;
      };
      return [
        p.blockAllLinks ? t("moderation.summary.allBlocked") : null,
        p.allowList.length
          ? t("moderation.summary.allowPrefix", {
              domains: p.allowList.join(" "),
            })
          : null,
        p.blockList.length
          ? t("moderation.summary.blockPrefix", {
              domains: p.blockList.join(" "),
            })
          : null,
      ]
        .filter(Boolean)
        .join(sep);
    }
    case "blacklist":
    case "whitelist": {
      const p = rule.params as { terms: string[] };
      return p.terms.slice(0, 8).join(sep) + (p.terms.length > 8 ? " …" : "");
    }
    case "repeat": {
      const p = rule.params as { maxRepeats: number; windowSeconds: number };
      return t("moderation.summary.repeat", { count: String(p.maxRepeats), seconds: String(p.windowSeconds) });
    }
    case "emotes":
      return t("moderation.summary.emotes", { count: String((rule.params as { maxEmotes: number }).maxEmotes) });
    case "symbols": {
      const p = rule.params as { maxSymbolPercent: number; minTextLength: number };
      return t("moderation.summary.symbols", { percent: String(p.maxSymbolPercent), minLength: String(p.minTextLength) });
    }
    case "length":
      return t("moderation.summary.length", { count: String((rule.params as { maxLength: number }).maxLength) });
  }
}

/* ── Regel-Editor (Parameter je Art) ───────────────────────────────── */

function RuleEditor({
  draft,
  setDraft,
  editing,
}: {
  draft: RuleDraft;
  setDraft: (d: RuleDraft) => void;
  editing: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const caps = draft.params as {
    maxCapsPercent: number;
    maxConsecutiveCaps: number;
    minTextLength: number;
  };

  /**
   * Rohtext der Caps-Zahlenfelder (Befund 11.11.): ein kontrolliertes Input, das
   * beim Leeren sofort den alten Wert zurückschreibt, ist faktisch unlöschbar —
   * Backspace wirkt sichtbar nicht. Der Rohtext lebt hier, geklemmt und in den
   * Draft übernommen wird erst bei Blur. Der Editor hängt im Dialog und
   * unmountet mit ihm, der Rohtext läuft also nicht über Regelgrenzen hinweg.
   */
  const [rawCaps, setRawCaps] = React.useState({
    maxCapsPercent: String(caps.maxCapsPercent),
    maxConsecutiveCaps: String(caps.maxConsecutiveCaps),
    minTextLength: String(caps.minTextLength),
  });

  const setParams = (patch: Record<string, unknown>): void => {
    setDraft({
      ...draft,
      params: { ...draft.params, ...patch } as RuleDraft["params"],
    });
  };

  const commitCaps = (
    field: "maxCapsPercent" | "maxConsecutiveCaps" | "minTextLength",
    min: number,
    max: number,
  ): void => {
    const clamped = clampNumberInput(rawCaps[field], caps[field], min, max);
    setRawCaps((prev) => ({ ...prev, [field]: String(clamped) }));
    setParams({ [field]: clamped });
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Field>
          <FieldLabel>{t("moderation.rule.kind")}</FieldLabel>
          <Select
            value={draft.kind}
            disabled={editing}
            onValueChange={(v) =>
              setDraft({
                ...newRuleDraft(v as ModRuleKind),
                enabled: draft.enabled,
                action: draft.action,
              })
            }
          >
            <SelectTrigger aria-label={t("moderation.rule.kind")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {KINDS.map((k) => (
                <SelectItem key={k} value={k}>
                  {t(`moderation.kinds.${k}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel>{t("moderation.rule.action")}</FieldLabel>
          <Select
            value={draft.action}
            onValueChange={(v) =>
              setDraft({
                ...draft,
                action: v as ModActionKind,
                timeoutSeconds:
                  v === "timeout" ? (draft.timeoutSeconds ?? 60) : undefined,
              })
            }
          >
            <SelectTrigger aria-label={t("moderation.rule.action")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ACTIONS.map((a) => (
                <SelectItem key={a} value={a}>
                  {t(`moderation.actions.${a}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>

      {draft.action === "timeout" ? (
        <Field>
          <FieldLabel htmlFor="mod-timeout">
            {t("moderation.actions.timeout")} ({t("common.seconds")})
          </FieldLabel>
          <NumberInput
            id="mod-timeout"
            min={1}
            value={draft.timeoutSeconds ?? 60}
            onValueChange={(value) => setDraft({ ...draft, timeoutSeconds: Math.max(1, value) })}
          />
        </Field>
      ) : null}

      {draft.kind === "caps" ? (
        <div className="grid grid-cols-3 gap-3">
          <Field>
            <FieldLabel htmlFor="caps-percent">
              {t("moderation.fields.maxCapsPercent")}
            </FieldLabel>
            <Input
              id="caps-percent"
              type="number"
              min={1}
              max={100}
              value={rawCaps.maxCapsPercent}
              onChange={(e) =>
                setRawCaps((prev) => ({
                  ...prev,
                  maxCapsPercent: e.target.value,
                }))
              }
              onBlur={() => commitCaps("maxCapsPercent", 1, 100)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="caps-consec">
              {t("moderation.fields.maxConsecutiveCaps")}
            </FieldLabel>
            <Input
              id="caps-consec"
              type="number"
              min={1}
              value={rawCaps.maxConsecutiveCaps}
              onChange={(e) =>
                setRawCaps((prev) => ({
                  ...prev,
                  maxConsecutiveCaps: e.target.value,
                }))
              }
              onBlur={() => commitCaps("maxConsecutiveCaps", 1, 10_000)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="caps-minlen">
              {t("moderation.fields.minTextLength")}
            </FieldLabel>
            <Input
              id="caps-minlen"
              type="number"
              min={0}
              value={rawCaps.minTextLength}
              onChange={(e) =>
                setRawCaps((prev) => ({
                  ...prev,
                  minTextLength: e.target.value,
                }))
              }
              onBlur={() => commitCaps("minTextLength", 0, 10_000)}
            />
          </Field>
        </div>
      ) : null}

      {NUMBER_FIELDS[draft.kind] !== undefined ? (
        <NumberParamFields
          key={draft.kind}
          kind={draft.kind}
          fields={NUMBER_FIELDS[draft.kind] ?? []}
          params={draft.params as unknown as Record<string, number>}
          onChange={setParams}
        />
      ) : null}

      {draft.kind === "links" ? (
        <>
          <div className="space-y-1">
            <div className="flex items-center justify-between rounded-md bg-muted/50 px-3 py-2">
              <FieldLabel htmlFor="links-blockall" className="cursor-pointer">
                {t("moderation.fields.blockAllLinks")}
              </FieldLabel>
              <Switch
                id="links-blockall"
                checked={
                  (draft.params as { blockAllLinks: boolean }).blockAllLinks
                }
                onCheckedChange={(v) => setParams({ blockAllLinks: v })}
              />
            </div>
            <FieldHint>{t("moderation.fields.allowListHint")}</FieldHint>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel htmlFor="links-allow">
                {t("moderation.fields.allowList")}
              </FieldLabel>
              <Textarea
                id="links-allow"
                rows={4}
                value={(draft.params as { allowList: string[] }).allowList.join(
                  "\n",
                )}
                onChange={(e) =>
                  setParams({
                    allowList: e.target.value
                      .split("\n")
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="links-block">
                {t("moderation.fields.blockList")}
              </FieldLabel>
              <Textarea
                id="links-block"
                rows={4}
                value={(draft.params as { blockList: string[] }).blockList.join(
                  "\n",
                )}
                onChange={(e) =>
                  setParams({
                    blockList: e.target.value
                      .split("\n")
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
              />
            </Field>
          </div>
        </>
      ) : null}

      {draft.kind === "blacklist" || draft.kind === "whitelist" ? (
        <Field>
          <FieldLabel htmlFor="terms-input">
            {t("moderation.fields.terms")}
          </FieldLabel>
          <Textarea
            id="terms-input"
            rows={4}
            value={(draft.params as { terms: string[] }).terms.join("\n")}
            onChange={(e) =>
              setParams({
                terms: e.target.value
                  .split("\n")
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
          <FieldHint>
            {t("moderation.fields.termsHint")}
            {draft.kind === "whitelist"
              ? ` · ${t("moderation.whitelistModes.gate")}`
              : ""}
          </FieldHint>
        </Field>
      ) : null}

      <div className="flex items-center justify-between rounded-md bg-muted/50 px-3 py-2">
        <FieldLabel htmlFor="mod-enabled" className="cursor-pointer">
          {t("common.enabled")}
        </FieldLabel>
        <Switch
          id="mod-enabled"
          checked={draft.enabled}
          onCheckedChange={(v) => setDraft({ ...draft, enabled: v })}
        />
      </div>
    </div>
  );
}

/* ── Test-Tab ───────────────────────────────────────────────────────── */

function TestTab({ rules }: { rules: ModRule[] }): React.JSX.Element {
  const { t } = useI18n();
  const [message, setMessage] = React.useState("");
  const [role, setRole] = React.useState<ChatRole>("everyone");
  const [result, setResult] = React.useState<ModViolation[] | null>(null);

  const run = (): void => {
    setResult(moderationService.testRules(message, role, rules));
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FlaskConical aria-hidden="true" className="size-4" />
          {t("moderation.test.title")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-caption text-muted-foreground">
          {t("moderation.test.body")}
        </p>
        <Field>
          <FieldLabel htmlFor="test-msg">
            {t("moderation.test.message")}
          </FieldLabel>
          <Input
            id="test-msg"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel>{t("moderation.test.sender")}</FieldLabel>
          <Select value={role} onValueChange={(v) => setRole(v as ChatRole)}>
            <SelectTrigger
              aria-label={t("moderation.test.sender")}
              className="w-56"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ROLES.map((r) => (
                <SelectItem key={r} value={r}>
                  {t(`commands.userLevel.${r}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Button onClick={run} disabled={!message.trim()}>
          {t("moderation.test.run")}
        </Button>

        {result !== null ? (
          <div role="status" aria-live="polite" className="space-y-1.5">
            {result.length === 0 ? (
              <Alert variant="success">
                {t("moderation.test.resultClean")}
              </Alert>
            ) : (
              <>
                <p className="text-caption font-medium">
                  {t(result.length === 1 ? "moderation.test.resultViolationsOne" : "moderation.test.resultViolations", {
                    count: result.length,
                  })}
                </p>
                {result.map((v, i) => (
                  <Alert key={`${v.ruleId}-${i}`} variant="warning">
                    {t("moderation.test.violation", {
                      rule: t(`moderation.kinds.${v.kind}`),
                      reason: v.reason,
                    })}
                    {" — "}
                    {t("moderation.test.actionWouldBe", {
                      action: t(`moderation.actions.${v.action}`),
                    })}
                  </Alert>
                ))}
              </>
            )}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
