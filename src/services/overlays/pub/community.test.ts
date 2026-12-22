/**
 * poll-prediction-Mischregel (§15/§16) + giftsub-Konsumenten.
 *
 * Geklärt wird hier, was die EventSub-Seite nicht klären kann: WEM gehört die
 * Route, wenn gleichzeitig ein lokaler SQLite-Lauf (Community-Seite) und ein
 * nativer Twitch-Lauf laufen? Regel: lokal zuerst, nativ füllt die Lücke —
 * ohne den nativen Lauf dauerhaft zu verdrängen.
 *
 * Zweiter Block: "giftsub" hatte in V3 nur Konsumenten (Overlay-Feed,
 * session-recap-Zähler), aber keinen Schreiber. Der Test sichert ab, dass ein
 * Recap-Ereignis dieser Art wirklich als Zahl UND als Text ankommt.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Poll, Prediction, SessionRecapEvent } from "@cactus/contracts";

const { listPolls, listPredictions, getCurrentRecap, nativePoll, nativePrediction } = vi.hoisted(
  () => ({
    listPolls: vi.fn(),
    listPredictions: vi.fn(),
    getCurrentRecap: vi.fn(),
    nativePoll: vi.fn(),
    nativePrediction: vi.fn(),
  }),
);

vi.mock("@/services/community/polls", () => ({ pollsService: { list: listPolls } }));
vi.mock("@/services/community/predictions", () => ({ predictionsService: { list: listPredictions } }));
vi.mock("@/services/community/recap", () => ({ recapService: { getCurrent: getCurrentRecap } }));
vi.mock("@/services/twitch/eventsub", () => ({
  nativePollSnapshot: nativePoll,
  nativePredictionSnapshot: nativePrediction,
}));

import { mixEngagementState, publishers } from "@/services/overlays/pub/community";
import type { OverlayRoute } from "@cactus/contracts";
import type { PublisherContext } from "@/services/overlays/types";

const LOCAL_POLL: Poll = {
  id: "local-poll-1",
  question: "Lokale Umfrage?",
  options: [
    { index: 0, label: "Ja", votes: 2 },
    { index: 1, label: "Nein", votes: 1 },
  ],
  status: "running",
  createdAtMs: 1_000,
};

const LOCAL_PREDICTION: Prediction = {
  id: "local-pred-1",
  title: "Lokale Prediction?",
  outcomes: [
    { id: "a", title: "Oben", points: 500, backers: 3 },
    { id: "b", title: "Unten", points: 250, backers: 1 },
  ],
  status: "open",
  createdAtMs: 1_000,
};

const NATIVE_POLL = {
  id: "native-poll-1",
  title: "Native Umfrage?",
  status: "running",
  options: [
    { label: "Pizza", votes: 9 },
    { label: "Sushi", votes: 4 },
  ],
  updatedAtMs: 2_000,
};

const NATIVE_PREDICTION = {
  id: "native-pred-1",
  title: "Native Prediction?",
  status: "locked",
  options: [
    { label: "Ja", votes: 1200 },
    { label: "Nein", votes: 300 },
  ],
  updatedAtMs: 2_000,
};

describe("mixEngagementState — Mischregel lokal/nativ (§16)", () => {
  it("gewinnt der lokale Poll gegen einen laufenden nativen Poll", () => {
    const state = mixEngagementState([LOCAL_POLL], [], NATIVE_POLL, NATIVE_PREDICTION);
    expect(state).toEqual({
      title: "Lokale Umfrage?",
      status: "running",
      options: [
        { label: "Ja", votes: 2 },
        { label: "Nein", votes: 1 },
      ],
    });
  });

  it("gewinnt die lokale Prediction gegen native Läufe", () => {
    const state = mixEngagementState([], [LOCAL_PREDICTION], NATIVE_POLL, NATIVE_PREDICTION);
    expect(state.title).toBe("Lokale Prediction?");
    expect(state.status).toBe("open");
    // votes = gesetzte Kanalpunkte, wie beim nativen Spiegel.
    expect(state.options).toEqual([
      { label: "Oben", votes: 500 },
      { label: "Unten", votes: 250 },
    ]);
  });

  it("füllt der native Poll die Route, sobald lokal nichts läuft", () => {
    expect(mixEngagementState([], [], NATIVE_POLL, NATIVE_PREDICTION)).toEqual({
      title: "Native Umfrage?",
      status: "running",
      options: NATIVE_POLL.options,
    });
  });

  it("hat der native Poll Vorrang vor der nativen Prediction", () => {
    const state = mixEngagementState([], [], NATIVE_POLL, NATIVE_PREDICTION);
    expect(state.title).toBe("Native Umfrage?");
  });

  it("nimmt er die native Prediction, wenn nativ nur eine Prediction läuft", () => {
    const state = mixEngagementState([], [], null, NATIVE_PREDICTION);
    expect(state.title).toBe("Native Prediction?");
    expect(state.status).toBe("locked");
  });

  it("bleibt ohne jeden Lauf der leere Zustand", () => {
    expect(mixEngagementState([], [], null, null)).toEqual({
      title: "Poll",
      status: "",
      options: [],
    });
  });

  it("gilt ein geschlossener lokaler Poll nicht als laufend", () => {
    const closed: Poll = { ...LOCAL_POLL, status: "closed" };
    const state = mixEngagementState([closed], [], NATIVE_POLL, null);
    expect(state.title).toBe("Native Umfrage?");
  });
});

/* ── Publisher-Integrationslauf (5-Sekunden-Takt, echte Publisher-Logik) ── */

interface Published {
  route: OverlayRoute;
  data: unknown;
}

function publisherById(id: string) {
  const publisher = publishers.find((p) => p.id === id);
  if (publisher === undefined) throw new Error(`Publisher "${id}" fehlt`);
  return publisher;
}

