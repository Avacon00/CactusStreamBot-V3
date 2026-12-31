// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it.each([["ended", "done"], ["error", "failed"]])("gibt nach %s die Audiodaten frei", async (event, action) => {
  const page = readFileSync("src-tauri/assets/overlays/audio.html", "utf8");
  const script = new DOMParser().parseFromString(page, "text/html").querySelector("script:not([src])")!.textContent!;
  expect(script).toBeTruthy();
  const player = document.createElement("audio");
  player.id = "player";
  document.body.append(player);
  vi.spyOn(player, "play").mockResolvedValue();
  vi.spyOn(player, "pause").mockImplementation(() => {});
  const load = vi.spyOn(player, "load").mockImplementation(() => {});
  const overlay = { onState: (_data: unknown) => {}, postControl: vi.fn(async () => ({})), setText: vi.fn(), start: vi.fn() };
  vi.stubGlobal("CactusOverlay", overlay);
  const listener = vi.spyOn(document, "addEventListener");
  window.eval(script!);
  const boot = listener.mock.calls.find(([name]) => name === "DOMContentLoaded")![1] as EventListener;
  document.removeEventListener("DOMContentLoaded", boot);
  boot(new Event("DOMContentLoaded"));
  const job = { action: "play", jobId: "test", wavBase64: "AAAA" };
  overlay.onState(job);
  await Promise.resolve();
  expect(player.hasAttribute("src")).toBe(true);
  player.dispatchEvent(new Event(event));
  expect(player.hasAttribute("src")).toBe(false);
  expect(load).toHaveBeenCalledOnce();
  expect(overlay.postControl).toHaveBeenLastCalledWith({ jobId: "test", action });
  overlay.onState(job);
  expect(player.play).toHaveBeenCalledOnce();
});
