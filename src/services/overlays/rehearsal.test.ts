import { afterEach, expect, it, vi } from "vitest";
import { gatewayService } from "@/services/gateway";
import { useOverlayStore } from "@/stores/useOverlayStore";
import { runRehearsalStep } from "./rehearsal";

const initial = useOverlayStore.getState();
afterEach(() => { useOverlayStore.setState(initial); vi.restoreAllMocks(); vi.useRealTimers(); });

it("spielt den Clip lokal ohne Pairing ab und sendet für OBS nur an eine gekoppelte Quelle", async () => {
  vi.useFakeTimers();
  useOverlayStore.setState({ gateway: { running: true, baseUrl: "http://127.0.0.1:18455" }, pairings: [] });
  const show = vi.fn();
  const publish = vi.spyOn(gatewayService, "publish").mockResolvedValue(undefined);
  const signal = new AbortController().signal;
  const local = runRehearsalStep("clip", "preview", "Clip", "Test", show, signal);
  await vi.advanceTimersByTimeAsync(5000);
  await expect(local).resolves.toBeNull();
  expect(show).toHaveBeenCalledWith(expect.objectContaining({
    url: "http://127.0.0.1:18455/preview/clip-replay#rehearsal",
    payload: expect.objectContaining({ isTest: true, message: "Test" }),
  }));
  expect(publish).not.toHaveBeenCalled();
  await expect(runRehearsalStep("clip", "obs", "Clip", "Test", show, signal)).resolves.toBe("unpaired");
  const url = "http://127.0.0.1:18455/overlay/clip-replay?token=test";
  useOverlayStore.setState({ pairings: [{ overlayId: "clip", route: "clip-replay", token: "test", url, storedAtMs: 0 }] });
  const obs = runRehearsalStep("clip", "obs", "Clip", "Test", show, signal);
  await vi.advanceTimersByTimeAsync(6000);
  await expect(obs).resolves.toBeNull();
  expect(publish).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenCalledWith("clip-replay", expect.objectContaining({ isTest: true, message: "Test" }));
});
