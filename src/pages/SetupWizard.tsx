import * as React from "react";
import { useNavigate } from "react-router";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FlaskConical,
  LockKeyhole,
  User,
  Globe,
  Layers,
  MessageCircle,
  Monitor,
  Moon,
  Shield,
  Sun,
  Twitch,
  X,
  Youtube,
} from "lucide-react";
import { BASE_TWITCH_FEATURES, FEATURE_SCOPES } from "@cactus/contracts";
import { WizardCactusCompanion } from "@/components/layout/wizard-cactus-companion";
import { WizardCelebration } from "@/components/layout/wizard-celebration";
import { TokenSourceChoice } from "@/components/settings/token-source-choice";
import { useTheme } from "@/components/theme-provider";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  useWizardSetup,
  WIZARD_DISCORD_EVENTS,
  WIZARD_MIN_PASSWORD_LENGTH,
} from "@/hooks/use-wizard-setup";
import { missingScopes } from "@/hooks/use-twitch-scopes";
import { useI18n } from "@/i18n";
import { cn, copyToClipboard } from "@/lib/utils";
import {
  WizardNavigationContext,
  WIZARD_PLATFORMS,
  type WizardDestination,
  type WizardExit,
  type WizardOptionalStep,
  type WizardPlatform,
  type WizardStep,
} from "@/lib/wizard-progress";
import { appService } from "@/services/app";
import { WizardUnlock } from "@/components/layout/wizard-unlock";
import { isPlatformLocked } from "@/lib/platform-locks";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { statusText } from "@/lib/status-text";

const STEP_ICONS = {
  platforms: Layers,
  security: Shield,
  twitch: Twitch,
  youtube: Youtube,
  obs: Monitor,
  discord: MessageCircle,
  finish: Check,
} satisfies Record<WizardStep, React.ElementType>;

/** Tint je Schritt (Redesign v3, Etappe 3 — Zuordnung wie im Prototyp). */
const STEP_TINTS = {
  platforms: "lila",
  security: "gelb",
  twitch: "lila",
  youtube: "rosa",
  obs: "mint",
  discord: "blau",
  finish: "lila",
} satisfies Record<WizardStep, string>;

const TWITCH_SCOPE_GROUPS = Object.entries(FEATURE_SCOPES);

const STATUS_KEYS = {
  enabled: "wizard.finish.statusEnabled",
  connected: "wizard.finish.statusConnected",
  configured: "wizard.finish.statusConfigured",
  pending: "wizard.finish.statusPending",
  skipped: "wizard.finish.statusSkipped",
};

const PLATFORM_FEATURES: Record<(typeof WIZARD_PLATFORMS)[number], { de: string[]; en: string[] }> = {
  twitch: {
    de: ["Chat-Bot", "Alerts", "Subathon", "Kanalpunkte"],
    en: ["Chat Bot", "Alerts", "Subathon", "Channel Points"],
  },
  youtube: {
    de: ["Live-Chat", "Fusion-Chat"],
    en: ["Live Chat", "Fusion Chat"],
  },
  obs: {
    de: ["Szenen-Steuerung", "Replay-Clips", "1-Klick Overlays"],
    en: ["Scene Control", "Replay Clips", "1-Click Overlays"],
  },
  discord: {
    de: ["Go-Live Ping", "Gewinner-Posts"],
    en: ["Go-Live Ping", "Winner Posts"],
  },
};

function optionalStep(step: WizardStep): step is WizardOptionalStep {
  return step !== "platforms" && step !== "finish";
}

