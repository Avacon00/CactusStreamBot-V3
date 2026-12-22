import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayRoute } from "@cactus/contracts";

const { publish, findToken, publishEvent, triggerCommercial, resync, publishQueueNow } = vi.hoisted(() => ({
  publish: vi.fn<(route: string, data: unknown) => Promise<void>>(),
  findToken: vi.fn<(route: string) => string | null>(),
  publishEvent: vi.fn(),
  triggerCommercial: vi.fn(),
  resync: vi.fn<(route: string) => Promise<void>>(),
  publishQueueNow: vi.fn<() => Promise<void>>(),
}));

vi.mock("@/services/gateway", () => ({ gatewayService: { publish }, findTokenForRoute: findToken }));
vi.mock("@/services/kofi", () => ({ kofiService: { publishEvent } }));
vi.mock("@/hooks/use-overlays", () => ({ publishSongQueueNow: publishQueueNow }));
vi.mock("./pub/stream", () => ({ triggerCommercialBreakOverlay: triggerCommercial }));
vi.mock("./registry", () => ({ resyncOverlayRoute: resync }));

import { OVERLAY_TEST_ROUTES, TEST_VIEW_MS, hasOverlayTest, restoresRealState, sendOverlayTest } from "./test-send";

const route = (value: string): OverlayRoute => value as OverlayRoute;
const payloadOf = (target: string): Record<string, unknown> => {
  const call = publish.mock.calls.find(([r]) => r === target);
  return (call?.[1] ?? {}) as Record<string, unknown>;
};

beforeEach(() => {
  vi.useFakeTimers();
  publish.mockReset().mockResolvedValue(undefined);
  findToken.mockReset().mockReturnValue("token");
  publishEvent.mockReset().mockResolvedValue(undefined);
  triggerCommercial.mockReset();
  resync.mockReset().mockResolvedValue(undefined);
  publishQueueNow.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Overlay-Test: Umfang", () => {
  it("deckt alle Bild-Overlays ab, außer Alerts und Hype Train (eigene Tests) und den reinen Audio-Quellen", () => {
    for (const covered of ["shoutout", "raid-outgoing", "stream-info", "goals", "subathon", "poll-prediction", "session-recap", "community", "channel-points", "fusion-chat", "kofi", "song-queue", "clip-replay", "commercial-break", "emote-gigantify", "audio-visualizer"]) {
      expect(hasOverlayTest(route(covered)), covered).toBe(true);
    }
    for (const left of ["alerts", "hype-train", "audio", "music"]) expect(hasOverlayTest(route(left)), left).toBe(false);
  });

  it("wirft für Routen ohne Test, statt etwas zu erfinden", async () => {
    await expect(sendOverlayTest(route("music"))).rejects.toThrow(/no overlay test/);
    expect(publish).not.toHaveBeenCalled();
  });
});

describe("Overlay-Test: ohne Kopplung", () => {
  it("sendet nichts und meldet 'unpaired'", async () => {
    findToken.mockReturnValue(null);
    for (const target of OVERLAY_TEST_ROUTES) expect(await sendOverlayTest(target), target).toBe("unpaired");
    expect(publish).not.toHaveBeenCalled();
    expect(publishEvent).not.toHaveBeenCalled();
    expect(triggerCommercial).not.toHaveBeenCalled();
  });
});

