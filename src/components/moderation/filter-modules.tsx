/**
 * Filter-Module (Redesign v3, Prototyp „Filter Module"): Wort-Filter, Link Guard und
 * Caps-Lock Guard als drei Karten mit Schalter und den wichtigsten Feldern.
 *
 * Kein eigenes Datenmodell: jede Karte liest und schreibt die erste Regel ihrer Art
 * (blacklist / links / caps) aus derselben Regelliste, die auch die Chat-Laufzeit
 * auswertet. Fehlt die Regel, legt „Einstellungen sichern" sie an.
 */

import * as React from "react";
import { Check } from "lucide-react";
import type {
  CapsRuleParams,
  LinksRuleParams,
  ModRule,
  TermListRuleParams,
} from "@cactus/contracts";
import { Button } from "@/components/ui/button";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/i18n";

const WORD_TIMEOUT_SECONDS = 600;

interface ModuleDraft {
  wordsOn: boolean;
  words: string;
  linksOn: boolean;
  domains: string;
  capsOn: boolean;
  capsPercent: number;
}

function splitList(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function firstOf(
  rules: readonly ModRule[],
  kind: ModRule["kind"],
): ModRule | undefined {
  return rules.find((r) => r.kind === kind);
}

function draftFrom(rules: readonly ModRule[]): ModuleDraft {
  const word = firstOf(rules, "blacklist");
  const link = firstOf(rules, "links");
  const caps = firstOf(rules, "caps");
  return {
    wordsOn: word?.enabled ?? false,
    words: ((word?.params as TermListRuleParams | undefined)?.terms ?? []).join(
      ", ",
    ),
    linksOn: link?.enabled ?? false,
    domains: (
      (link?.params as LinksRuleParams | undefined)?.allowList ?? []
    ).join(", "),
    capsOn: caps?.enabled ?? false,
    capsPercent:
      (caps?.params as CapsRuleParams | undefined)?.maxCapsPercent ?? 70,
  };
}

/** Übernimmt die Entwürfe in die Regelliste (bestehende Regeln werden ergänzt, nie ersetzt). */
export function applyModuleDraft(
  rules: readonly ModRule[],
  draft: ModuleDraft,
): ModRule[] {
  const next = rules.map((r) => ({ ...r }));
  const upsert = (
    kind: ModRule["kind"],
    enabled: boolean,
    touched: boolean,
    build: (base?: ModRule) => ModRule,
  ): void => {
    const index = next.findIndex((r) => r.kind === kind);
    if (index >= 0) {
      const current = next[index]!;
      next[index] = { ...build(current), id: current.id, enabled };
    } else if (enabled || touched) {
      next.push({ ...build(undefined), id: crypto.randomUUID(), enabled });
    }
  };
  upsert(
    "blacklist",
    draft.wordsOn,
    splitList(draft.words).length > 0,
    (base) => ({
      id: "",
      kind: "blacklist",
      enabled: true,
      params: {
        ...(base?.params as TermListRuleParams | undefined),
        terms: splitList(draft.words),
      },
      action: base?.action ?? "timeout",
      timeoutSeconds:
        base?.timeoutSeconds ?? (base ? undefined : WORD_TIMEOUT_SECONDS),
    }),
  );
  upsert(
    "links",
    draft.linksOn,
    splitList(draft.domains).length > 0,
    (base) => {
      const params = (base?.params as LinksRuleParams | undefined) ?? {
        allowList: [],
        blockList: [],
        blockAllLinks: true,
      };
      return {
        id: "",
        kind: "links",
        enabled: true,
        params: { ...params, allowList: splitList(draft.domains) },
        action: base?.action ?? "delete",
      };
    },
  );
  upsert("caps", draft.capsOn, false, (base) => {
    const params = (base?.params as CapsRuleParams | undefined) ?? {
      maxCapsPercent: 70,
      maxConsecutiveCaps: 15,
      minTextLength: 20,
    };
    return {
      id: "",
      kind: "caps",
      enabled: true,
      params: { ...params, maxCapsPercent: draft.capsPercent },
      action: base?.action ?? "delete",
    };
  });
  return next;
}

export function FilterModules({
  rules,
  saving,
  onSave,
  extra,
  extraDirty = false,
}: {
  extra?: React.ReactNode;
  extraDirty?: boolean;
  rules: readonly ModRule[];
  saving: boolean;
  onSave: (next: ModRule[]) => Promise<boolean>;
}): React.JSX.Element {
  const { t } = useI18n();
  const saved = React.useMemo(() => draftFrom(rules), [rules]);
  // Mindestlänge der Caps-Prüfung aus der echten Regel (nur für den Beispieltext; 20 ist der Standard).
  const capsParams = firstOf(rules, "caps")?.params as CapsRuleParams | undefined;
  const capsMinLength = capsParams?.minTextLength ?? 20;
  const capsInARow = capsParams?.maxConsecutiveCaps ?? 15;
  const [draft, setDraft] = React.useState<ModuleDraft>(saved);
  React.useEffect(() => setDraft(saved), [saved]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const set = (patch: Partial<ModuleDraft>): void =>
    setDraft((prev) => ({ ...prev, ...patch }));

  return (
    <CollapsibleSection id="mod-modules" tint="rosa"
      title={t("moderation.modules.title")} subtitle={t("moderation.modules.body")}>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-background p-3.5">
          <div className="flex items-start justify-between gap-2.5">
            <div>
              <h3 className="font-display text-[length:14px] font-semibold">
                {t("moderation.modules.words.title")}
              </h3>
              <p className="text-xs text-muted-foreground">
                {t("moderation.modules.words.body")}
              </p>
            </div>
            <Switch
              checked={draft.wordsOn}
              onCheckedChange={(v) => set({ wordsOn: v })}
              aria-label={t("moderation.modules.words.title")}
            />
          </div>
          <Field>
            <FieldLabel htmlFor="mod-words">
              {t("moderation.modules.words.label")}
            </FieldLabel>
            <Textarea
              id="mod-words"
              rows={2}
              value={draft.words}
              onChange={(e) => set({ words: e.target.value })}
              placeholder="spoilerwort, spamphrase"
            />
            <FieldHint>{t("moderation.modules.words.hint")}</FieldHint>
          </Field>
        </div>

        <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-background p-3.5">
          <div className="flex items-start justify-between gap-2.5">
            <div>
              <h3 className="font-display text-[length:14px] font-semibold">
                {t("moderation.modules.links.title")}
              </h3>
              <p className="text-xs text-muted-foreground">
                {t("moderation.modules.links.body")}
              </p>
            </div>
            <Switch
              checked={draft.linksOn}
              onCheckedChange={(v) => set({ linksOn: v })}
              aria-label={t("moderation.modules.links.title")}
            />
          </div>
          <Field>
            <FieldLabel htmlFor="mod-domains">
              {t("moderation.modules.links.label")}
            </FieldLabel>
            <Textarea
              id="mod-domains"
              rows={2}
              value={draft.domains}
              onChange={(e) => set({ domains: e.target.value })}
              placeholder="twitch.tv, youtube.com"
            />
            <FieldHint>{t("moderation.modules.links.hint")}</FieldHint>
          </Field>
        </div>

        <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-background p-3.5 md:col-span-2">
          <div className="flex items-start justify-between gap-2.5">
            <div>
              <h3 className="font-display text-[length:14px] font-semibold">
                {t("moderation.modules.caps.title")}
              </h3>
              <p className="text-xs text-muted-foreground">
                {t("moderation.modules.caps.body")}
              </p>
            </div>
            <Switch
              checked={draft.capsOn}
              onCheckedChange={(v) => set({ capsOn: v })}
              aria-label={t("moderation.modules.caps.title")}
            />
          </div>
          <Field>
            <div className="flex items-baseline justify-between gap-2">
              <FieldLabel htmlFor="mod-caps">{t("moderation.modules.caps.label")}</FieldLabel>
              <span className="text-tech text-muted-foreground" aria-hidden="true">{draft.capsPercent}%</span>
            </div>
            <input
              id="mod-caps"
              type="range"
              min={10}
              max={100}
              step={5}
              value={draft.capsPercent}
              aria-valuetext={`${draft.capsPercent}%`}
              onChange={(e) => set({ capsPercent: Number(e.target.value) })}
              className="w-full accent-primary"
            />
            <FieldHint>
              {t("moderation.modules.caps.hint", {
                percent: draft.capsPercent,
                min: capsMinLength,
                consecutive: capsInARow,
              })}
            </FieldHint>
          </Field>
        </div>
      </div>
      {extra ? (
        <div className="[&>[data-slot=card]]:rounded-xl [&>[data-slot=card]]:bg-background [&>[data-slot=card]]:shadow-none">
          {extra}
        </div>
      ) : null}
      <footer className="flex justify-end border-t border-border pt-3">
        <Button
          type="button"
          busy={saving}
          disabled={(!dirty && !extraDirty) || saving}
          onClick={() => void onSave(applyModuleDraft(rules, draft))}
        >
          <Check aria-hidden="true" className="size-4" />
          {t("moderation.modules.save")}
        </Button>
      </footer>
    </CollapsibleSection>
  );
}