function fakeContext(route: OverlayRoute, sink: Published[]): PublisherContext {
  return {
    isPaired: (candidate) => candidate === route,
    publish: (candidate, data) => { sink.push({ route: candidate, data }); },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  listPolls.mockReset().mockResolvedValue([]);
  listPredictions.mockReset().mockResolvedValue([]);
  getCurrentRecap.mockReset().mockResolvedValue(null);
  nativePoll.mockReset().mockReturnValue(null);
  nativePrediction.mockReset().mockReturnValue(null);
});

afterEach(() => {
  for (const publisher of publishers) publisher.stop();
  vi.useRealTimers();
});

describe("pub:poll-prediction — nativ und lokal verdrängen sich nicht dauerhaft", () => {
  it("zeigt erst nativ, dann lokal und wieder nativ", async () => {
    const published: Published[] = [];
    nativePoll.mockReturnValue(NATIVE_POLL);
    publisherById("pub:poll-prediction").start(fakeContext("poll-prediction", published));
    await vi.advanceTimersByTimeAsync(0);
    expect(published.at(-1)?.data).toEqual({
      title: "Native Umfrage?",
      status: "running",
      options: NATIVE_POLL.options,
    });

    // Die Community-Seite startet einen lokalen Lauf: der native weicht, er
    // verschwindet aber nicht aus der Welt.
    listPolls.mockResolvedValue([LOCAL_POLL]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(published.at(-1)?.data).toMatchObject({ title: "Lokale Umfrage?" });

    // Der lokale Lauf endet (Status != running) → der native Lauf ist wieder
    // dran, sofern Twitch ihn noch meldet.
    listPolls.mockResolvedValue([{ ...LOCAL_POLL, status: "closed" }]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(published.at(-1)?.data).toMatchObject({ title: "Native Umfrage?" });
  });

  it("publiziert nichts Neues, wenn sich der Zustand nicht ändert", async () => {
    const published: Published[] = [];
    nativePoll.mockReturnValue(NATIVE_POLL);
    publisherById("pub:poll-prediction").start(fakeContext("poll-prediction", published));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(published).toHaveLength(1); // drei Ticks, eine echte Änderung
  });

  it("resync sendet den echten Zustand erneut, auch ohne Änderung (nach einem Overlay-Test)", async () => {
    const published: Published[] = [];
    nativePoll.mockReturnValue(NATIVE_POLL);
    const publisher = publisherById("pub:poll-prediction");
    publisher.start(fakeContext("poll-prediction", published));
    await vi.advanceTimersByTimeAsync(0);
    expect(published).toHaveLength(1);

    await publisher.resync?.("poll-prediction");
    expect(published).toHaveLength(2);
    expect(published[1]?.data).toEqual(published[0]?.data);
  });

  it("resync einer fremden Route lässt den Publisher in Ruhe", async () => {
    const published: Published[] = [];
    nativePoll.mockReturnValue(NATIVE_POLL);
    const publisher = publisherById("pub:poll-prediction");
    publisher.start(fakeContext("poll-prediction", published));
    await vi.advanceTimersByTimeAsync(0);
    await publisher.resync?.("goals");
    expect(published).toHaveLength(1);
  });
});

describe("pub:community / pub:session-recap — Geschenk-Abo ist zählbar (§16)", () => {
  const events: SessionRecapEvent[] = [
    { kind: "giftsub", userId: "1234", displayName: "Cool_User", count: 5, atMs: 1_000 },
    { kind: "sub", userId: "5", displayName: "Empfänger", atMs: 2_000 },
  ];

  it("zählt die Stückzahl der Gabe, nicht ein Ereignis", async () => {
    const published: Published[] = [];
    getCurrentRecap.mockResolvedValue({
      sessionId: "s1",
      startedAtMs: 0,
      events,
    });
    publisherById("pub:session-recap").start(fakeContext("session-recap", published));
    await vi.advanceTimersByTimeAsync(0);
    const stats = (published.at(-1)?.data as { stats: Array<{ label: string; value: number }> })
      .stats;
    expect(stats.find((s) => s.label === "Gifted subs")?.value).toBe(5);
    expect(stats.find((s) => s.label === "Subscriptions")?.value).toBe(1);
    expect(stats.find((s) => s.label === "Events total")?.value).toBe(2);
  });

  it("textet die Gabe im Aktivitäts-Feed mit Name und Zahl", async () => {
    const published: Published[] = [];
    getCurrentRecap.mockResolvedValue({ sessionId: "s1", startedAtMs: 0, events });
    publisherById("pub:community").start(fakeContext("community", published));
    await vi.advanceTimersByTimeAsync(0);
    const feed = (published.at(-1)?.data as { feed: Array<{ text: string }> }).feed;
    expect(feed[0]?.text).toBe("Cool_User gifted 5 subscriptions");
    expect(feed[1]?.text).toBe("New subscription: Empfänger");
  });

  it("zeigt weder Befehlsaufrufe noch Moderation im Bild", async () => {
    const published: Published[] = [];
    getCurrentRecap.mockResolvedValue({
      sessionId: "s1", startedAtMs: 0,
      events: [
        { kind: "command-run", commandName: "timer1", userId: "u", atMs: 1 },
        { kind: "mod-action", action: "timeout", targetUserId: "u", success: true, atMs: 2 },
        { kind: "follow", userId: "u", displayName: "FridaFoto", atMs: 3 },
      ],
    });
    publisherById("pub:community").start(fakeContext("community", published));
    await vi.advanceTimersByTimeAsync(0);
    const feed = (published.at(-1)?.data as { feed: Array<{ text: string }> }).feed;
    expect(feed.map((entry) => entry.text)).toEqual(["New follower: FridaFoto"]);
  });
});
