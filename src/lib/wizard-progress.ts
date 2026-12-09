import { createContext } from "react";
import type { SettingsValue } from "@cactus/contracts";
import { isPlatformLocked } from "@/lib/platform-locks";

export const WIZARD_PLATFORMS = [
  "twitch",
  "youtube",
  "obs",
  "discord",
] as const;
export type WizardPlatform = (typeof WIZARD_PLATFORMS)[number];
export type WizardOptionalStep = "security" | WizardPlatform;
export type WizardStep = "platforms" | WizardOptionalStep | "finish";
export type WizardExit = "deferred" | "completed";
export type WizardDestination = "/commands" | "/overlays";
export type WizardStatus = "checking" | "required" | WizardExit;

export type WizardProgress = {
  selectedPlatforms: WizardPlatform[];
  reachedSteps: WizardStep[];
  skippedSteps: WizardOptionalStep[];
  deferred: boolean;
};

export const WizardNavigationContext = createContext<{
  status: WizardStatus;
  onExit: (outcome: WizardExit, destination?: WizardDestination) => void;
} | null>(null);

export function wizardSteps(selected: readonly WizardPlatform[]): WizardStep[] {
  return [
    "security",
    "platforms",
    ...WIZARD_PLATFORMS.filter((platform) => selected.includes(platform) && !isPlatformLocked(platform)),
    "finish",
  ];
}

/** Stand der Lauf auf einer inzwischen gesperrten Plattform, geht es dahinter weiter. */
function resumeStep(steps: WizardStep[], last: SettingsValue | undefined): WizardStep {
  const direct = steps.find((candidate) => candidate === last);
  if (direct) return direct;
  const lockedAt = WIZARD_PLATFORMS.findIndex((platform) => platform === last && isPlatformLocked(platform));
  if (lockedAt < 0) return "security";
  return steps.find((candidate) => WIZARD_PLATFORMS.indexOf(candidate as WizardPlatform) > lockedAt) ?? "finish";
}

export function readWizardCheckpoint(settings: Record<string, SettingsValue>): {
  step: WizardStep;
  progress: WizardProgress;
  completed: boolean;
} {
  const completed = settings["wizard.completed"] === true;
  const raw = settings["wizard.progress"];
  const stored =
    raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const last = settings["wizard.lastStep"];
  const hasText = (key: string): boolean => {
    const value = settings[key];
    return typeof value === "string" && value.trim() !== "";
  };
  const configured: Record<WizardPlatform, boolean> = {
    twitch: hasText("twitch.clientId"),
    youtube: hasText("youtube.clientId"),
    obs: hasText("obs.host"),
    discord: settings["discord.webhookEnabled"] === true,
  };
  const selection = stored.selectedPlatforms;
  const selectedPlatforms = WIZARD_PLATFORMS.filter((platform) =>
    !isPlatformLocked(platform) && (Array.isArray(selection)
      ? selection.includes(platform)
      : configured[platform] || (!completed && last === platform)),
  );
  const steps = wizardSteps(selectedPlatforms);
  // Older installations start at "welcome". That screen is now part of platform selection.
  const step = completed ? "security" : resumeStep(steps, last);
  const reached = stored.reachedSteps;
  const skipped = stored.skippedSteps;
  return {
    step,
    completed,
    progress: {
      selectedPlatforms,
      reachedSteps: steps.filter(
        (candidate, index) =>
          index === 0 ||
          candidate === step ||
          (!completed &&
            (Array.isArray(reached)
              ? reached.includes(candidate)
              : index < steps.indexOf(step))),
      ),
      skippedSteps: steps.filter(
        (candidate): candidate is WizardOptionalStep =>
          candidate !== "platforms" &&
          candidate !== "finish" &&
          !completed &&
          Array.isArray(skipped) &&
          skipped.includes(candidate),
      ),
      deferred: !completed && stored.deferred === true,
    },
  };
}
