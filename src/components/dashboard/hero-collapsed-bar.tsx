/**
 * Eingeklappter Hero (Prototyp): eine Leiste mit kleinem Kaktus, Live-Pille, Titel, den vier
 * Kennzahlen als Pillen (Zuschauer, Chat/Min, Follower, Abos), dem Einrichtungsstand und „Ausklappen“.
 *
 * Es sind dieselben echten Werte wie im ausgeklappten Hero; fehlt einer, steht ein Strich. Die
 * Zuschauerzahl erscheint nur, solange der Stream live ist und der Store eine Zahl hat.
 */

import * as React from "react";
import { ChevronDown, Circle, Eye, Heart, MessageCircle, Star } from "lucide-react";
import { formatNumber } from "@cactus/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useDeck } from "@/hooks/use-deck";
import { useI18n } from "@/i18n";
import { useLiveStreamStore } from "@/stores/useLiveStreamStore";
import { cn } from "@/lib/utils";
import { CactusIllustration } from "./cactus-illustration";
import { DashboardSetupProgress } from "./dashboard-setup-progress";

const DASH = "–";

function Pill({ tint, icon: Icon, value, label }: {
  tint: string;
  icon: React.ComponentType<{ className?: string }>;
  value: string;
  label: string;
}): React.JSX.Element {
  return (
    <span className={cn(tint, "inline-flex items-center gap-1.5 rounded-full bg-[var(--tint-f)] px-2.5 py-0.5 text-xs text-[var(--tint-i)]")}>
      <Icon aria-hidden="true" className="size-3.5" />
      <span className="font-semibold">{value}</span>
      <span className="text-[length:11.5px] opacity-90">{label}</span>
    </span>
  );
}

export function HeroCollapsedBar({ title, live, chatPerMinute, totals, onExpand }: {
  title: string;
  live: boolean;
  chatPerMinute: number | null;
  totals: { follows: number; subs: number } | null;
  onExpand: () => void;
}): React.JSX.Element {
  const { t, lang } = useI18n();
  const formatLang = lang === "en" ? "en" : "de";
  const viewerCount = useLiveStreamStore((s) => s.viewerCount);
  const deckPaired = useDeck().status?.paired === true;
  const viewersCurrent = live && viewerCount !== null;

  return (
    <>
      <CactusIllustration className="h-9 w-8 shrink-0" />
      {live ? (
        <Badge variant="danger" className="gap-1.5 font-semibold uppercase tracking-wide">
          {t("dashboard.live")}
        </Badge>
      ) : (
        <Badge variant="outline" className="gap-1.5 font-medium">
          <Circle aria-hidden="true" className="size-2.5 text-muted-foreground" />
          {t("dashboard.offline")}
        </Badge>
      )}
      <span className="font-display text-[length:15px] font-semibold">{title}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="hero-collapsed-pills">
        <Pill tint="tint-blau" icon={Eye} value={viewersCurrent ? formatNumber(viewerCount, formatLang) : DASH} label={t("dashboard.heroBar.viewers")} />
        <Pill tint="tint-lila" icon={MessageCircle} value={chatPerMinute === null ? DASH : formatNumber(chatPerMinute, formatLang)} label={t("dashboard.heroBar.chatPerMinute")} />
        <Pill tint="tint-rosa" icon={Heart} value={totals ? `+${formatNumber(totals.follows, formatLang)}` : DASH} label={t("dashboard.heroBar.followers")} />
        <Pill tint="tint-gelb" icon={Star} value={totals ? `+${formatNumber(totals.subs, formatLang)}` : DASH} label={t("dashboard.heroBar.subs")} />
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-2 rounded-full border border-border bg-field px-2.5 py-0.5 text-xs text-muted-foreground">
          {t("dashboard.heroBar.setup")}
          <DashboardSetupProgress deckPaired={deckPaired} />
        </span>
        <Button type="button" size="sm" variant="outline" aria-expanded={false} onClick={onExpand}>
          {t("dashboard.hero.expand")}
          <ChevronDown aria-hidden="true" className="size-3.5" />
        </Button>
      </div>
    </>
  );
}
