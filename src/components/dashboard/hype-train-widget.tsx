/** Hype Train (Redesign v3): Level, Fortschritt bis zum Ziel in Prozent — nur echte EventSub-Werte. */

import * as React from "react";
import trainIllustration from "../../../src-tauri/assets/overlays/shared/hype-train.svg?raw";
import { formatNumber } from "@cactus/core";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { useI18n } from "@/i18n";
import { playHypeTrainSound } from "@/services/hype-train-sound";
import { useHypeTrainStore } from "@/stores/useHypeTrainStore";

const TRAIN_DEPARTURE_MS = 600;

const CONFETTI = [
  [-88, -20, -160, "var(--primary)"],
  [-68, -5, 140, "var(--success)"],
  [-59, -27, -110, "var(--warning)"],
  [-36, -19, 130, "var(--destructive)"],
  [-23, -32, -90, "var(--success)"],
  [-13, 7, 180, "var(--primary)"],
  [9, -28, 110, "var(--warning)"],
  [25, -31, -150, "var(--destructive)"],
  [44, -20, 160, "var(--success)"],
  [47, 7, -140, "var(--warning)"],
  [61, -7, 115, "var(--primary)"],
  [67, -22, -100, "var(--destructive)"],
] as const;

function LevelConfetti(): React.JSX.Element {
  return (
    <div aria-hidden="true" className="hype-confetti pointer-events-none absolute inset-0" data-testid="hype-confetti">
      {CONFETTI.map(([x, y, angle, color]) => (
        <span
          key={x}
          style={{
            "--confetti-x": `${x}px`,
            "--confetti-y": `${y}px`,
            "--confetti-angle": `${angle}deg`,
            backgroundColor: color,
          } as React.CSSProperties}
        />
      ))}
    </div>
  );
}

export function HypeTrainWidget(): React.JSX.Element {
  const { t, lang } = useI18n();
  const formatLang = lang === "en" ? "en" : "de";
  const { active, level, progress, goal, expiresAtMs } = useHypeTrainStore();
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!active || expiresAtMs === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active, expiresAtMs]);
  const remainingSec = expiresAtMs === null ? null : Math.max(0, Math.round((expiresAtMs - now) / 1000));
  const levelFull = goal > 0 && progress >= goal;
  const percent = levelFull ? 100 : goal > 0 ? Math.min(99, Math.round((progress / goal) * 100)) : 0;
  const previousLevel = React.useRef(0);
  const lastCelebrated = React.useRef(0);
  const [burst, setBurst] = React.useState(0);
  const [lastActiveLevel, setLastActiveLevel] = React.useState<number | null>(null);
  const trainLevel = active ? level : lastActiveLevel;
  const wasActive = React.useRef(active);

  React.useEffect(() => {
    if (wasActive.current === active) return;
    wasActive.current = active;
    void playHypeTrainSound(active ? "arrival" : "departure");
  }, [active]);

  React.useEffect(() => {
    if (active) {
      setLastActiveLevel(level);
      return;
    }
    if (lastActiveLevel === null) return;
    const timeout = setTimeout(() => setLastActiveLevel(null), TRAIN_DEPARTURE_MS);
    return () => clearTimeout(timeout);
  }, [active, level, lastActiveLevel]);

  React.useEffect(() => {
    if (!active) {
      previousLevel.current = 0;
      lastCelebrated.current = 0;
      setBurst(0);
      return;
    }

    // EventSub can announce the next level without sending a 100% update first.
    const levelAdvanced = previousLevel.current > 0 && level > previousLevel.current;
    previousLevel.current = level;
    const completedLevel = levelFull ? level : levelAdvanced ? level - 1 : 0;
    if (completedLevel > lastCelebrated.current) {
      lastCelebrated.current = completedLevel;
      setBurst(completedLevel);
    }
  }, [active, level, levelFull]);

  React.useEffect(() => {
    if (burst === 0) return;
    const timeout = setTimeout(() => setBurst(0), 700);
    return () => clearTimeout(timeout);
  }, [burst]);

  return (
    <Card className="dashboard-widget-card">
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle className="flex shrink-0 items-center gap-2 whitespace-nowrap">
          {t("dashboard.widgets.hype-train")}
        </CardTitle>
        {active ? (
          <span className="rounded-full bg-card px-2.5 py-0.5 text-xs font-semibold text-muted-foreground">
            {t("dashboard.hype.level", { level })}
          </span>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-2.5">
        {trainLevel !== null ? (
          <div
            className="hype-train-scene relative mx-auto max-w-xs overflow-hidden rounded-lg bg-[color-mix(in_srgb,var(--tint-p,var(--primary))_8%,transparent)]"
            data-testid="hype-train-scene"
            data-departing={!active}
            data-train-level={Math.min(3, trainLevel)}
            style={{ "--train-departure-duration": `${TRAIN_DEPARTURE_MS}ms` } as React.CSSProperties}
          >
            <div dangerouslySetInnerHTML={{ __html: trainIllustration }} />
            {active && burst > 0 ? <LevelConfetti key={burst} /> : null}
          </div>
        ) : null}
        {active ? (
          <div className="space-y-2" data-testid="hype-active">
            <div className="flex items-baseline justify-between gap-2 text-sm font-semibold">
              <p>{t("dashboard.hype.untilNext", { percent, level: level + 1 })}</p>
              {remainingSec !== null ? (
                <p className="text-muted-foreground" data-testid="hype-remaining">
                  {t("dashboard.hype.remaining", {
                    time: `${Math.floor(remainingSec / 60)}:${String(remainingSec % 60).padStart(2, "0")}`,
                  })}
                </p>
              ) : null}
            </div>
            <Progress
              value={percent}
              className="h-2.5"
              aria-label={t("dashboard.hype.progress")}
            />
            <p className="text-meta text-muted-foreground">
              {t("dashboard.hype.points", {
                total: formatNumber(progress, formatLang),
                goal: formatNumber(goal, formatLang),
              })}
            </p>
            <p className="text-caption text-muted-foreground">
              {t("dashboard.hype.drivers")}
            </p>
          </div>
        ) : (
          <p role="status" className="text-caption text-muted-foreground">
            {t("dashboard.hype.idle")}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