describe("Overlay-Test: Beispieldaten", () => {
  it("Ereignis-Overlays senden einmal und kommen ohne Wiederherstellung aus", async () => {
    expect(await sendOverlayTest(route("raid-outgoing"))).toBe("sent");
    expect(payloadOf("raid-outgoing")).toMatchObject({ target: "CactusFriend", viewers: 42 });
    expect(await sendOverlayTest(route("shoutout"))).toBe("sent");
    expect(payloadOf("shoutout")).toMatchObject({ displayName: "CactusFriend" });
    expect(await sendOverlayTest(route("emote-gigantify"))).toBe("sent");
    expect(payloadOf("emote-gigantify")).toMatchObject({ durationMs: 6000 });
    expect(await sendOverlayTest(route("clip-replay"))).toBe("sent");
    expect(payloadOf("clip-replay")).toMatchObject({ isTest: true });
    expect(payloadOf("clip-replay")).not.toHaveProperty("clipUrl");
    await vi.advanceTimersByTimeAsync(TEST_VIEW_MS * 2);
    expect(resync).not.toHaveBeenCalled();
  });

  it("die Werbepause zählt über den echten Publisher herunter (der Renderer tickt nicht selbst)", async () => {
    expect(await sendOverlayTest(route("commercial-break"))).toBe("sent");
    expect(triggerCommercial).toHaveBeenCalledWith(15, expect.any(String));
    expect(publish).not.toHaveBeenCalledWith("commercial-break", expect.anything());
  });

  it("Ko-fi bekommt ein Beispiel ohne Betrag und ohne Währung", async () => {
    await sendOverlayTest(route("kofi"));
    const event = publishEvent.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(event).toMatchObject({ type: "donation", from: expect.any(String) });
    expect(event).not.toHaveProperty("amount");
    expect(JSON.stringify(event)).not.toMatch(/\d\s?(€|\$|EUR|USD)/);
  });

  it("jedes Zustands-Overlay bekommt Daten in der Form, die sein Publisher sendet", async () => {
    const shapes: Record<string, (data: Record<string, unknown>) => void> = {
      "stream-info": (d) => expect(d).toMatchObject({ title: expect.any(String), game: expect.any(String), viewers: expect.any(Number) }),
      goals: (d) => expect(d.goals).toEqual(expect.arrayContaining([expect.objectContaining({ label: expect.any(String), current: expect.any(Number), target: expect.any(Number) })])),
      subathon: (d) => expect(d).toMatchObject({ label: expect.any(String), endsAtMs: expect.any(Number) }),
      "poll-prediction": (d) => expect(d).toMatchObject({ status: "running", options: expect.arrayContaining([expect.objectContaining({ label: expect.any(String), votes: expect.any(Number) })]) }),
      "session-recap": (d) => expect(d.stats).toEqual(expect.arrayContaining([expect.objectContaining({ label: expect.any(String), value: expect.any(Number) })])),
      community: (d) => expect(d.feed).toEqual(expect.arrayContaining([expect.objectContaining({ text: expect.any(String), atMs: expect.any(Number) })])),
      "channel-points": (d) => expect(d.feed).toEqual(expect.arrayContaining([expect.objectContaining({ user: expect.any(String), title: expect.any(String) })])),
      "fusion-chat": (d) => expect(d.messages).toEqual(expect.arrayContaining([expect.objectContaining({ platform: expect.any(String), user: expect.any(String), text: expect.any(String) })])),
      "song-queue": (d) => expect(d.queue).toEqual(expect.arrayContaining([expect.objectContaining({ title: expect.any(String), state: "playing", requestedBy: expect.objectContaining({ displayName: expect.any(String) }) })])),
    };
    for (const [target, check] of Object.entries(shapes)) {
      expect(await sendOverlayTest(route(target)), target).toBe("sent-restoring");
      check(payloadOf(target));
    }
  });
});

describe("Overlay-Test: echte Werte kommen zurück", () => {
  it("stellt nach der Anzeigedauer den echten Zustand wieder her (nicht früher)", async () => {
    await sendOverlayTest(route("goals"));
    await vi.advanceTimersByTimeAsync(TEST_VIEW_MS - 1);
    expect(resync).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(resync).toHaveBeenCalledWith("goals");
  });

  it("die Song-Queue sendet die echte Warteschlange statt eines Resyncs", async () => {
    await sendOverlayTest(route("song-queue"));
    await vi.advanceTimersByTimeAsync(TEST_VIEW_MS + 1);
    expect(publishQueueNow).toHaveBeenCalledTimes(1);
    expect(resync).not.toHaveBeenCalled();
  });

  it("ein zweiter Klick verlängert die Anzeige: es gibt nur eine Wiederherstellung, nach dem zweiten Test", async () => {
    await sendOverlayTest(route("stream-info"));
    await vi.advanceTimersByTimeAsync(TEST_VIEW_MS - 3000);
    await sendOverlayTest(route("stream-info"));
    await vi.advanceTimersByTimeAsync(4000); // Zeitpunkt der ersten Wiederherstellung wäre jetzt erreicht
    expect(resync).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(TEST_VIEW_MS);
    expect(resync).toHaveBeenCalledTimes(1);
  });

  it("ein Fehler bei der Wiederherstellung wirft nicht aus dem Timer", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    resync.mockRejectedValue(new Error("boom"));
    await sendOverlayTest(route("subathon"));
    await vi.advanceTimersByTimeAsync(TEST_VIEW_MS + 1);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("nur Zustands-Overlays sind als wiederherstellend markiert", () => {
    expect(restoresRealState(route("goals"))).toBe(true);
    expect(restoresRealState(route("shoutout"))).toBe(false);
    expect(restoresRealState(route("audio-visualizer"))).toBe(false);
  });
});

describe("Overlay-Test: Audio-Visualizer", () => {
  it("animiert ein paar Sekunden und endet im Ruhezustand 0", async () => {
    expect(await sendOverlayTest(route("audio-visualizer"))).toBe("sent");
    await vi.advanceTimersByTimeAsync(6000);
    const levels = publish.mock.calls.filter(([r]) => r === "audio-visualizer").map(([, d]) => (d as { level: number }).level);
    expect(levels.length).toBeGreaterThan(10);
    expect(Math.max(...levels)).toBeGreaterThan(0.2);
    expect(levels[levels.length - 1]).toBe(0);
    const count = levels.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(publish.mock.calls.filter(([r]) => r === "audio-visualizer").length).toBe(count);
  });
});

describe("Overlay-Test: Fehler", () => {
  it("reicht einen Gateway-Fehler ehrlich weiter und startet keine Wiederherstellung", async () => {
    publish.mockRejectedValue(new Error("gateway stopped"));
    await expect(sendOverlayTest(route("goals"))).rejects.toThrow(/gateway stopped/);
    await vi.advanceTimersByTimeAsync(TEST_VIEW_MS + 1);
    expect(resync).not.toHaveBeenCalled();
  });
});
