import type { HypeTrainOverlayState } from "@cactus/contracts";
import { gatewayService } from "@/services/gateway";
import { useHypeTrainStore } from "@/stores/useHypeTrainStore";
import { useOverlayStore, type StoredPairing } from "@/stores/useOverlayStore";
import { useUiStore } from "@/stores/useUiStore";
import type { OverlayPublisher } from "../types";
import { overlayEventScheduler } from "../event-scheduler";

export const HYPE_TRAIN_TEST_DURATION_MS = 12_000;
export const HYPE_TRAIN_TEST_STAGES = [
  [0, 1, 120, 120, 500],
  [2500, 1, 375, 375, 500],
  [5000, 2, 700, 200, 1000],
  [8000, 3, 1750, 250, 1500],
] as const;

type TestResult = "started" | "live" | "already-running" | "unavailable";
type TestRun = { snapshot: HypeTrainOverlayState; timers: ReturnType<typeof setTimeout>[] };

let startTest: (() => Promise<TestResult>) | null = null;

export async function triggerHypeTrainOverlayTest(): Promise<TestResult> {
  return startTest ? startTest() : "unavailable";
}

function twitchState(): HypeTrainOverlayState {
  const { trainId, active, level, total, progress, goal, expiresAtMs } = useHypeTrainStore.getState();
  return { trainId, active: active && (expiresAtMs === null || expiresAtMs > Date.now()), level, total, progress, goal, expiresAtMs };
}

function pairingToken(pairings: StoredPairing[]): string | undefined {
  return (pairings.find((pairing) => pairing.route === "hype-train") ??
    pairings.find((pairing) => pairing.route === "remote"))?.token;
}

export function createHypeTrainPublisher(): OverlayPublisher {
  let stop: (() => void) | null = null;
  let pending = Promise.resolve();
  let sequence = 0;

  return {
    id: "pub:hype-train",
    start(ctx) {
      if (stop !== null) return;
      let running = true;
      let test: TestRun | null = null;
      let wasLive = false;

      function clearTest(): void {
        test?.timers.forEach(clearTimeout);
        test = null;
      }

      function send(snapshot: HypeTrainOverlayState, run: TestRun | null, confirm = false): Promise<boolean> {
        if (!running || !ctx.isPaired("hype-train")) return Promise.resolve(false);
        // The gateway assigns generations as requests arrive. Serialize snapshots
        // and skip queued test frames as soon as live Twitch activity supersedes them.
        const result = pending.then(async () => {
          if (!running || !ctx.isPaired("hype-train") || (run !== null && test !== run)) return false;
          const soundEnabled = useUiStore.getState().hypeTrainObsSoundEnabled;
          const payload = { ...snapshot, ...(soundEnabled === null ? {} : { soundEnabled }) };
          if (confirm) await gatewayService.publish("hype-train", payload);
          else await ctx.publish("hype-train", payload);
          return true;
        });
        pending = result.then(() => undefined, () => undefined);
        return result;
      }

      function publish(): void {
        const live = twitchState();
        if (live.active) clearTest();
        const liveOnSource = live.active && ctx.isPaired("hype-train");
        if (liveOnSource) overlayEventScheduler.reserve("hype", (live.expiresAtMs ?? Date.now() + 300_000) + 2100);
        else if (wasLive) overlayEventScheduler.reserve("hype", ctx.isPaired("hype-train") ? Date.now() + 2100 : null);
        wasLive = liveOnSource;
        void send(test?.snapshot ?? live, test);
      }

      startTest = async () => {
        if (twitchState().active) return "live";
        if (test !== null) return "already-running";
        if (!ctx.isPaired("hype-train")) return "unavailable";

        const now = Date.now();
        const run: TestRun = {
          snapshot: {
            trainId: `test-${now}-${++sequence}`, active: true, isTest: true,
            level: 1, total: 120, progress: 120, goal: 500, expiresAtMs: now + HYPE_TRAIN_TEST_DURATION_MS,
          },
          timers: [],
        };
        test = run;
        try {
          if (!await send(run.snapshot, run, true) || test !== run) {
            if (test === run) clearTest();
            return twitchState().active ? "live" : "unavailable";
          }
        } catch (error) {
          if (test === run) clearTest();
          throw error;
        }
        const elapsed = Date.now() - now;
        for (const [delay, level, total, progress, goal] of HYPE_TRAIN_TEST_STAGES.slice(1)) {
          run.timers.push(setTimeout(() => {
            if (test !== run) return;
            run.snapshot = { ...run.snapshot, level, total, progress, goal };
            publish();
          }, Math.max(0, delay - elapsed)));
        }
        run.timers.push(setTimeout(() => {
          if (test !== run) return;
          clearTest();
          publish();
        }, Math.max(0, HYPE_TRAIN_TEST_DURATION_MS - elapsed)));
        return "started";
      };

      const unsubscribeTrain = useHypeTrainStore.subscribe(publish);
      const unsubscribeUi = useUiStore.subscribe((current, previous) => {
        if (current.hypeTrainObsSoundEnabled !== previous.hypeTrainObsSoundEnabled) publish();
      });
      const unsubscribeOverlay = useOverlayStore.subscribe((current, previous) => {
        const gateway = current.gateway;
        const restarted = gateway?.running && (!previous.gateway?.running ||
          gateway.startedAt !== previous.gateway.startedAt || gateway.port !== previous.gateway.port);
        if (restarted || pairingToken(current.pairings) !== pairingToken(previous.pairings)) {
          // The pairing store writes localStorage after notifying subscribers.
          queueMicrotask(publish);
        }
      });
      stop = () => {
        running = false;
        overlayEventScheduler.reserve("hype", null);
        clearTest();
        unsubscribeTrain();
        unsubscribeUi();
        unsubscribeOverlay();
        startTest = null;
        stop = null;
      };
      publish();
    },
    stop() {
      stop?.();
    },
  };
}
