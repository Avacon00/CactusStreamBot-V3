import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MAX_PENDING_TTS_JOBS, TtsQueue, type StartSpeak, type TtsAcceptOptions, type TtsExecutionResult } from "./queue";

vi.mock("@/services/database", () => ({ newId: () => crypto.randomUUID() }));

function request(userId: string): TtsAcceptOptions {
  return { text: "Test", source: "command", route: "local-preview", providerId: "piper",
    requestedBy: { userId, displayName: userId } };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("TTS begrenzt Nutzer und Kapazität, lässt wartende Jobs verfallen und erholt sich vom Timeout", async () => {
  const queue = new TtsQueue();
  let finishFirst: (result: TtsExecutionResult) => void = () => undefined;
  const firstExecution = new Promise<TtsExecutionResult>((resolve) => { finishFirst = resolve; });
  const stop = vi.fn();
  const start = vi.fn<StartSpeak>(() => ({ finished: Promise.resolve({ state: "done" }), stop }))
    .mockReturnValueOnce({ finished: firstExecution, stop });
  queue.configure(start);
  const terminal = vi.fn();
  queue.onTerminal(terminal);

  const first = queue.accept(request("first"));
  const duplicate = queue.accept(request("first"));
  expect(duplicate).toMatchObject({ state: "failed", error: expect.stringContaining("already pending") });
  const waiting = Array.from({ length: MAX_PENDING_TTS_JOBS - 1 }, (_, index) => queue.accept(request(`user-${index}`)));
  const rejected = queue.accept(request("overflow"));
  expect(rejected).toMatchObject({ state: "failed", error: "TTS queue is full" });
  expect(start).toHaveBeenCalledTimes(1);
  const status = (id: string) => queue.getSnapshot().jobs.find((job) => job.jobId === id)?.state;
  await vi.advanceTimersByTimeAsync(119_999);
  expect(status(waiting[0]!.jobId)).toBe("queued");
  await vi.advanceTimersByTimeAsync(1);
  expect(waiting.every((job) => status(job.jobId) === "failed")).toBe(true);
  expect(start).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(120_000);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(status(first.jobId)).toBe("failed");
  expect(terminal).toHaveBeenCalledWith(expect.objectContaining({ jobId: first.jobId, error: "TTS execution timed out" }));
  const next = queue.accept(request("first"));
  await Promise.resolve();
  expect(status(next.jobId)).toBe("done");
  finishFirst({ state: "done" });
  await Promise.resolve();
  expect(status(first.jobId)).toBe("failed");
  expect(queue.getSnapshot().activeJobId).toBeNull();
});
