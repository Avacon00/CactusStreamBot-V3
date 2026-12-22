import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useLiveStreamStore } from "@/stores/useLiveStreamStore";
import { useHypeTrainStore } from "@/stores/useHypeTrainStore";
import { useOverlayStore } from "@/stores/useOverlayStore";
import type { PublisherContext } from "../types";
import { publishers, triggerCommercialBreakOverlay } from "./stream";
import { triggerHypeTrainOverlayTest } from "./hype-train";
import { gatewayService } from "@/services/gateway";
import { useUiStore } from "@/stores/useUiStore";

const streamInfoPub = publishers.find((p) => p.id === "pub:stream-info")!;
const commercialPub = publishers.find((p) => p.id === "pub:commercial-break")!;

beforeEach(() => {
  vi.useFakeTimers();
  useLiveStreamStore.getState().reset();
  useConnectionStore.setState((s) => ({
    ...s,
    twitch: {
      ...s.twitch,
      api: { state: "connected" },
    },
  }));
});

afterEach(() => {
  streamInfoPub.stop();
  commercialPub.stop();
  useLiveStreamStore.getState().reset();
  vi.useRealTimers();
});

it("synchronisiert den Hype Train beim Koppeln und veröffentlicht Fortschritt und Ende", async () => {
  const publisher = publishers.find((entry) => entry.id === "pub:hype-train")!;
  const initialOverlay = useOverlayStore.getState();
  let hasPairing = false;
  const publish = vi.fn();
  const expiresAtMs = Date.now() + 60_000;
  const event = { eventId: "begin", trainId: "train", atMs: Date.now(), level: 1, total: 300, progress: 300, goal: 500, expiresAtMs };
  try {
    publisher.start({ publish, isPaired: (route) => route === "hype-train" && hasPairing });
    useHypeTrainStore.getState().onEvent({ ...event, subscriptionType: "channel.hype_train.begin" });
    expect(publish).not.toHaveBeenCalled();

    hasPairing = true;
    useOverlayStore.setState({ pairings: [{ overlayId: "hype", route: "hype-train", token: "test", url: "test", storedAtMs: Date.now() }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenLastCalledWith("hype-train", { trainId: "train", active: true, level: 1, total: 300, progress: 300, goal: 500, expiresAtMs });

    useHypeTrainStore.getState().onEvent({ ...event, subscriptionType: "channel.hype_train.progress", level: 2, total: 600, progress: 100 });
    useHypeTrainStore.getState().onEvent({ ...event, subscriptionType: "channel.hype_train.begin" });
    useHypeTrainStore.getState().onEvent({ ...event, subscriptionType: "channel.hype_train.end", level: 2, total: 600, progress: 100 });
    useHypeTrainStore.getState().onEvent({ ...event, subscriptionType: "channel.hype_train.progress", level: 2, total: 600, progress: 100 });
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenNthCalledWith(2, "hype-train", { trainId: "train", active: true, level: 2, total: 600, progress: 100, goal: 500, expiresAtMs });
    expect(publish).toHaveBeenNthCalledWith(3, "hype-train", { trainId: "train", active: false, level: 2, total: 600, progress: 100, goal: 500, expiresAtMs: null });
    expect(publish).toHaveBeenCalledTimes(3);
  } finally {
    publisher?.stop();
    useOverlayStore.setState(initialOverlay);
    useHypeTrainStore.getState().reset();
  }
});

it("sendet den Hype-Train-Test nur an OBS und räumt ihn bei einem echten Start ab", async () => {
  const publisher = publishers.find((entry) => entry.id === "pub:hype-train")!;
  const initial = useUiStore.getState();
  const publish = vi.spyOn(gatewayService, "publish").mockResolvedValue(undefined);
  try {
    useUiStore.setState({ hypeTrainObsSoundEnabled: false });
    publisher.start({ publish: gatewayService.publish, isPaired: () => true });
    expect(await triggerHypeTrainOverlayTest()).toBe("started");
    expect(publish).toHaveBeenLastCalledWith("hype-train", expect.objectContaining({ active: true, isTest: true, soundEnabled: false }));
    expect(useHypeTrainStore.getState().active).toBe(false);
    expect(await triggerHypeTrainOverlayTest()).toBe("already-running");

    useHypeTrainStore.getState().onEvent({ eventId: "live", trainId: "live", atMs: Date.now(), level: 1, total: 5, goal: 500, subscriptionType: "channel.hype_train.begin" });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(publish).toHaveBeenLastCalledWith("hype-train", expect.objectContaining({ active: true, trainId: "live" }));
    expect(await triggerHypeTrainOverlayTest()).toBe("live");
  } finally {
    publisher?.stop();
    useUiStore.setState(initial);
    useHypeTrainStore.getState().reset();
    publish.mockRestore();
  }
});

it("lässt den OBS-Test nach zwölf Sekunden enden und kann ihn erneut starten", async () => {
  const publisher = publishers.find((entry) => entry.id === "pub:hype-train")!;
  const publish = vi.spyOn(gatewayService, "publish").mockResolvedValue(undefined);
  try {
    publisher.start({ publish: gatewayService.publish, isPaired: () => true });
    expect(await triggerHypeTrainOverlayTest()).toBe("started");
    await vi.advanceTimersByTimeAsync(8_000);
    expect(publish).toHaveBeenLastCalledWith("hype-train", expect.objectContaining({ isTest: true, level: 3 }));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(publish).toHaveBeenLastCalledWith("hype-train", expect.objectContaining({ active: false }));
    expect(await triggerHypeTrainOverlayTest()).toBe("started");
  } finally {
    publisher.stop();
    publish.mockRestore();
  }
});

describe("pub:stream-info", () => {
  it("publiziert aus dem zentralen useLiveStreamStore und setzt beim Offline-Wechsel auf {}", () => {
    const publish = vi.fn();
    const ctx: PublisherContext = {
      publish,
      isPaired: (route) => route === "stream-info",
    };

    useLiveStreamStore.getState().applyStreamInfo({
      live: true,
      startedAtMs: Date.now() - 120_000,
      title: "Cockpit Test",
      gameName: "Just Chatting",
      viewerCount: 84,
    });

    streamInfoPub.start(ctx);
    expect(publish).toHaveBeenCalledWith("stream-info", {
      title: "Cockpit Test",
      game: "Just Chatting",
      viewers: 84,
      uptime: 2,
    });

    publish.mockClear();
    useLiveStreamStore.getState().setStreamStatus(false);
    expect(publish).toHaveBeenCalledWith("stream-info", {});
  });

  it("publiziert nichts, wenn stream-info nicht gekoppelt oder Twitch-API getrennt ist", () => {
    const publish = vi.fn();
    useLiveStreamStore.getState().applyStreamInfo({
      live: true,
      startedAtMs: Date.now() - 60_000,
      title: "Hidden",
      gameName: "Indie",
      viewerCount: 5,
    });

    useConnectionStore.setState((s) => ({
      ...s,
      twitch: { ...s.twitch, api: { state: "disconnected" } },
    }));

    streamInfoPub.start({
      publish,
      isPaired: () => true,
    });
    expect(publish).not.toHaveBeenCalled();

    streamInfoPub.stop();
    useConnectionStore.setState((s) => ({
      ...s,
      twitch: { ...s.twitch, api: { state: "connected" } },
    }));
    streamInfoPub.start({
      publish,
      isPaired: () => false,
    });
    expect(publish).not.toHaveBeenCalled();
  });
});

describe("pub:stream-info resync (nach einem Overlay-Test)", () => {
  it("sendet bei laufendem Stream die echten Werte erneut, auch ohne Änderung", () => {
    const publish = vi.fn();
    useLiveStreamStore.getState().applyStreamInfo({ live: true, startedAtMs: Date.now() - 120_000, title: "Echt", gameName: "Just Chatting", viewerCount: 84 });
    streamInfoPub.start({ publish, isPaired: (route) => route === "stream-info" });
    publish.mockClear();
    streamInfoPub.resync?.("stream-info");
    expect(publish).toHaveBeenCalledWith("stream-info", { title: "Echt", game: "Just Chatting", viewers: 84, uptime: 2 });
  });

  it("sendet offline einen leeren Zustand statt stehengebliebener Beispieldaten", () => {
    const publish = vi.fn();
    streamInfoPub.start({ publish, isPaired: (route) => route === "stream-info" });
    publish.mockClear();
    streamInfoPub.resync?.("stream-info");
    expect(publish).toHaveBeenCalledWith("stream-info", {});
  });

  it("ignoriert fremde Routen und fehlende Kopplung", () => {
    const publish = vi.fn();
    streamInfoPub.start({ publish, isPaired: () => false });
    publish.mockClear();
    streamInfoPub.resync?.("stream-info");
    streamInfoPub.resync?.("goals");
    expect(publish).not.toHaveBeenCalled();
  });
});

describe("pub:commercial-break", () => {
  it("zählt die Werbepause sekündlich bis 0 herunter, damit sich das Overlay automatisch ausblendet", () => {
    const publish = vi.fn();
    commercialPub.start({
      publish,
      isPaired: (route) => route === "commercial-break",
    });

    triggerCommercialBreakOverlay(3, "Kurz Werbung");
    expect(publish).toHaveBeenLastCalledWith("commercial-break", {
      secondsLeft: 3,
      message: "Kurz Werbung",
    });

    vi.advanceTimersByTime(1000);
    expect(publish).toHaveBeenLastCalledWith("commercial-break", {
      secondsLeft: 2,
      message: "Kurz Werbung",
    });

    vi.advanceTimersByTime(1000);
    expect(publish).toHaveBeenLastCalledWith("commercial-break", {
      secondsLeft: 1,
      message: "Kurz Werbung",
    });

    vi.advanceTimersByTime(1000);
    expect(publish).toHaveBeenLastCalledWith("commercial-break", {
      secondsLeft: 0,
    });

    const callCountAtZero = publish.mock.calls.length;
    vi.advanceTimersByTime(2000);
    expect(publish.mock.calls.length).toBe(callCountAtZero);
  });
});
