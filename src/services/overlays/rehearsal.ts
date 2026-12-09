import type { OverlayRoute } from "@cactus/contracts";
import { prepareTestAlert, publishPreparedTestAlert } from "@/hooks/use-overlays";
import { gatewayService, isStalePairing } from "@/services/gateway";
import { useOverlayStore } from "@/stores/useOverlayStore";
import { HYPE_TRAIN_TEST_DURATION_MS, HYPE_TRAIN_TEST_STAGES, triggerHypeTrainOverlayTest } from "./pub/hype-train";

export const REHEARSAL_STEPS = ["follow", "gift", "hype", "raid", "clip"] as const;
export type RehearsalStep = typeof REHEARSAL_STEPS[number];
export type RehearsalTarget = "preview" | "obs";
export type RehearsalProblem = "unpaired" | "live" | "already-running" | "unavailable";

const STEP_ROUTE: Record<RehearsalStep, OverlayRoute> = {
  follow: "alerts", gift: "alerts", raid: "alerts", hype: "hype-train", clip: "clip-replay",
};
const CLIP_MS = 4000;
const OBS_BUFFER_MS = 2000;

export interface RehearsalFrame {
  url: string;
  payload: Record<string, unknown>;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { signal.removeEventListener("abort", cancel); resolve(); }, ms);
    function cancel(): void {
      clearTimeout(timeout);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export async function runRehearsalStep(
  step: RehearsalStep,
  target: RehearsalTarget,
  title: string,
  message: string,
  show: (frame: RehearsalFrame) => void,
  signal: AbortSignal,
): Promise<RehearsalProblem | null> {
  signal.throwIfAborted();
  const { gateway, pairings } = useOverlayStore.getState();
  if (!gateway?.running || !gateway.baseUrl) return "unavailable";
  const route = STEP_ROUTE[step];
  const pairing = pairings.find(item => item.route === route && !isStalePairing(item, gateway));
  if (target === "obs" && !pairing) return "unpaired";

  const url = pairing ? new URL(pairing.url) : new URL("/preview/" + route, gateway.baseUrl);
  url.hash = "rehearsal";
  const preview = (payload: Record<string, unknown>): void => show({ url: url.href, payload });
  const buffer = target === "obs" ? OBS_BUFFER_MS : 650;

  if (step === "hype") {
    if (target === "obs") {
      const result = await triggerHypeTrainOverlayTest();
      if (result !== "started") return result;
      await wait(HYPE_TRAIN_TEST_DURATION_MS + buffer, signal);
    } else {
      const trainId = crypto.randomUUID();
      const start = Date.now();
      const expiresAtMs = start + HYPE_TRAIN_TEST_DURATION_MS;
      for (const [at, level, total, progress, goal] of HYPE_TRAIN_TEST_STAGES) {
        if (at > 0) await wait(Math.max(0, start + at - Date.now()), signal);
        preview({ trainId, active: true, isTest: true, level, total, progress, goal, expiresAtMs });
      }
      await wait(Math.max(0, expiresAtMs - Date.now()), signal);
      preview({ active: false });
      await wait(700, signal);
    }
  } else if (step === "clip") {
    const payload = { isTest: true, testId: crypto.randomUUID(), expiresAtMs: Date.now() + CLIP_MS + OBS_BUFFER_MS, message };
    if (target === "obs") await gatewayService.publish(route, payload);
    else preview(payload);
    await wait(CLIP_MS + buffer, signal);
  } else {
    const alert = await prepareTestAlert(step, title, message);
    signal.throwIfAborted();
    if (target === "obs") await publishPreparedTestAlert(alert);
    else {
      const entry = pairing ? alert : { ...alert, soundFile: undefined, imageFile: undefined, videoFile: undefined, videoOnly: false, layout: undefined, title: alert.title || title };
      preview({ alerts: [entry] });
    }
    const configured = Number(pairing ? url.searchParams.get("duration") : null);
    await wait((configured >= 2000 && configured <= 30_000 ? configured : alert.durationMs) + buffer, signal);
  }

  return null;
}
