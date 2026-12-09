import { afterEach, expect, it, vi } from "vitest";
import type { TtsJob } from "@cactus/contracts";
import { playInWebview, playObsAudio } from "./routing";

const { publish, audioStatus, warning } = vi.hoisted(() => ({ publish: vi.fn(), audioStatus: vi.fn(), warning: vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ toast: { warning } }));
vi.mock("@/services/gateway", () => ({ gatewayService: { publish, audioStatus } }));
vi.mock("@/services/database", () => ({ settingsRepo: {} }));

const audio = { blob: new Blob(["sample"]), mime: "audio/wav", base64: "YWJj" };
const job: TtsJob = {
  jobId: "job", text: "Probe", state: "speaking", source: "preview", providerId: "system",
  route: "obs-source", queuedAtMs: 0,
};

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("OBS-TTS wartet auf das bestätigte Wiedergabeende", async () => {
  vi.useFakeTimers();
  publish.mockResolvedValue(undefined);
  audioStatus.mockResolvedValueOnce({ jobId: "job", state: "claimed" })
    .mockResolvedValueOnce({ jobId: "job", state: "playing" })
    .mockResolvedValueOnce({ jobId: "job", state: "done" });
  const done = vi.fn();
  const playback = playObsAudio(job, audio, new AbortController().signal).then(done);
  await vi.advanceTimersByTimeAsync(350);
  expect(publish).toHaveBeenCalledExactlyOnceWith("audio", expect.objectContaining({ action: "play", jobId: "job" }));
  expect(audioStatus).toHaveBeenCalledTimes(2);
  expect(done).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(350);
  await playback;
  expect(done).toHaveBeenCalledTimes(1);
});

it("OBS-TTS-Abbruch stoppt nur die aktuelle Job-ID", async () => {
  vi.useFakeTimers();
  publish.mockResolvedValue(undefined);
  audioStatus.mockResolvedValue({ jobId: "job", state: "playing" });
  const controller = new AbortController();
  const playback = playObsAudio(job, audio, controller.signal);
  const cancelled = expect(playback).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  await vi.advanceTimersByTimeAsync(350);
  await cancelled;
  expect(publish.mock.calls).toHaveLength(2);
  expect(publish).toHaveBeenLastCalledWith("audio", { action: "stop", jobId: "job" });
});

it("lokale TTS wartet auf die gewählte Audioausgabe vor dem Abspielen", async () => {
  let confirm: () => void = () => undefined;
  const switchDevice = new Promise<void>((resolve) => { confirm = resolve; });
  const setSinkId = vi.fn(() => switchDevice);
  const play = vi.fn(async () => undefined);
  const element = new EventTarget();
  vi.stubGlobal("Audio", class {
    constructor() { return Object.assign(element, { setSinkId, play, pause: vi.fn() }); }
  });
  const playback = playInWebview(audio, 0.6, "headset");
  expect(setSinkId).toHaveBeenCalledExactlyOnceWith("headset");
  expect(play).not.toHaveBeenCalled();
  confirm();
  await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
  element.dispatchEvent(new Event("ended"));
  expect(await playback.finished).toEqual({ kind: "ended" });
});

it("lokale TTS meldet den Standardausgang, wenn der Gerätewechsel scheitert", async () => {
  const setSinkId = vi.fn(async () => { throw new Error("device disconnected"); });
  const play = vi.fn(async () => undefined);
  const element = new EventTarget();
  vi.stubGlobal("Audio", class {
    constructor() { return Object.assign(element, { setSinkId, play, pause: vi.fn() }); }
  });
  const playback = playInWebview(audio, 0.6, "disconnected-device");
  await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
  expect(warning).toHaveBeenCalledWith(expect.stringMatching(/Standard|default/i));
  element.dispatchEvent(new Event("ended"));
  expect(await playback.finished).toEqual({ kind: "ended" });
});
