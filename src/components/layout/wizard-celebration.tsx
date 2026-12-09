import * as React from "react";
import { ArrowRight, Check, Palette, ShieldCheck, TerminalSquare } from "lucide-react";
import { WizardCactusCompanion } from "@/components/layout/wizard-cactus-companion";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { WIZARD_PLATFORMS, type WizardDestination, type WizardPlatform } from "@/lib/wizard-progress";

const BURSTS = [
  { x: "20%", y: "46%", color: "var(--wizard-confetti-purple)", delay: 0 },
  { x: "80%", y: "32%", color: "var(--wizard-confetti-blue)", delay: 110 },
  { x: "50%", y: "66%", color: "var(--wizard-confetti-orange)", delay: 230 },
  { x: "32%", y: "26%", color: "var(--chart-1)", delay: 170 },
  { x: "68%", y: "58%", color: "var(--chart-4)", delay: 290 },
] as const;
const RAYS = [0, 35, 72, 107, 144, 180, 215, 252, 287, 324];

const PLATFORM_TINTS = {
  twitch: "tint-lila",
  youtube: "tint-rosa",
  obs: "tint-mint",
  discord: "tint-blau",
} satisfies Record<WizardPlatform, string>;

export function WizardCelebration({
  platforms,
  securityEnabled,
  onContinue,
  onQuickStart,
}: {
  platforms: WizardPlatform[];
  securityEnabled: boolean;
  onContinue: () => void;
  onQuickStart: (destination: WizardDestination) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const heading = React.useRef<HTMLHeadingElement>(null);
  const [preparation, setPreparation] = React.useState<"loading" | "ready" | "failed">("loading");
  React.useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    let mounted = true;
    void import("@/pages/DashboardPage").then(
      () => { if (mounted) setPreparation("ready"); },
      () => { if (mounted) setPreparation("failed"); },
    );
    return () => { mounted = false; };
  }, []);

  return (
    <main className="wizard-celebration mx-auto w-full max-w-xl overflow-hidden rounded-2xl border border-border bg-card text-center shadow-card" aria-labelledby="wizard-complete-heading">
      <div className="wizard-celebration-art relative isolate grid min-h-52 place-items-center overflow-hidden py-5" aria-hidden="true">
        {BURSTS.map((burst) => (
          <div key={burst.color} className="pointer-events-none absolute" style={{ left: burst.x, top: burst.y, color: burst.color }}>
            {RAYS.map((angle, index) => (
              <span key={angle} className="wizard-celebration-ray absolute" style={{ transform: `rotate(${angle}deg)` }}>
                <span
                  className="wizard-celebration-spark block"
                  style={{
                    animationDelay: `${burst.delay}ms`,
                    "--wizard-spark-distance": `${52 + (index % 3) * 13}px`,
                  } as React.CSSProperties}
                />
              </span>
            ))}
          </div>
        ))}
        <div className="wizard-celebration-mark relative flex flex-col items-center">
          <WizardCactusCompanion platforms={WIZARD_PLATFORMS} shielded={securityEnabled} size={110} />
          <span className="tint-mint -mt-3 inline-flex size-8 items-center justify-center rounded-full border-2 border-card bg-[var(--tint-f)] text-[var(--tint-i)] shadow-card">
            <Check className="size-4" strokeWidth={3} />
          </span>
        </div>
      </div>
      <div className="px-6 pb-7">
        <h2 id="wizard-complete-heading" className="font-display text-page-title" ref={heading} tabIndex={-1}>
          {t("wizard.completed")}
        </h2>
        <p role="status" className="mx-auto mt-1.5 min-h-6 max-w-[44ch] text-caption text-muted-foreground">
          {t(`wizard.celebration.${preparation}`)}
        </p>
        {securityEnabled || platforms.length > 0 ? (
          <ul aria-label={t("wizard.celebration.active")} className="mt-4 flex flex-wrap justify-center gap-2">
            {securityEnabled ? (
              <li className="tint-mint inline-flex items-center gap-1.5 rounded-full border border-[var(--tint-b)] bg-[var(--tint-f)] px-3 py-1 text-xs font-semibold text-[var(--tint-i)]">
                <ShieldCheck aria-hidden="true" className="size-3.5" />
                {t("wizard.celebration.vault")}
              </li>
            ) : null}
            {platforms.map((platform) => (
              <li key={platform} className={`${PLATFORM_TINTS[platform]} rounded-full border border-[var(--tint-b)] bg-[var(--tint-f)] px-3 py-1 text-xs font-semibold text-[var(--tint-i)]`}>
                {t(`wizard.platforms.${platform}`)}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
          <Button type="button" onClick={onContinue}>
            {t("wizard.close")}
            <ArrowRight aria-hidden="true" className="size-4" />
          </Button>
          <Button type="button" variant="outline" onClick={() => onQuickStart("/overlays")}>
            <Palette aria-hidden="true" className="size-4" />
            {t("wizard.celebration.overlays")}
          </Button>
          <Button type="button" variant="outline" onClick={() => onQuickStart("/commands")}>
            <TerminalSquare aria-hidden="true" className="size-4" />
            {t("wizard.celebration.commands")}
          </Button>
        </div>
      </div>
    </main>
  );
}
