import { afterEach, expect, it, vi } from "vitest";
import { createOverlayEventScheduler, OVERLAY_QUEUE } from "./event-scheduler";

afterEach(() => vi.useRealTimers());

it("zieht einen Raid vor und gibt den wartenden Clip erst nach dem Hype Train frei", async () => {
  vi.useFakeTimers();
  const scheduler = createOverlayEventScheduler(() => ({ enabled: true, priorities: { raid: 5, hype: 3, ad: 4, alerts: 2, clip: 1 } }));
  const sent: string[] = [];
  scheduler.reserve("hype", Date.now() + 20_000);
  void scheduler.submit("clip", () => { sent.push("clip"); });
  void scheduler.submit("raid", () => { sent.push("raid"); }, 5000);
  await vi.advanceTimersByTimeAsync(0);
  expect(sent).toEqual(["raid"]);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(sent).toEqual(["raid"]);
  scheduler.reserve("hype", null);
  await vi.advanceTimersByTimeAsync(0);
  expect(sent).toEqual(["raid", "clip"]);
});

const rules = () => ({ enabled: true, priorities: { raid: 5, hype: 3, ad: 4, alerts: 2, clip: 1 } });

/** Reiht ein und merkt sich, was lief und was abgewiesen wurde. */
function queueUp(scheduler: ReturnType<typeof createOverlayEventScheduler>) {
  const ran: string[] = [];
  const refused: string[] = [];
  const add = (kind: "raid" | "alerts" | "clip", name: string) =>
    void scheduler.submit(kind, () => { ran.push(name); }).catch(() => refused.push(name));
  return { ran, refused, add };
}

it("hält höchstens eine feste Zahl wartender Ereignisse und verdrängt die unwichtigsten zuerst (Audit M6)", async () => {
  vi.useFakeTimers();
  const scheduler = createOverlayEventScheduler(rules);
  const { ran, refused, add } = queueUp(scheduler);
  scheduler.reserve("raid", Date.now() + 60_000);
  add("clip", "clip-alt");
  for (let i = 0; i < OVERLAY_QUEUE.maxJobs - 1; i += 1) add("alerts", `alert-${i}`);
  add("alerts", "alert-neu"); // verdrängt den Clip
  add("clip", "clip-zu-viel"); // hat selbst die niedrigste Stufe
  await vi.advanceTimersByTimeAsync(0);
  expect(refused).toEqual(["clip-alt", "clip-zu-viel"]);
  scheduler.reserve("raid", null);
  await vi.advanceTimersByTimeAsync(0);
  expect(ran).toHaveLength(OVERLAY_QUEUE.maxJobs);
  expect(ran).toContain("alert-neu");
});

it("startet nach langer Wartezeit nichts Altes mehr (Audit M6)", async () => {
  vi.useFakeTimers();
  const scheduler = createOverlayEventScheduler(rules);
  const { ran, refused, add } = queueUp(scheduler);
  scheduler.reserve("raid", Date.now() + OVERLAY_QUEUE.maxAgeMs + 10_000);
  add("alerts", "alt");
  await vi.advanceTimersByTimeAsync(OVERLAY_QUEUE.maxAgeMs + 1_000);
  add("alerts", "frisch");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(ran).toEqual(["frisch"]);
  expect(refused).toEqual(["alt"]);
});
