/**
 * Session-KPI (Redesign v3): Zähler der laufenden Session aus dem Ereignisprotokoll
 * (Follows, Abos, Raids, Belohnungen, Bits). Chat-Nachrichten und Mod-Aktionen
 * führt die App nicht pro Session Buch und stehen deshalb nicht dabei.
 */

import * as React from "react";
import { formatNumber } from "@cactus/core";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useI18n } from "@/i18n";
import {
  useSessionTotals,
  type SessionTotals,
} from "@/hooks/use-session-totals";

export function SessionKpiWidget(): React.JSX.Element {
  const { t, lang } = useI18n();
  const formatLang = lang === "en" ? "en" : "de";
  const totals = useSessionTotals();

  const items: Array<[keyof SessionTotals, string]> = [
    ["follows", t("dashboard.kpi.follows")],
    ["subs", t("dashboard.kpi.subs")],
    ["raids", t("dashboard.kpi.raids")],
    ["rewards", t("dashboard.kpi.rewards")],
    ["bits", t("dashboard.kpi.bits")],
  ];

  return (
    <Card className="dashboard-widget-card">
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle className="flex shrink-0 items-center gap-2 whitespace-nowrap">
          {t("dashboard.widgets.session-kpi")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {totals === null ? (
          <p role="status" className="text-caption text-muted-foreground">
            {t("dashboard.kpi.empty")}
          </p>
        ) : (
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {items.map(([key, label]) => (
              <div
                key={key}
                className="rounded-xl bg-[var(--tint-f)] px-3 py-2"
                data-testid={`kpi-${key}`}
              >
                <dt className="text-meta font-semibold text-[var(--tint-i)]">
                  {label}
                </dt>
                <dd className="mt-0.5 font-display text-[length:20px] font-semibold leading-none">
                  {formatNumber(totals[key], formatLang)}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </CardContent>
    </Card>
  );
}
