// @vitest-environment jsdom
/**
 * App-Fenster-Player: beide Seiten des postMessage-Protokolls — die App-Klasse
 * (app-player.ts) und das Skript der Gateway-Seite (app-player.html).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { gatewayService } from "@/services/gateway";
import { AppFramePlayer, loadAppPlayerApi } from "./app-player";

vi.mock("@/services/gateway", () => ({ gatewayService: { getInfo: vi.fn() } }));

const PAGE = "http://localhost:18455/player";
const ORIGIN = "http://localhost:18455";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function mountPlayer(events: ConstructorParameters<typeof AppFramePlayer>[1]["events"]) {
  const mount = document.createElement("div");
  document.body.appendChild(mount);
  const player = new AppFramePlayer(mount, { events }, PAGE);
  const frame = document.querySelector("iframe")!;
  const sent = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => undefined);
  const reply = (data: Record<string, unknown>, origin = ORIGIN, source: unknown = frame.contentWindow) =>
    window.dispatchEvent(new MessageEvent("message", {
      data: { type: "cactus-player-event", videoId: null, ...data }, origin, source: source as Window,
    }));
  return { player, frame, sent, reply };
}

it("lädt die Gateway-Seite über localhost und verweigert ein gestopptes Gateway", async () => {
  vi.mocked(gatewayService.getInfo).mockResolvedValueOnce({ running: true, baseUrl: "http://127.0.0.1:18457", instanceId: "i" });
  const api = await loadAppPlayerApi();
  const mount = document.createElement("div");
  document.body.appendChild(mount);
  new api.Player(mount, {});
  const frame = document.querySelector("iframe")!;
  expect(frame.src).toBe("http://localhost:18457/player");
  expect(frame.allow).toContain("autoplay");

  vi.mocked(gatewayService.getInfo).mockResolvedValueOnce({ running: false, instanceId: "i" });
  await expect(loadAppPlayerApi()).rejects.toThrow("app-player-gateway-stopped");
});

it("meldet sich an, gibt Befehle weiter und nimmt nur Ereignisse der eigenen Seite zum aktuellen Titel an", () => {
  const events = { onReady: vi.fn(), onStateChange: vi.fn(), onError: vi.fn(), onAutoplayBlocked: vi.fn() };
  const { player, frame, sent, reply } = mountPlayer(events);
  frame.dispatchEvent(new Event("load"));
  expect(sent).toHaveBeenLastCalledWith({ type: "cactus-player", cmd: "init" }, ORIGIN);

  reply({ event: "ready" }, "https://example.com");
  reply({ event: "ready" }, ORIGIN, window);
  expect(events.onReady).not.toHaveBeenCalled();
  reply({ event: "ready" });
  reply({ event: "ready" });
  expect(events.onReady).toHaveBeenCalledTimes(1);

  player.loadVideoById({ videoId: "M7lc1UVf-VE" });
  expect(sent).toHaveBeenLastCalledWith({ type: "cactus-player", cmd: "load", videoId: "M7lc1UVf-VE" }, ORIGIN);
  player.setVolume(30);
  expect(player.getVolume()).toBe(30);

  reply({ event: "state", data: 0, videoId: "alterTitel0" });
  expect(events.onStateChange).not.toHaveBeenCalled();
  reply({ event: "status", videoId: "M7lc1UVf-VE", duration: 200, position: 12, volume: 28 });
  expect([player.getDuration(), player.getCurrentTime(), player.getVolume()]).toEqual([200, 12, 28]);
  reply({ event: "state", data: 1, videoId: "M7lc1UVf-VE" });
  reply({ event: "error", data: 153, videoId: "M7lc1UVf-VE" });
  reply({ event: "blocked", videoId: "M7lc1UVf-VE" });
  expect(events.onStateChange).toHaveBeenCalledWith({ data: 1, target: player });
  expect(events.onError).toHaveBeenCalledWith({ data: 153, target: player });
  expect(events.onAutoplayBlocked).toHaveBeenCalled();

  player.destroy();
  expect(document.querySelector("iframe")).toBeNull();
  reply({ event: "state", data: 0, videoId: "M7lc1UVf-VE" });
  expect(events.onStateChange).toHaveBeenCalledTimes(1);
});

it("app-player.html hört nur auf die App und steuert den YouTube-Player", () => {
  const html = readFileSync(path.resolve(import.meta.dirname, "../../../src-tauri/assets/overlays/app-player.html"), "utf8");
  const script = new DOMParser().parseFromString(html, "text/html").querySelector("script:not([src])")!.textContent!;
  const posted: Array<[Record<string, unknown>, string]> = [];
  const parent = { postMessage: (message: Record<string, unknown>, origin: string) => posted.push([message, origin]) };
  let listener: (event: unknown) => void = () => undefined;
  const yt = { loadVideoById: vi.fn(), playVideo: vi.fn(), pauseVideo: vi.fn(), setVolume: vi.fn(),
    getDuration: () => 100, getCurrentTime: () => 5, getVolume: () => 40 };
  let options!: { events: Record<string, (event?: { data: number }) => void> };
  const fakeWindow = {
    parent,
    addEventListener: (_type: string, handler: (event: unknown) => void) => { listener = handler; },
    setInterval: () => 0,
    YT: { Player: function (_id: string, opts: typeof options) { options = opts; return yt; } },
    onYouTubeIframeAPIReady: undefined as undefined | (() => void),
  };
  const fakeDocument = { createElement: () => ({}), head: { appendChild: () => undefined } };
  new Function("window", "document", script)(fakeWindow, fakeDocument);
  const send = (data: Record<string, unknown>, origin = "tauri://localhost", source: unknown = parent) =>
    listener({ data: { type: "cactus-player", ...data }, origin, source });

  fakeWindow.onYouTubeIframeAPIReady!();
  options.events.onReady!();
  expect(posted).toEqual([]);
  send({ cmd: "init" }, "https://example.com");
  send({ cmd: "init" }, "tauri://localhost", {});
  expect(posted).toEqual([]);
  send({ cmd: "init" });
  expect(posted.at(-1)).toEqual([expect.objectContaining({ event: "ready" }), "tauri://localhost"]);

  send({ cmd: "load", videoId: "<script>" });
  send({ cmd: "load", videoId: "M7lc1UVf-VE" }, "https://example.com");
  expect(yt.loadVideoById).not.toHaveBeenCalled();
  send({ cmd: "load", videoId: "M7lc1UVf-VE" });
  send({ cmd: "volume", volume: 20 });
  send({ cmd: "pause" });
  expect(yt.loadVideoById).toHaveBeenCalledWith("M7lc1UVf-VE");
  expect(yt.setVolume).toHaveBeenCalledWith(20);
  expect(yt.pauseVideo).toHaveBeenCalled();

  options.events.onError!({ data: 153 });
  expect(posted.at(-1)![0]).toMatchObject({ event: "error", data: 153, videoId: "M7lc1UVf-VE", duration: 100 });
});