export default function SetupWizard(): React.JSX.Element {
  const { t, lang, setLang } = useI18n();
  const { theme, resolvedTheme, setTheme } = useTheme();
  const [started, setStarted] = React.useState(false);
  const navigate = useNavigate();
  const navigation = React.useContext(WizardNavigationContext);
  const onExit =
    navigation?.onExit ??
    ((_outcome: WizardExit, destination?: WizardDestination) => {
      void navigate(destination ?? "/", { replace: true });
    });
  const setup = useWizardSetup(onExit);
  const [reveal, setReveal] = React.useState<Record<string, boolean>>({});
  const twitchState = useConnectionStore((state) => state.twitch.api.state);
  const youtubeState = useConnectionStore((state) => state.youtube.chat.state);
  const obsConnected = useConnectionStore(
    (state) =>
      state.obs.state === "connected" &&
      !setup.fields.obsPassword.trim() &&
      state.obs.detail ===
        `${setup.fields.obsHost.trim()}:${Number(setup.fields.obsPort)}`,
  );
  const [copiedCode, setCopiedCode] = React.useState<string | null>(null);
  const [linkError, setLinkError] = React.useState<string | null>(null);
  const [openingBrowser, setOpeningBrowser] = React.useState(false);
  const [testingFromSummary, setTestingFromSummary] = React.useState<WizardPlatform | null>(null);

  const {
    checkpoint,
    fields,
    updateFields,
    progress,
    steps,
    step,
    index,
    busy,
  } = setup;
  const preferenceControls = (
    <div className="flex flex-wrap items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setLang(lang === "de" ? "en" : "de")}
        aria-label={t("topbar.switchLanguage")}
        title={t("topbar.switchLanguage")}
        className="gap-1.5"
      >
        <Globe aria-hidden="true" className="size-3.5" />
        <span className="text-caption font-semibold uppercase">
          {lang === "de" ? "DE" : "EN"}
        </span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
        aria-label={t("wizard.darkMode")}
        aria-pressed={resolvedTheme === "dark"}
      >
        {resolvedTheme === "dark" ? (
          <Moon aria-hidden="true" className="size-4" />
        ) : (
          <Sun aria-hidden="true" className="size-4" />
        )}
        {t(resolvedTheme === "dark" ? "theme.dark" : "theme.light")}
      </Button>
    </div>
  );
  if (!checkpoint || !progress) {
    return (
      <main className="mx-auto w-full max-w-xl p-6 sm:py-12">
        <header className="mb-4 flex items-center justify-between gap-2">
          <h1 className="text-page-title">{t("wizard.title")}</h1>
          {preferenceControls}
        </header>
        {setup.loadError ? (
          <Alert variant="destructive">
            <p className="break-ids">{setup.loadError}</p>
            <Button
              type="button"
              className="mt-3"
              variant="outline"
              size="sm"
              onClick={setup.retry}
            >
              {t("common.retry")}
            </Button>
          </Alert>
        ) : (
          <p role="status" className="text-muted-foreground">
            {t("common.loading")}
          </p>
        )}
      </main>
    );
  }

  const showWelcome =
    !started &&
    index === 0 &&
    progress.reachedSteps.length <= 1 &&
    !checkpoint.completed;
  // Prototyp: „Willkommen" ist Schritt 1 der Leiste.
  const currentStepNumber = showWelcome ? 1 : index + 2;
  const totalStepCount = steps.length + 1;
  const progressPct = Math.round(((currentStepNumber - 1) / steps.length) * 100);
  const progressBar = (
    <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-secondary">
      <div
        className="wizard-progress-fill h-full origin-left rounded-full bg-linear-to-r from-primary to-chart-1"
        style={{ transform: `scaleX(${progressPct / 100})` }}
      />
    </div>
  );
  const stepLabel = t("wizard.stepOf", {
    current: currentStepNumber,
    total: totalStepCount,
  });
  const StepIcon = STEP_ICONS[step];
  const selected = progress.selectedPlatforms;
  const connected = {
    twitch: setup.authorized.twitch && twitchState === "connected",
    youtube: setup.authorized.youtube && youtubeState === "connected",
    obs: obsConnected,
  };
  const statusOf = (id: WizardOptionalStep): keyof typeof STATUS_KEYS => {
    if (id === "security" && setup.securityEnabled) return "enabled";
    if (id !== "security" && id !== "discord" && connected[id])
      return "connected";
    if (progress.skippedSteps.includes(id)) return "skipped";
    return setup.configured[id] ? "configured" : "pending";
  };
  if (setup.justCompleted) {
    const activePlatforms = selected.filter(
      (id) => id === "discord"
        ? statusOf(id) === "configured" && setup.providerChecks.discord?.variant === "success"
        : connected[id],
    );

    return (
      <div className="wizard-shell min-h-screen bg-background text-foreground">
        <div className="mx-auto w-full max-w-[64rem] px-5 py-7 sm:px-8 md:py-10">
          <div className="mb-7 flex justify-end">{preferenceControls}</div>
          <WizardCelebration
            platforms={activePlatforms}
            securityEnabled={setup.securityEnabled}
            onContinue={() => onExit("completed")}
            onQuickStart={(destination) => onExit("completed", destination)}
          />
        </div>
      </div>
    );
  }
  const motionFor = (event: React.MouseEvent<HTMLButtonElement>): boolean =>
    event.detail > 0;
  const leaveDisabled =
    busy !== null && !setup.canCancelAuthorization && busy !== "defer";
  const providerForm =
    step === "twitch" || step === "youtube" || step === "obs";
  const testableStep = providerForm || step === "discord" ? step : null;
  const providerCheck = testableStep ? setup.providerChecks[testableStep] : undefined;
  const providerReady = testableStep === "discord"
    ? fields.discordEnabled && setup.configured.discord && providerCheck?.variant === "success"
    : testableStep !== null && connected[testableStep];
  const credentialsEntered = testableStep === "discord"
    ? fields.discordEnabled && Boolean(fields.discordUrl.trim() || setup.discordWebhookStored)
    : providerForm && setup.canAdvance;
  const testState = providerCheck?.variant === "destructive"
    ? "failed"
    : providerReady || providerCheck?.variant === "success"
      ? "done"
      : "pending";

  // Leerzeichen am Rand zählen nicht (Rust prüft neue Passwörter ebenso).
  const passwordCharacters = Array.from(fields.password.trim());
  const passwordLength = passwordCharacters.length;
  const passwordLongEnough = passwordLength >= WIZARD_MIN_PASSWORD_LENGTH;
  const passwordsMatch = passwordLength > 0 && fields.password === fields.passwordRepeat;
  const differentCharacters = new Set(passwordCharacters).size;
  const strengthLevel = Number(passwordLength > 0) + Number(passwordLongEnough) +
    Number(passwordLength >= 12 && differentCharacters >= 6) +
    Number(passwordLength >= 16 && differentCharacters >= 8);
  const twitchMissingScopes = setup.authorized.twitch
    ? TWITCH_SCOPE_GROUPS.flatMap(([id, scopes]) => {
        const missing = missingScopes(setup.twitchScopes, scopes);
        return missing?.length ? [{ id, scopes: missing }] : [];
      })
    : [];
  const canSkip =
    optionalStep(step) && !(step === "security" && setup.securityEnabled);

  async function copyCode(code: string): Promise<void> {
    setLinkError(null);
    if (await copyToClipboard(code)) setCopiedCode(code);
    else setLinkError(t("common.copyFailed"));
  }

  async function openBrowser(url: string): Promise<void> {
    if (openingBrowser) return;
    setOpeningBrowser(true);
    setLinkError(null);
    try {
      await appService.openExternalUrl(url);
    } catch {
      setLinkError(t("wizard.twitch.browserFailed"));
    } finally {
      setOpeningBrowser(false);
    }
  }

  function authorize(platform: "twitch" | "youtube"): void {
    setCopiedCode(null);
    setLinkError(null);
    void setup.authorize(platform);
  }

  async function retest(platform: WizardPlatform): Promise<void> {
    setTestingFromSummary(platform);
    try {
      await setup.testProvider(platform);
    } finally {
      setTestingFromSummary(null);
    }
  }

  return (
    <div className="wizard-shell relative isolate min-h-screen overflow-hidden bg-background text-foreground">
      <div aria-hidden="true" className="wizard-blob wizard-blob-a tint-lila" />
      <div aria-hidden="true" className="wizard-blob wizard-blob-b tint-blau" />
      <div className="relative mx-auto w-full max-w-[65rem] px-6 pb-10 pt-6 md:pt-8">
        <div className="mb-4 flex flex-wrap items-center justify-end gap-1">
          
          <Button
            type="button"
            variant="outline"
            size="sm"
            busy={busy === "defer"}
            disabled={leaveDisabled}
            onClick={() => void setup.leave("deferred")}
          >
            {t(checkpoint.completed ? "wizard.close" : "wizard.skipAll")}
          </Button>
        </div>

        <div className="wizard-layout">
          <nav aria-label={t("wizard.navigation")} className="wizard-rail">
            <div className="flex flex-col gap-1.5 px-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-display text-base">{t("wizard.title")}</span>
                <span className="font-mono text-xs font-semibold text-primary" aria-hidden="true">
                  {progressPct}%
                </span>
              </div>
              <span className="text-[length:13px] text-muted-foreground">
                {stepLabel}
              </span>
              {progressBar}
            </div>
            <ol>
              <li
                className={cn(
                  "wizard-rs tint-lila",
                  !showWelcome && "is-done is-past",
                  showWelcome && "is-cur",
                )}
              >
                <button
                  type="button"
                  aria-current={showWelcome ? "step" : undefined}
                  disabled={showWelcome || busy !== null || index !== 0}
                  onClick={() => setStarted(false)}
                  className="wizard-rb"
                >
                  <span aria-hidden="true" className="wizard-rc">
                    {showWelcome ? 1 : <Check className="size-4" />}
                  </span>
                  <span className="wizard-rn block min-w-0 flex-1 truncate">
                    {t("wizard.steps.welcome")}
                  </span>
                </button>
              </li>
              {steps.map((id, position) => {
                const current = !showWelcome && id === step;
                const reached = progress.reachedSteps.includes(id);
                // Saved values are not evidence of an active connection.
                const railStatus = optionalStep(id) ? statusOf(id) : null;
                const railTag =
                  railStatus === "skipped"
                    ? t("wizard.rail.later")
                    : railStatus && railStatus !== "pending"
                      ? t(`wizard.rail.status.${railStatus}`)
                      : id === "obs" || id === "discord"
                        ? t("wizard.rail.optional")
                        : null;
                const railDone = railStatus === "connected" || railStatus === "enabled";
                return (
                  <li
                    key={id}
                    className={cn(
                      "wizard-rs",
                      `tint-${STEP_TINTS[id]}`,
                      railDone && "is-done",
                      !showWelcome && position < index && "is-past",
                      current && "is-cur",
                      railStatus === "skipped" && "is-skip",
                    )}
                  >
                    <button
                      type="button"
                      aria-current={current ? "step" : undefined}
                      disabled={!reached || current || busy !== null}
                      onClick={(event) => void setup.goTo(id, motionFor(event))}
                      data-rail-status={railStatus ?? undefined}
                      className="wizard-rb"
                    >
                      <span aria-hidden="true" className="wizard-rc">
                        {railDone ? <Check className="size-4" /> : position + 2}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="wizard-rn block truncate">
                          {t(`wizard.steps.${id}`)}
                        </span>
                        {railTag ? (
                          <span
                            className="block truncate text-xs font-medium text-muted-foreground"
                            data-testid={`wizard-tag-${id}`}
                          >
                            {railTag}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
            <div className="grid place-items-center" aria-hidden="true">
              <WizardCactusCompanion
                platforms={selected}
                shielded={(!showWelcome && step === "security") || setup.securityEnabled}
                size={52}
              />
            </div>
          </nav>

          <div className="flex min-w-0 flex-col gap-4">
            <div className="wizard-railm">
              <p>{stepLabel} · {t(`wizard.steps.${showWelcome ? "welcome" : step}`)}</p>
              {progressBar}
            </div>
            <main
              aria-labelledby={
                showWelcome ? "wizard-welcome-heading" : "wizard-step-heading"
              }
              className="min-w-0"
            >
              {showWelcome ? (
                <Card className="wizard-panel wizard-welcome wizard-card overflow-hidden">
                  <div className="wizard-scroll flex flex-col gap-3.5 p-5 sm:p-6">
                    <header className="mb-1 space-y-2">
                      <h2
                        id="wizard-welcome-heading"
                        ref={setup.headingRef}
                        tabIndex={-1}
                        className="wizard-heading"
                      >
                        {t("wizard.welcome.title")}
                      </h2>
                      <p className="wizard-intro">{t("wizard.welcome.desc")}</p>
                    </header>
                    <div className="flex flex-col gap-2">
                      <p className="text-sm font-semibold text-muted-foreground">
                        {t("wizard.welcome.language")}
                      </p>
                      <div className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-field p-1">
                        {(["de", "en"] as const).map((code) => (
                          <button
                            key={code}
                            type="button"
                            aria-pressed={lang === code}
                            onClick={() => setLang(code)}
                            className={cn(
                              "flex min-h-10 items-center justify-center gap-2 rounded-[9px] text-sm font-semibold",
                              lang === code
                                ? "bg-card text-primary ring-1 ring-inset ring-primary/50"
                                : "text-muted-foreground hover:text-foreground",
                            )}
                          >
                            <svg
                              width="24"
                              height="16"
                              viewBox="0 0 30 20"
                              aria-hidden="true"
                              className="rounded-[3px]"
                            >
                              {code === "de" ? (
                                <>
                                  <rect width="30" height="20" fill="#111827" />
                                  <rect
                                    y="6.67"
                                    width="30"
                                    height="6.66"
                                    fill="#DC2626"
                                  />
                                  <rect
                                    y="13.33"
                                    width="30"
                                    height="6.67"
                                    fill="#FACC15"
                                  />
                                </>
                              ) : (
                                <>
                                  <rect width="30" height="20" fill="#fff" />
                                  <g fill="#DC2626">
                                    {[0, 3, 6, 9, 12, 15, 18].map((y) => (
                                      <rect
                                        key={y}
                                        y={y}
                                        width="30"
                                        height="1.55"
                                      />
                                    ))}
                                  </g>
                                  <rect width="13" height="10.8" fill="#2563EB" />
                                </>
                              )}
                            </svg>
                            {t(
                              code === "de"
                                ? "wizard.welcome.german"
                                : "wizard.welcome.english",
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="flex flex-col gap-2">
                      <p className="text-sm font-semibold text-muted-foreground">
                        {t("wizard.welcome.theme")}
                      </p>
                      <div className="grid grid-cols-3 gap-2">
                        {(["light", "dark", "system"] as const).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            aria-pressed={theme === mode}
                            onClick={() => setTheme(mode)}
                            className={cn(
                              "flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl border text-[length:13px] font-semibold",
                              theme === mode
                                ? "border-primary bg-card text-primary"
                                : "border-border bg-field text-muted-foreground hover:text-foreground",
                            )}
                          >
                            <span
                              aria-hidden="true"
                              className="block h-[26px] w-11 rounded-[7px] border border-border"
                              style={{
                                background:
                                  mode === "light"
                                    ? "linear-gradient(var(--preview-accent-light),var(--preview-accent-light)) 6px 6px/18px 4px no-repeat,var(--preview-light)"
                                    : mode === "dark"
                                      ? "linear-gradient(var(--preview-accent-dark),var(--preview-accent-dark)) 6px 6px/18px 4px no-repeat,var(--preview-dark)"
                                      : "linear-gradient(105deg,var(--preview-light) 50%,var(--preview-dark) 50%)",
                              }}
                            />
                            {t(`theme.${mode}`)}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <footer className="wizard-foot flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3 sm:px-6">
                    <p className="inline-flex items-center gap-1.5 text-caption text-muted-foreground">
                      <Clock aria-hidden="true" className="size-4 shrink-0" />
                      {t("wizard.welcome.time")}
                    </p>
                    <Button
                      type="button"
                      className="ml-auto"
                      onClick={() => setStarted(true)}
                    >
                      {t("wizard.welcome.start")}
                    </Button>
                  </footer>
                </Card>
              ) : (
                <Card
                  key={step}
                  className={cn(
                    "wizard-panel wizard-card overflow-hidden",
                    `tint-${STEP_TINTS[step]}`,
                  )}
                  data-direction={setup.motion ?? undefined}
                  data-step={step}
                >
                  <header className="flex items-start gap-3 px-5 pt-5 sm:px-6 sm:pt-6">
                    <div className="min-w-0 flex-1 space-y-1">
                      <h2
                        id="wizard-step-heading"
                        ref={setup.headingRef}
                        tabIndex={-1}
                        className="wizard-heading"
                      >
                        {t(`wizard.${step}.heading`)}
                      </h2>
                      <p className="wizard-intro">{t(`wizard.${step}.body`)}</p>
                    </div>
                    <div className={cn(
                      "wizard-step-icon grid size-10 shrink-0 place-items-center rounded-xl border border-[var(--tint-b)]",
                      (step === "security" || step === "platforms") && "max-[860px]:hidden",
                    )}>
                      <StepIcon aria-hidden="true" className="size-5" />
                    </div>
                    {step === "security" || step === "platforms" ? (
                      <div className="hidden shrink-0 max-[860px]:block">
                        <WizardCactusCompanion platforms={selected} shielded={step === "security" || setup.securityEnabled} size={48} />
                      </div>
                    ) : null}
                  </header>
                  <div className="wizard-scroll space-y-3.5 px-5 py-4 sm:px-6">
                    <WizardUnlock onUnlocked={setup.clearError} />
                    {testableStep ? (
                      <ol
                        aria-label={t("wizard.preflight.label")}
                        className="grid grid-cols-3 gap-1.5 rounded-xl border border-border bg-field/70 p-2 text-xs sm:gap-2"
                      >
                        {([
                          ["credentials", credentialsEntered ? "done" : "pending"],
                          ["test", testState],
                          ["ready", providerReady ? "done" : "pending"],
                        ] as const).map(([stage, state], position) => (
                          <li
                            key={stage}
                            className={cn(
                              "flex items-center gap-1.5 rounded-lg border px-2 py-1.5 font-semibold sm:gap-2",
                              state === "done"
                                ? "tint-mint border-[var(--tint-b)] bg-[var(--tint-f)] text-[var(--tint-i)]"
                                : state === "failed"
                                  ? "border-destructive/30 bg-destructive/10 text-destructive-text"
                                  : "border-border bg-card/60 text-muted-foreground",
                            )}
                          >
                            <span aria-hidden="true" className="grid size-4 shrink-0 place-items-center">
                              {state === "done" ? (
                                <Check className="size-3.5" />
                              ) : state === "failed" ? (
                                <X className="size-3.5" />
                              ) : position + 1}
                            </span>
                            <span>{t(`wizard.preflight.${stage}`)}</span>
                            <span className="sr-only"> · {t(`wizard.preflight.${state}`)}</span>
                          </li>
                        ))}
                      </ol>
                    ) : null}

                    {step === "platforms" ? (
                      <>
                        <div className="grid gap-3 sm:grid-cols-2">
                          {WIZARD_PLATFORMS.map((platform) => {
                            const checked = selected.includes(platform);
                            const locked = isPlatformLocked(platform);
                            const Icon = STEP_ICONS[platform];
                            const chips = PLATFORM_FEATURES[platform][lang];
                            return (
                              <label
                                key={platform}
                                className={cn(
                                  "wizard-platform relative isolate flex min-h-28 items-start gap-3 rounded-xl border p-3.5 transition-transform duration-150 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-card",
                                  locked ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:scale-[1.01]",
                                )}
                                data-platform={platform}
                                data-selected={checked ? "true" : undefined}
                              >
                                <input
                                  type="checkbox"
                                  className="sr-only"
                                  checked={checked}
                                  disabled={locked || busy !== null}
                                  aria-labelledby={`wizard-platform-${platform}`}
                                  aria-describedby={`wizard-platform-${platform}-hint wizard-platform-${platform}-features`}
                                  onChange={() => setup.togglePlatform(platform)}
                                />
                                <span
                                  aria-hidden="true"
                                  className="wizard-platform-icon grid size-10 shrink-0 place-items-center rounded-xl"
                                >
                                  <Icon className="size-5" />
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span
                                    id={`wizard-platform-${platform}`}
                                    className="block text-label font-semibold"
                                  >
                                    {t(`wizard.platforms.${platform}`)}
                                  </span>
                                  {locked ? (
                                    <Badge variant="neutral" className="mt-1">
                                      {t("common.comingLater")}
                                    </Badge>
                                  ) : null}
                                  <span
                                    id={`wizard-platform-${platform}-hint`}
                                    className="mt-1 block text-caption text-muted-foreground"
                                  >
                                    {t(`wizard.platforms.hints.${platform}`)}
                                  </span>
                                  <span
                                    id={`wizard-platform-${platform}-features`}
                                  className="mt-2.5 flex flex-wrap gap-1"
                                  >
                                    {chips.map((chip) => (
                                      <span
                                        key={chip}
                                        className={cn(
                                          "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[length:10.5px] font-semibold transition-colors",
                                          checked
                                            ? "border-[var(--platform-ink)]/50 bg-card text-[var(--platform-ink)]"
                                            : "border-border/70 bg-background/60 text-muted-foreground",
                                        )}
                                      >
                                        {checked ? (
                                          <span
                                            aria-hidden="true"
                                            className="size-1.5 rounded-full"
                                            style={{ backgroundColor: "var(--platform-ink)" }}
                                          />
                                        ) : null}
                                        {chip}
                                      </span>
                                    ))}
                                  </span>
                                </span>
                                <span
                                  aria-hidden="true"
                                  className="wizard-platform-check grid size-5 shrink-0 place-items-center rounded-md border"
                                >
                                  {checked ? (
                                    <Check className="size-3.5" />
                                  ) : null}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                        <div
                          role="status"
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-field/80 px-3.5 py-2 text-xs"
                        >
                          <span className="font-semibold">
                            {t("wizard.platforms.selection", {
                              count: selected.length,
                              total: WIZARD_PLATFORMS.filter((platform) => !isPlatformLocked(platform)).length,
                            })}
                          </span>
                          <span className="font-semibold text-primary">
                            {t("wizard.platforms.availableFeatures", {
                              count: selected.reduce((sum, platform) => sum + PLATFORM_FEATURES[platform][lang].length, 0),
                            })}
                          </span>
                        </div>
                      </>
                    ) : null}

                    {step === "security" ? (
                      setup.securityEnabled ? (
                        <Alert variant="success" role="status">
                          {t("wizard.security.enabledSuccess")}
                        </Alert>
                      ) : (
                        <>
                          <fieldset
                            disabled={busy !== null}
                            className="grid gap-3 sm:grid-cols-2"
                          >
                            <Field>
                              <div className="flex items-center justify-between gap-2">
                                <FieldLabel htmlFor="wiz-password">
                                  {t("wizard.security.password")}
                                </FieldLabel>
                                <button
                                  type="button"
                                  className="inline-flex items-center gap-1 text-caption font-semibold text-primary hover:underline"
                                  aria-controls="wiz-password"
                                  aria-label={t(reveal.secPw ? "wizard.security.hideField" : "wizard.security.showField", {
                                    field: t("wizard.security.password"),
                                  })}
                                  onClick={() => setReveal((r) => ({ ...r, secPw: !r.secPw }))}
                                >
                                  {reveal.secPw ? <EyeOff aria-hidden="true" className="size-3.5" /> : <Eye aria-hidden="true" className="size-3.5" />}
                                  {t(reveal.secPw ? "wizard.twitch.hide" : "wizard.twitch.show")}
                                </button>
                              </div>
                              <Input
                                id="wiz-password"
                                type={reveal.secPw ? "text" : "password"}
                                autoComplete="new-password"
                                value={fields.password}
                                onChange={(event) =>
                                  updateFields({ password: event.target.value })
                                }
                                aria-describedby="wiz-password-hint"
                              />
                            </Field>
                            <Field>
                              <div className="flex items-center justify-between gap-2">
                                <FieldLabel htmlFor="wiz-password-repeat">
                                  {t("wizard.security.passwordRepeat")}
                                </FieldLabel>
                                <button
                                  type="button"
                                  className="inline-flex items-center gap-1 text-caption font-semibold text-primary hover:underline"
                                  aria-controls="wiz-password-repeat"
                                  aria-label={t(reveal.secPw2 ? "wizard.security.hideField" : "wizard.security.showField", {
                                    field: t("wizard.security.passwordRepeat"),
                                  })}
                                  onClick={() => setReveal((r) => ({ ...r, secPw2: !r.secPw2 }))}
                                >
                                  {reveal.secPw2 ? <EyeOff aria-hidden="true" className="size-3.5" /> : <Eye aria-hidden="true" className="size-3.5" />}
                                  {t(reveal.secPw2 ? "wizard.twitch.hide" : "wizard.twitch.show")}
                                </button>
                              </div>
                              <Input
                                id="wiz-password-repeat"
                                type={reveal.secPw2 ? "text" : "password"}
                                autoComplete="new-password"
                                value={fields.passwordRepeat}
                                onChange={(event) =>
                                  updateFields({
                                    passwordRepeat: event.target.value,
                                  })
                                }
                                aria-invalid={Boolean(
                                  fields.passwordRepeat &&
                                  fields.password !== fields.passwordRepeat,
                                )}
                              />
                              {fields.passwordRepeat &&
                              fields.password !== fields.passwordRepeat ? (
                                <FieldHint className="text-destructive-text">
                                  {t("wizard.security.passwordMismatch")}
                                </FieldHint>
                              ) : null}
                            </Field>
                          </fieldset>
                          <div className="space-y-2 rounded-xl border border-border bg-field/80 p-3">
                            <p id="wizard-password-strength" className="text-xs font-semibold">
                              {t("wizard.security.strength")}
                            </p>
                            <div
                              role="meter"
                              aria-labelledby="wizard-password-strength"
                              aria-valuemin={0}
                              aria-valuemax={4}
                              aria-valuenow={strengthLevel}
                              aria-valuetext={t("wizard.security.strengthValue", { level: strengthLevel, count: passwordLength })}
                              className="grid grid-cols-4 gap-1.5"
                            >
                              {[1, 2, 3, 4].map((segment) => (
                                <span
                                  key={segment}
                                  className={cn(
                                    "h-1.5 rounded-full",
                                    segment > strengthLevel
                                      ? "bg-secondary"
                                      : passwordLongEnough ? "bg-primary" : "bg-warning",
                                  )}
                                />
                              ))}
                            </div>
                            <ul className="flex flex-wrap items-center gap-2 text-xs">
                              {([
                                [passwordLongEnough, "wizard.security.passwordTooShort"],
                                [passwordsMatch, "wizard.security.passwordsMatch"],
                              ] as const).map(([met, label]) => (
                                <li
                                  key={label}
                                  id={label === "wizard.security.passwordTooShort" ? "wiz-password-hint" : undefined}
                                  className={cn(
                                    "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-semibold",
                                    met
                                      ? "tint-mint border-[var(--tint-b)] bg-[var(--tint-f)] text-[var(--tint-i)]"
                                      : "border-border bg-card text-muted-foreground",
                                  )}
                                >
                                  {met ? <Check aria-hidden="true" className="size-3" /> : null}
                                  {t(label, { min: WIZARD_MIN_PASSWORD_LENGTH })}
                                  <span className="sr-only"> · {t(met ? "wizard.preflight.done" : "wizard.preflight.pending")}</span>
                                </li>
                              ))}
                              <li className={cn(
                                "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-semibold",
                                setup.validPassword
                                  ? "tint-mint border-[var(--tint-b)] bg-[var(--tint-f)] text-[var(--tint-i)]"
                                  : "border-border bg-card text-muted-foreground",
                              )}>
                                <LockKeyhole aria-hidden="true" className="size-3" />
                                {t(setup.validPassword ? "wizard.security.vaultReady" : "wizard.security.vault")}
                              </li>
                            </ul>
                          </div>
                          <FieldHint>
                            {t("wizard.security.noteDisabled")}
                          </FieldHint>
                          <label
                            htmlFor="wiz-plaintext-ack"
                            className="flex items-start gap-2 rounded-xl border border-border bg-field/80 p-3 text-caption"
                          >
                            <Checkbox
                              id="wiz-plaintext-ack"
                              checked={setup.plaintextAcknowledged}
                              disabled={busy !== null}
                              onCheckedChange={(value) => setup.setPlaintextChecked(value === true)}
                            />
                            <span>{t("wizard.security.plaintextAck")}</span>
                          </label>
                        </>
                      )
                    ) : null}

                    {step === "twitch" ? (
                      <>
                        <fieldset disabled={busy !== null} className="grid gap-3 sm:grid-cols-2">
                          <Field>
                            <div className="flex items-center justify-between gap-2">
                              <FieldLabel htmlFor="wiz-twitch-clientid">
                                {t("wizard.twitch.clientId")}
                              </FieldLabel>
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 text-caption font-semibold text-primary hover:underline"
                                aria-controls="wiz-twitch-clientid"
                                aria-label={t(reveal.twitchClientId ? "wizard.security.hideField" : "wizard.security.showField", {
                                  field: t("wizard.twitch.clientId"),
                                })}
                                onClick={() => setReveal((r) => ({ ...r, twitchClientId: !r.twitchClientId }))}
                              >
                                {reveal.twitchClientId ? <EyeOff aria-hidden="true" className="size-4" /> : <Eye aria-hidden="true" className="size-4" />}
                                {t(reveal.twitchClientId ? "wizard.twitch.hide" : "wizard.twitch.show")}
                              </button>
                            </div>
                            <Input
                              id="wiz-twitch-clientid"
                              type={reveal.twitchClientId ? "text" : "password"}
                              autoComplete="off"
                              className="text-tech"
                              value={fields.twitchClientId}
                              onChange={(event) => updateFields({ twitchClientId: event.target.value })}
                              aria-describedby="wiz-twitch-clientid-hint"
                            />
                            <FieldHint id="wiz-twitch-clientid-hint">
                              {t("wizard.twitch.clientIdHint")}
                            </FieldHint>
                          </Field>
                          <Field>
                            <FieldLabel htmlFor="wiz-twitch-channel" className="flex items-center gap-2">
                              <User aria-hidden="true" className="size-4 text-primary" />
                              {t("wizard.twitch.channelName")}
                            </FieldLabel>
                            <Input
                              id="wiz-twitch-channel"
                              value={fields.twitchChannel}
                              onChange={(event) => updateFields({ twitchChannel: event.target.value })}
                            />
                          </Field>
                        </fieldset>
                        {setup.deviceFlow ? (
                          <Alert variant="info">
                            <p>{t("wizard.twitch.waiting")}</p>
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <code
                                aria-label={t("wizard.twitch.codeLabel")}
                                title={t("wizard.twitch.copyCode")}
                                onClick={() => {
                                  if (setup.deviceFlow) void copyCode(setup.deviceFlow.userCode);
                                }}
                                className="cursor-pointer select-all rounded-md bg-muted px-2.5 py-1 font-mono text-label font-semibold tracking-wider hover:bg-secondary"
                              >
                                {setup.deviceFlow.userCode}
                              </code>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  if (setup.deviceFlow) void copyCode(setup.deviceFlow.userCode);
                                }}
                              >
                                <Copy aria-hidden="true" className="size-4" />
                                {t("wizard.twitch.copyCode")}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                busy={openingBrowser}
                                onClick={() => {
                                  if (setup.deviceFlow) void openBrowser(setup.deviceFlow.verificationUri);
                                }}
                              >
                                <ExternalLink aria-hidden="true" className="size-4" />
                                {t("wizard.twitch.openVerification")}
                              </Button>
                            </div>
                            {copiedCode === setup.deviceFlow.userCode ? (
                              <p role="status" className="mt-2">{t("common.copied")}</p>
                            ) : null}
                          </Alert>
                        ) : busy === "twitch" ? (
                          <p role="status" className="text-caption text-muted-foreground">
                            {t(setup.canCancelAuthorization ? "wizard.twitch.pending" : "wizard.twitch.verifying")}
                          </p>
                        ) : setup.authorized.twitch ? (
                          <Alert variant={connected.twitch ? "success" : "info"} role="status">
                            {t("wizard.twitch.success")}
                          </Alert>
                        ) : null}
                        {!setup.deviceFlow && busy !== "twitch" ? (
                          <Button
                            type="button"
                            variant={setup.authorized.twitch ? "outline" : "default"}
                            disabled={busy !== null || !fields.twitchClientId.trim()}
                            onClick={() => authorize("twitch")}
                          >
                            {t("wizard.twitch.startDeviceCode")}
                            <ArrowRight aria-hidden="true" className="size-4" />
                          </Button>
                        ) : null}
                        <details className="group rounded-xl border border-border bg-field">
                          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-label font-semibold focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                            {t("wizard.twitch.manualTokens")}
                            <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground group-open:rotate-180" />
                          </summary>
                          <div className="space-y-3 border-t border-border p-3.5">
                            <fieldset disabled={busy !== null} className="grid gap-3 sm:grid-cols-2">
                              {(
                                [
                                  ["twitchAccessToken", "accessToken", "wiz-twitch-access"],
                                  ["twitchRefreshToken", "refreshToken", "wiz-twitch-refresh"],
                                ] as const
                              ).map(([key, label, id]) => (
                                <Field key={key}>
                                  <div className="flex items-center justify-between gap-2">
                                    <FieldLabel htmlFor={id}>
                                      {t(`wizard.twitch.${label}`)}
                                    </FieldLabel>
                                    <button
                                      type="button"
                                      className="inline-flex items-center gap-1 text-caption font-semibold text-primary hover:underline"
                                      aria-controls={id}
                                      aria-label={t(reveal[key] ? "wizard.security.hideField" : "wizard.security.showField", {
                                        field: t(`wizard.twitch.${label}`),
                                      })}
                                      onClick={() => setReveal((r) => ({ ...r, [key]: !r[key] }))}
                                    >
                                      {reveal[key] ? <EyeOff aria-hidden="true" className="size-4" /> : <Eye aria-hidden="true" className="size-4" />}
                                      {t(reveal[key] ? "wizard.twitch.hide" : "wizard.twitch.show")}
                                    </button>
                                  </div>
                                  <Input
                                    id={id}
                                    type={reveal[key] ? "text" : "password"}
                                    autoComplete="off"
                                    className="text-tech"
                                    value={fields[key]}
                                    onChange={(event) => updateFields({ [key]: event.target.value })}
                                  />
                                </Field>
                              ))}
                            </fieldset>
                            <TokenSourceChoice
                              value={fields.twitchTokenSource}
                              onChange={(twitchTokenSource) => updateFields({ twitchTokenSource })}
                              disabled={busy !== null}
                            />
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 text-caption font-semibold text-primary hover:underline"
                                disabled={openingBrowser}
                                onClick={() => void openBrowser("https://twitchtokengenerator.com/")}
                              >
                                <ExternalLink aria-hidden="true" className="size-3.5" />
                                {t("wizard.twitch.howGenerator")}
                              </button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                busy={busy === "twitch" && !setup.canCancelAuthorization}
                                disabled={busy !== null || !fields.twitchAccessToken.trim() || !fields.twitchTokenSource}
                                onClick={() => void setup.importTwitchTokens()}
                              >
                                {t("wizard.twitch.connect")}
                              </Button>
                            </div>
                            <details className="rounded-lg border border-border px-3 py-2.5">
                              <summary className="cursor-pointer text-label font-semibold focus-visible:outline-2 focus-visible:outline-ring">
                                {t("wizard.twitch.scopesTitle")}
                              </summary>
                              <ul className="mt-2 space-y-2 text-label">
                                {TWITCH_SCOPE_GROUPS.map(([id, scopes]) => (
                                  <li key={id}>
                                    <strong>{t(`wizard.twitch.scopeGroups.${id}`)}</strong>
                                    <p className="break-ids text-muted-foreground">{scopes.join(", ")}</p>
                                  </li>
                                ))}
                              </ul>
                            </details>
                          </div>
                        </details>
                        {linkError ? (
                          <p role="alert" className="text-destructive-text">{linkError}</p>
                        ) : null}
                        {twitchMissingScopes.length > 0 ? (
                          // Fehlen nur optionale Rechte, ist das gewollt (Audit 07): Hinweis statt Warnung.
                          <Alert variant={twitchMissingScopes.some(({ id }) => BASE_TWITCH_FEATURES.some((feature) => feature === id)) ? "warning" : "info"}>
                            <p>{t("wizard.twitch.scopesMissing")}</p>
                            <ul className="space-y-1 text-label">
                              {twitchMissingScopes.map(({ id, scopes }) => (
                                <li key={id} className="break-ids">
                                  <strong>{t(`wizard.twitch.scopeGroups.${id}`)}</strong>{" – "}{scopes.join(", ")}
                                </li>
                              ))}
                            </ul>
                          </Alert>
                        ) : null}
                      </>
                    ) : null}

                    {step === "youtube" ? (
                      <>
                        <fieldset
                          disabled={busy !== null}
                          className="grid gap-3 sm:grid-cols-2"
                        >
                          <Field>
                            <FieldLabel htmlFor="wiz-youtube-clientid">
                              {t("wizard.youtube.clientId")}
                            </FieldLabel>
                            <Input
                              id="wiz-youtube-clientid"
                              className="text-tech"
                              value={fields.youtubeClientId}
                              onChange={(event) =>
                                updateFields({
                                  youtubeClientId: event.target.value,
                                })
                              }
                              aria-describedby="wiz-youtube-clientid-hint"
                            />
                            <FieldHint id="wiz-youtube-clientid-hint">
                              {t("wizard.youtube.clientIdHint")}
                            </FieldHint>
                          </Field>
                          <Field>
                            <FieldLabel htmlFor="wiz-youtube-channel">
                              {t("wizard.youtube.channelId")}
                            </FieldLabel>
                            <Input
                              id="wiz-youtube-channel"
                              value={fields.youtubeChannelId}
                              onChange={(event) =>
                                updateFields({
                                  youtubeChannelId: event.target.value,
                                })
                              }
                            />
                          </Field>
                        </fieldset>
                        {busy === "youtube" ? (
                          <Alert variant="info" role="status">
                            {t("wizard.youtube.waiting")}
                          </Alert>
                        ) : setup.authorized.youtube ? (
                          <Alert
                            variant={connected.youtube ? "success" : "info"}
                            role="status"
                          >
                            <p className="font-medium">
                              {t("wizard.youtube.accountSaved")}
                            </p>
                            <p>
                              {t(
                                connected.youtube
                                  ? "wizard.youtube.chatConnected"
                                  : youtubeState === "error"
                                    ? "wizard.youtube.chatError"
                                    : "wizard.youtube.chatWaiting",
                              )}
                            </p>
                          </Alert>
                        ) : null}
                      </>
                    ) : null}

                    {step === "obs" ? (
                      <>
                        <fieldset
                          disabled={busy !== null}
                          className="grid gap-3 sm:grid-cols-3"
                        >
                          <Field>
                            <FieldLabel htmlFor="wiz-obs-host">
                              {t("wizard.obs.host")}
                            </FieldLabel>
                            <Input
                              id="wiz-obs-host"
                              className="text-tech"
                              value={fields.obsHost}
                              onChange={(event) =>
                                updateFields({ obsHost: event.target.value })
                              }
                            />
                          </Field>
                          <Field>
                            <FieldLabel htmlFor="wiz-obs-port">
                              {t("wizard.obs.port")}
                            </FieldLabel>
                            <Input
                              id="wiz-obs-port"
                              className="text-tech"
                              type="number"
                              min={1}
                              max={65535}
                              value={fields.obsPort}
                              onChange={(event) =>
                                updateFields({ obsPort: event.target.value })
                              }
                            />
                          </Field>
                          <Field>
                            <FieldLabel htmlFor="wiz-obs-password">
                              {t("wizard.obs.password")}
                            </FieldLabel>
                            <Input
                              id="wiz-obs-password"
                              type="password"
                              autoComplete="off"
                              value={fields.obsPassword}
                              onChange={(event) =>
                                updateFields({
                                  obsPassword: event.target.value,
                                })
                              }
                            />
                          </Field>
                        </fieldset>
                        {connected.obs ? (
                          <Alert variant="success" role="status">
                            {t("wizard.obs.success")}
                          </Alert>
                        ) : null}
                        <FieldHint>
                          {t("wizard.obs.browserSourceNote")}
                        </FieldHint>
                      </>
                    ) : null}

                    {step === "discord" ? (
                      <>
                        <div className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
                          <FieldLabel htmlFor="wiz-discord-enabled">
                            {t("wizard.discord.webhookEnabled")}
                          </FieldLabel>
                          <Switch
                            id="wiz-discord-enabled"
                            checked={fields.discordEnabled}
                            onCheckedChange={(value) =>
                              updateFields({ discordEnabled: value })
                            }
                            disabled={busy !== null}
                          />
                        </div>
                        {fields.discordEnabled ? (
                          <fieldset
                            disabled={busy !== null}
                            className="space-y-4"
                          >
                            <Field>
                              <FieldLabel htmlFor="wiz-discord-url">
                                {t("wizard.discord.webhookUrl")}
                              </FieldLabel>
                              <Input
                                id="wiz-discord-url"
                                type="password"
                                autoComplete="off"
                                placeholder="https://discord.com/api/webhooks/…"
                                value={fields.discordUrl}
                                onChange={(event) =>
                                  updateFields({
                                    discordUrl: event.target.value,
                                  })
                                }
                              />
                              {setup.discordWebhookStored ? (
                                <FieldHint>
                                  {t("wizard.discord.webhookStored")}
                                </FieldHint>
                              ) : null}
                            </Field>
                            <fieldset className="grid gap-2 sm:grid-cols-2">
                              <legend className="mb-2 text-label">
                                {t("wizard.discord.events")}
                              </legend>
                              {WIZARD_DISCORD_EVENTS.map((id) => (
                                <label
                                  key={id}
                                  className="flex items-center gap-2 rounded-lg border border-border p-2.5 text-caption"
                                >
                                  <Checkbox
                                    checked={fields.discordEvents.includes(id)}
                                    onCheckedChange={(checked) =>
                                      updateFields({
                                        discordEvents:
                                          checked === true
                                            ? [...fields.discordEvents, id]
                                            : fields.discordEvents.filter(
                                                (candidate) => candidate !== id,
                                              ),
                                      })
                                    }
                                  />
                                  {t(
                                    `settings.localControl.discord.eventNames.${id}`,
                                  )}
                                </label>
                              ))}
                            </fieldset>
                          </fieldset>
                        ) : null}
                      </>
                    ) : null}

                    {step === "finish" ? (
                      <div className="space-y-3">
                        <ul className="grid gap-2.5 sm:grid-cols-2">
                          {(["security", ...selected] as const).map((id) => {
                            const status = statusOf(id);
                            const Icon = STEP_ICONS[id];
                            const check = id === "security" ? undefined : setup.providerChecks[id];
                            const nextAction = id !== "security" && status !== "connected" &&
                              !(id === "discord" && status === "configured" && check?.variant === "success");
                            const canRetest = id !== "security" &&
                              (status === "connected" || status === "configured" || (status === "pending" && check !== undefined));
                            return (
                              <li
                                key={id}
                                className={cn(
                                  `tint-${STEP_TINTS[id]}`,
                                  "flex flex-col justify-between gap-2.5 rounded-xl border border-[var(--tint-b)] bg-[var(--tint-f)] p-3",
                                )}
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="inline-flex items-center gap-2 text-label font-semibold">
                                    <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--tint-f)] text-[var(--tint-i)]">
                                      <Icon aria-hidden="true" className="size-4" />
                                    </span>
                                    {t(
                                      id === "security"
                                        ? "wizard.steps.security"
                                        : `wizard.platforms.${id}`,
                                    )}
                                  </span>
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <Badge
                                      variant={
                                        status === "connected" || status === "enabled"
                                          ? "success"
                                          : status === "configured"
                                            ? "info"
                                            : "neutral"
                                      }
                                    >
                                      {t(STATUS_KEYS[status])}
                                    </Badge>
                                    {status !== "connected" && status !== "skipped" && check?.variant === "success" ? (
                                      <Badge variant="info">{t("wizard.finish.statusTested")}</Badge>
                                    ) : null}
                                    {status !== "connected" && status !== "skipped" && check?.variant === "destructive" ? (
                                      <Badge variant="danger">{t("wizard.finish.statusTestFailed")}</Badge>
                                    ) : null}
                                  </div>
                                </div>
                                {id !== "security" ? (
                                  <div className="flex flex-wrap gap-1">
                                    {PLATFORM_FEATURES[id][lang].map((chip) => (
                                      <span
                                        key={chip}
                                        className="rounded-md bg-card px-1.5 py-0.5 text-[length:10.5px] font-medium text-muted-foreground"
                                      >
                                        {chip}
                                      </span>
                                    ))}
                                  </div>
                                ) : null}
                                {status !== "skipped" && check ? (
                                  <p role="status" className="text-caption text-muted-foreground">
                                    {t(check.key)}
                                  </p>
                                ) : null}
                                {nextAction || canRetest ? (
                                  <div className="flex flex-wrap justify-end gap-2">
                                    {nextAction ? (
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        disabled={busy !== null}
                                        onClick={(event) => void setup.goTo(id, motionFor(event))}
                                      >
                                        {t(`wizard.finish.check.${id}`)}
                                      </Button>
                                    ) : null}
                                    {canRetest ? (
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        busy={testingFromSummary === id}
                                        disabled={busy !== null}
                                        aria-label={t("wizard.finish.retestPlatform", { platform: t(`wizard.steps.${id}`) })}
                                        onClick={() => void retest(id)}
                                      >
                                        {t("wizard.finish.retest")}
                                      </Button>
                                    ) : null}
                                  </div>
                                ) : null}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ) : null}

                    {setup.error ? (
                      <Alert variant="destructive" role="alert">
                        <span className="break-ids">{setup.error}</span>
                      </Alert>
                    ) : null}
                    {setup.notice ? (
                      <p
                        role="status"
                        className="text-caption text-muted-foreground"
                      >
                        {setup.notice}
                      </p>
                    ) : null}
                  </div>
                  <footer className="wizard-foot space-y-2 border-t border-border px-5 py-3 sm:px-6">
                    {providerCheck ? (
                      <Alert variant={providerCheck.variant} role={providerCheck.variant === "destructive" ? "alert" : "status"}>
                        <p>{t(providerCheck.key)}</p>
                        {providerCheck.detail ? <p className="break-ids">{statusText(t, providerCheck.detail)}</p> : null}
                      </Alert>
                    ) : null}
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                      <div className="flex flex-wrap items-center gap-1 empty:hidden">
                        {index > 0 ? (
                          <Button
                            type="button"
                            variant="ghost"
                            disabled={busy !== null}
                            onClick={(event) => {
                              const previous = steps[index - 1];
                              if (previous)
                                void setup.goTo(previous, motionFor(event));
                            }}
                          >
                            <ArrowLeft aria-hidden="true" className="size-4" />
                            {t("common.back")}
                          </Button>
                        ) : null}
                        {canSkip ? (
                          <Button
                            type="button"
                            variant="ghost"
                            className="text-muted-foreground"
                            disabled={busy !== null || (step === "security" && !setup.plaintextAcknowledged)}
                            onClick={(event) => void setup.skip(motionFor(event))}
                          >
                            {t(`wizard.${step}.skip`)}
                          </Button>
                        ) : null}
                      </div>
                      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                        {setup.canCancelAuthorization ? (
                          <Button
                            type="button"
                            variant="outline"
                            onClick={setup.cancelAuthorization}
                          >
                            {t("common.cancel")}
                          </Button>
                        ) : null}
                        {testableStep ? (
                          <Button
                            type="button"
                            variant="outline"
                            busy={busy === "test"}
                            disabled={busy !== null}
                            onClick={() => void setup.testProvider(testableStep)}
                          >
                            {busy === "test" ? null : (
                              <FlaskConical
                                aria-hidden="true"
                                className="size-4"
                              />
                            )}
                            {t("wizard.test.action")}
                          </Button>
                        ) : null}
                        {step === "youtube" && busy !== "youtube" ? (
                          <Button
                            type="button"
                            variant={
                              setup.authorized.youtube ? "outline" : "default"
                            }
                            disabled={busy !== null || !setup.canAdvance}
                            onClick={() => authorize("youtube")}
                          >
                            {t("wizard.youtube.authorize")}
                          </Button>
                        ) : null}
                        {step === "obs" ? (
                          <Button
                            type="button"
                            variant={connected.obs ? "outline" : "default"}
                            busy={busy === "obs"}
                            disabled={!setup.canAdvance || busy !== null}
                            onClick={() => void setup.connectObs()}
                          >
                            {t("wizard.obs.connect")}
                          </Button>
                        ) : null}
                        {step === "security" && !setup.securityEnabled ? (
                          <Button
                            type="button"
                            busy={busy === "security"}
                            disabled={!setup.validPassword || busy !== null}
                            onClick={() => void setup.enableSecurity()}
                          >
                            {t("wizard.security.enable")}
                          </Button>
                        ) : step === "finish" ? (
                          <Button
                            type="button"
                            busy={busy === "finish"}
                            disabled={busy !== null}
                            onClick={() => void setup.leave("completed")}
                          >
                            {t("wizard.complete")}
                            <Check aria-hidden="true" className="size-4" />
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            variant={
                              providerForm &&
                              !(step === "youtube"
                                ? setup.authorized.youtube
                                : connected[step])
                                ? "outline"
                                : "default"
                            }
                            busy={busy === "save"}
                            disabled={busy !== null || !setup.canAdvance}
                            onClick={(event) =>
                              void setup.advance(motionFor(event))
                            }
                          >
                            {t(
                              setup.hasSavedInput
                                ? "wizard.continue"
                                : "wizard.saveAndContinue",
                            )}
                            <ArrowRight aria-hidden="true" className="size-4" />
                          </Button>
                        )}
                      </div>
                    </div>
                  </footer>
                </Card>
              )}
            </main>
          </div>
        </div>
      </div>
    </div>
  );
}
