/** Zuschauer-Kurve eines Streams als einfache SVG-Fläche (keine Diagramm-Bibliothek), mit Textalternative. */

import * as React from "react";
import { downsampleCurve, formatNumber, type ViewerPoint } from "@cactus/core";
import { useI18n } from "@/i18n";

const WIDTH = 640;
const HEIGHT = 160;
const PAD_X = 4;
const PAD_Y = 8;

export function ViewerCurve({ points, peak, average }: { points: readonly ViewerPoint[]; peak: number; average: number }): React.JSX.Element {
  const { lang, t } = useI18n();
  const time = React.useMemo(() => new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit" }), [lang]);
  const curve = React.useMemo(() => downsampleCurve(points, 120), [points]);
  const first = curve[0];
  const last = curve[curve.length - 1];
  if (!first || !last) return <></>;
  const span = Math.max(1, last.atMs - first.atMs);
  const max = Math.max(1, peak);
  const x = (atMs: number): number => PAD_X + ((atMs - first.atMs) / span) * (WIDTH - 2 * PAD_X);
  const y = (viewers: number): number => HEIGHT - PAD_Y - (viewers / max) * (HEIGHT - 2 * PAD_Y);
  const line = curve.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.atMs).toFixed(1)} ${y(p.viewers).toFixed(1)}`).join(" ");
  const area = `${line} L${x(last.atMs).toFixed(1)} ${HEIGHT - PAD_Y} L${x(first.atMs).toFixed(1)} ${HEIGHT - PAD_Y} Z`;
  const label = t("stats.curve.label", {
    peak: formatNumber(peak, lang),
    average: formatNumber(Math.round(average), lang),
    from: time.format(first.atMs),
    to: time.format(last.atMs),
  });
  return (
    <div>
      <svg role="img" aria-label={label} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="h-40 w-full text-[var(--tint-i)]" preserveAspectRatio="none">
        <line x1={PAD_X} x2={WIDTH - PAD_X} y1={HEIGHT - PAD_Y} y2={HEIGHT - PAD_Y} stroke="currentColor" strokeOpacity={0.25} />
        <path d={area} fill="currentColor" fillOpacity={0.16} />
        <path d={line} fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
      <div className="mt-1 flex justify-between text-meta text-muted-foreground" aria-hidden="true">
        <span>{time.format(first.atMs)}</span>
        <span>{t("stats.curve.peakAxis", { peak: formatNumber(peak, lang) })}</span>
        <span>{time.format(last.atMs)}</span>
      </div>
    </div>
  );
}
