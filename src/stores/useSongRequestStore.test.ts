/**
 * useSongRequestStore — Queue-Mechanik, Freigabepuffer, Wiedergabe, Lautstärke.
 *
 * Die Repos sind gemockt; geprüft wird das VERHALTEN des Stores (welcher
 * Zustandsübergang mit welchem Zustand persistiert wird und was die UI danach
 * zeigt), nicht eine Nachbildung der Persistenz.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { isRegisteredSettingsKey, type SongRequest, type SongRequestState } from "@cactus/contracts";

const { songrequestsRepo, settingsRepo, recap } = vi.hoisted(() => ({
  songrequestsRepo: {
    listPending: vi.fn(),
    listAwaitingApproval: vi.fn(),
    listByState: vi.fn(),
    insert: vi.fn(),
    updateState: vi.fn(),
    markStates: vi.fn(),
    setDuration: vi.fn(),
  },
  settingsRepo: { getAll: vi.fn(), set: vi.fn() },
  recap: { recordRecapEventSafely: vi.fn(async () => undefined) },
}));

vi.mock("@/services/database/repositories/songrequests", () => ({ songrequestsRepo }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo }));
vi.mock("@/services/community/recap", () => ({ recordRecapEventSafely: recap.recordRecapEventSafely }));

import { useSongRequestStore } from "./useSongRequestStore";

function makeRequest(id: string, state: SongRequestState = "queued", over: Partial<SongRequest> = {}): SongRequest {
  return {
    id,
    provider: "youtube",
    videoId: `vid-${id}`,
    title: `Titel ${id}`,
    channelTitle: "Kanal",
    requestedBy: { userId: "user-1", displayName: "Zuschauer" },
    state,
    queuedAtMs: 1,
    ...over,
  };
}

function draftOf(videoId: string): Omit<SongRequest, "id" | "state" | "queuedAtMs"> {
  return {
    provider: "youtube",
    videoId,
    title: `Draft ${videoId}`,
    channelTitle: "Kanal",
    requestedBy: { userId: "u", displayName: "Zuschauer" },
  };
}

beforeEach(() => {
  for (const fn of Object.values(songrequestsRepo)) fn.mockReset();
  for (const fn of Object.values(settingsRepo)) fn.mockReset();
  recap.recordRecapEventSafely.mockReset();
  recap.recordRecapEventSafely.mockResolvedValue(undefined);

  songrequestsRepo.updateState.mockImplementation(async (id: string, state: SongRequestState, reason?: string) =>
    makeRequest(id, state, reason !== undefined ? { errorReason: reason } : {}),
  );
  songrequestsRepo.insert.mockImplementation(
    async (d: Omit<SongRequest, "id" | "state" | "queuedAtMs">, state: SongRequestState = "queued") =>
      makeRequest(`new-${d.videoId}`, state, { videoId: d.videoId }),
  );
  songrequestsRepo.listPending.mockResolvedValue([]);
  songrequestsRepo.listAwaitingApproval.mockResolvedValue([]);
  songrequestsRepo.listByState.mockResolvedValue([]);
  songrequestsRepo.markStates.mockResolvedValue(0);
  songrequestsRepo.setDuration.mockResolvedValue(undefined);
  settingsRepo.getAll.mockResolvedValue({ "songrequests.enabled": true });
  settingsRepo.set.mockResolvedValue(undefined);

  useSongRequestStore.setState({
    queue: [],
    awaiting: [],
    rejected: [],
    history: [],
    playbackStarted: false,
    current: null,
    playerMounted: false,
    isPlaying: false,
    volume: 80,
    playerVolume: null,
    policy: { enabled: true, maxQueueLength: 20, approvalRequired: false, volume: 80 , playbackTarget: "app" as const},
    loading: false,
    error: null,
  });
});

describe("useSongRequestStore: playerMounted ist kein Gate (§16, Befund 11.11.)", () => {
  it("startet den ersten Titel, obwohl noch kein Player gemountet ist", async () => {
    useSongRequestStore.setState({ queue: [makeRequest("sr-1")], playerMounted: false });

    await useSongRequestStore.getState().play();

    const state = useSongRequestStore.getState();
    expect(state.current?.id).toBe("sr-1");
    expect(state.queue).toEqual([]);
    expect(songrequestsRepo.updateState).toHaveBeenCalledWith("sr-1", "playing");
    // Der Player mountet erst JETZT (Effekt auf current) — wäre er die
    // Voraussetzung, wäre die Queue nie vorgerückt.
    expect(state.playerMounted).toBe(false);
  });

  it("rückt nach onEnded vor, auch wenn der Player nie bereit gemeldet wurde", async () => {
    useSongRequestStore.setState({
      current: makeRequest("sr-1", "playing"),
      queue: [makeRequest("sr-2")],
      playerMounted: false,
    });

    await useSongRequestStore.getState().onEnded();

    expect(songrequestsRepo.updateState).toHaveBeenCalledWith("sr-1", "played", undefined);
    expect(useSongRequestStore.getState().current?.id).toBe("sr-2");
  });

  it("setPlayerMounted ändert ausschließlich die UI-Information", () => {
    useSongRequestStore.setState({
      current: makeRequest("sr-1", "playing"),
      queue: [makeRequest("sr-2")],
    });

    useSongRequestStore.getState().setPlayerMounted(true);

    const state = useSongRequestStore.getState();
    expect(state.playerMounted).toBe(true);
    expect(state.current?.id).toBe("sr-1");
    expect(state.queue.map((sr) => sr.id)).toEqual(["sr-2"]);
    expect(state.isPlaying).toBe(false); // kein Schein-Abspielzustand
    expect(songrequestsRepo.updateState).not.toHaveBeenCalledWith("sr-2", "playing");
  });
});

it("hält den aktiven Titel nach Reload aus der Queue und setzt das Häkchen erst nach Songende", async () => {
  const active = makeRequest("current", "playing");
  const next = makeRequest("next");
  useSongRequestStore.setState({ current: active, isPlaying: true });
  songrequestsRepo.listPending.mockResolvedValue([makeRequest(active.id), next]);

  await useSongRequestStore.getState().load();
  expect(useSongRequestStore.getState().queue.map((song) => song.id)).toEqual([next.id]);
  expect(useSongRequestStore.getState().history).toEqual([]);

  await useSongRequestStore.getState().onEnded();
  expect(useSongRequestStore.getState().current?.id).toBe(next.id);
  expect(useSongRequestStore.getState().queue).toEqual([]);
  expect(useSongRequestStore.getState().history).toEqual([expect.objectContaining({ id: active.id, state: "played" })]);
});

describe("Auto-Start / Weiterlaufen (§3.5)", () => {
  it("startet den nächsten Kandidaten, sobald nichts mehr spielt", async () => {
    useSongRequestStore.setState({ current: null, queue: [makeRequest("sr-2"), makeRequest("sr-3")] });

    expect(await useSongRequestStore.getState().advanceIfIdle()).toBe(false);
    useSongRequestStore.setState({ playbackStarted: true });
    const started = await useSongRequestStore.getState().advanceIfIdle();

    expect(started).toBe(true);
    expect(useSongRequestStore.getState().current?.id).toBe("sr-2");
  });

  it("startet nichts, während ein Titel läuft, und nichts aus leerer Queue", async () => {
    useSongRequestStore.setState({ current: makeRequest("sr-1", "playing"), queue: [makeRequest("sr-2")] });
    expect(await useSongRequestStore.getState().advanceIfIdle()).toBe(false);
    expect(useSongRequestStore.getState().current?.id).toBe("sr-1");
    expect(songrequestsRepo.updateState).not.toHaveBeenCalled();

    useSongRequestStore.setState({ current: null, queue: [] });
    expect(await useSongRequestStore.getState().advanceIfIdle()).toBe(false);
    expect(songrequestsRepo.updateState).not.toHaveBeenCalled();
  });

  it("rückte nach failed und skipped automatisch weiter (kein Klick nötig)", async () => {
    useSongRequestStore.setState({
      current: makeRequest("sr-1", "playing"),
      queue: [makeRequest("sr-2"), makeRequest("sr-3")],
    });

    await useSongRequestStore.getState().onError("autoplay-blocked");
    expect(useSongRequestStore.getState().current?.id).toBe("sr-2");
    expect(songrequestsRepo.updateState).toHaveBeenCalledWith("sr-1", "failed", "autoplay-blocked");

    await useSongRequestStore.getState().skip();
    expect(useSongRequestStore.getState().current?.id).toBe("sr-3");
    expect(songrequestsRepo.updateState).toHaveBeenCalledWith("sr-2", "skipped", undefined);
  });

  it("zwei gleichzeitige Anlässe starten genau einen Titel (kein Doppelstart)", async () => {
    useSongRequestStore.setState({ current: null, queue: [makeRequest("sr-1"), makeRequest("sr-2")] });
    // Verzögerung erzeugt das Fenster, in dem zwei Anlässe sich gegenseitig
    // ins queue[0]-Lesen greifen würden.
    songrequestsRepo.updateState.mockImplementationOnce(
      (id: string, state: SongRequestState) =>
        new Promise<SongRequest>((resolve) => {
          setTimeout(() => resolve(makeRequest(id, state)), 5);
        }),
    );

    useSongRequestStore.setState({ playbackStarted: true });
    await Promise.all([
      useSongRequestStore.getState().advanceIfIdle(),
      useSongRequestStore.getState().advanceIfIdle(),
    ]);

    const s = useSongRequestStore.getState();
    expect(s.current?.id).toBe("sr-1");
    expect(s.queue.map((sr) => sr.id)).toEqual(["sr-2"]);
    // Nur sr-1 wird promotet; der zweite Anlauf darf sr-2 nicht überschreiben.
    expect(songrequestsRepo.updateState.mock.calls.map((c) => c[0])).toEqual(["sr-1"]);
  });

  it("ein zweiter Ended-Bericht für denselben Titel rückt nur einmal vor", async () => {
    useSongRequestStore.setState({ current: makeRequest("sr-1", "playing"), queue: [makeRequest("sr-2"), makeRequest("sr-3")] });

    await Promise.all([useSongRequestStore.getState().onEnded(), useSongRequestStore.getState().onEnded()]);

    const s = useSongRequestStore.getState();
    expect(s.current?.id).toBe("sr-2");
    expect(s.queue.map((sr) => sr.id)).toEqual(["sr-3"]);
    expect(songrequestsRepo.updateState).toHaveBeenCalledWith("sr-1", "played", undefined);
    expect(songrequestsRepo.updateState).not.toHaveBeenCalledWith("sr-2", "played", undefined);
  });
});

describe("Recap-Ereignis song-played (§16 Datenwahrheit)", () => {
  it("schreibt das Ereignis nur beim echten Abspielende", async () => {
    useSongRequestStore.setState({ current: makeRequest("sr-1", "playing", { videoId: "vid-a", title: "Song A" }), queue: [] });

    await useSongRequestStore.getState().onEnded();

    expect(recap.recordRecapEventSafely).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "song-played", videoId: "vid-a", title: "Song A" }),
    );

    recap.recordRecapEventSafely.mockClear();
    useSongRequestStore.setState({ current: makeRequest("sr-2", "playing"), queue: [makeRequest("sr-3")] });
    await useSongRequestStore.getState().skip();
    await useSongRequestStore.getState().remove("sr-3");
    expect(recap.recordRecapEventSafely).not.toHaveBeenCalled();
  });
});

describe("Limit zählt queued + awaiting_approval, Current nicht (Review R04)", () => {
  it("lehnt bei voller Grenze ab und zählt den Freigabepuffer mit", async () => {
    useSongRequestStore.setState({
      policy: { enabled: true, maxQueueLength: 2, approvalRequired: false, volume: 80 , playbackTarget: "app" as const},
      queue: [makeRequest("sr-1"), makeRequest("sr-2")],
      awaiting: [],
    });

    const result = await useSongRequestStore.getState().enqueue(draftOf("vid-x"));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("queue-full");
    expect(songrequestsRepo.insert).not.toHaveBeenCalled();
  });

  it("lässt den laufenden Titel außen vor (V2-Fehler aus R04)", async () => {
    useSongRequestStore.setState({
      policy: { enabled: true, maxQueueLength: 1, approvalRequired: false, volume: 80 , playbackTarget: "app" as const},
      current: makeRequest("sr-0", "playing"),
      queue: [],
    });

    const result = await useSongRequestStore.getState().enqueue(draftOf("vid-x"));

    expect(result.ok).toBe(true);
  });

  it("addiert Freigabepuffer zur Grenze", async () => {
    useSongRequestStore.setState({
      policy: { enabled: true, maxQueueLength: 2, approvalRequired: true, volume: 80 , playbackTarget: "app" as const},
      queue: [makeRequest("sr-1")],
      awaiting: [makeRequest("sr-2", "awaiting_approval")],
    });

    const result = await useSongRequestStore.getState().enqueue(draftOf("vid-x"));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("queue-full");
  });

  it("Default-Grenze ist 20 (V2), nicht 10", async () => {
    settingsRepo.getAll.mockResolvedValue({});
    const policy = await useSongRequestStore.getState().loadPolicy();
    expect(policy.maxQueueLength).toBe(20);
  });

  it("lehnt Duplikate in Queue, Freigabepuffer und laufendem Titel ab", async () => {
    useSongRequestStore.setState({
      current: makeRequest("sr-0", "playing", { videoId: "same" }),
      queue: [],
      awaiting: [],
    });
    let result = await useSongRequestStore.getState().enqueue(draftOf("same"));
    expect(!result.ok && result.reason === "duplicate").toBe(true);

    useSongRequestStore.setState({ current: null });
    useSongRequestStore.setState({ awaiting: [makeRequest("sr-a", "awaiting_approval", { videoId: "Same" })] });
    result = await useSongRequestStore.getState().enqueue(draftOf("same"));
    expect(!result.ok && result.reason === "duplicate").toBe(true);
  });
});

describe("Freigabepuffer (awaiting_approval)", () => {
  it("legt neue Wünsche in den Puffer, wenn approvalRequired true ist", async () => {
    useSongRequestStore.setState({ policy: { enabled: true, maxQueueLength: 20, approvalRequired: true, volume: 80 , playbackTarget: "app" as const} });

    const result = await useSongRequestStore.getState().enqueue(draftOf("vid-x"));

    expect(songrequestsRepo.insert).toHaveBeenCalledWith(expect.objectContaining({ videoId: "vid-x" }), "awaiting_approval");
    expect(result.ok && result.state).toBe("awaiting_approval");
    const s = useSongRequestStore.getState();
    expect(s.awaiting).toHaveLength(1);
    expect(s.queue).toHaveLength(0);
  });

  it("approve verschiebt in die Queue und persistiert queued", async () => {
    const item = makeRequest("sr-a", "awaiting_approval", { queuedAtMs: 5 });
    useSongRequestStore.setState({ awaiting: [item], queue: [makeRequest("sr-b", "queued", { queuedAtMs: 9 })] });

    expect(await useSongRequestStore.getState().approve("sr-a")).toBe(true);

    expect(songrequestsRepo.updateState).toHaveBeenCalledWith("sr-a", "queued");
    const s = useSongRequestStore.getState();
    expect(s.awaiting).toEqual([]);
    // eingeordnet nach Wunschzeit: sr-a (5) vor sr-b (9)
    expect(s.queue.map((sr) => sr.id)).toEqual(["sr-a", "sr-b"]);
  });

  it("reject beendet mit Grund und lässt den Wunsch aus beiden Listen fallen", async () => {
    useSongRequestStore.setState({ awaiting: [makeRequest("sr-a", "awaiting_approval")] });

    expect(await useSongRequestStore.getState().reject("sr-a", "passt nicht")).toBe(true);

    expect(songrequestsRepo.updateState).toHaveBeenCalledWith("sr-a", "rejected", "passt nicht");
    const s = useSongRequestStore.getState();
    expect(s.awaiting).toEqual([]);
    expect(s.queue).toEqual([]);
    expect(s.rejected[0]?.errorReason).toBe("passt nicht");
  });

  it("ohne getippten Grund bleibt ein Schlüsselwort, kein leerer Datensatz", async () => {
    useSongRequestStore.setState({ awaiting: [makeRequest("sr-a", "awaiting_approval")] });

    await useSongRequestStore.getState().reject("sr-a", "   ");

    expect(songrequestsRepo.updateState).toHaveBeenCalledWith("sr-a", "rejected", "rejected");
  });

  it("unbekannte id bewegt nichts", async () => {
    expect(await useSongRequestStore.getState().approve("nope")).toBe(false);
    expect(await useSongRequestStore.getState().reject("nope", "x")).toBe(false);
    expect(songrequestsRepo.updateState).not.toHaveBeenCalled();
  });
});

describe("removed ≠ skipped, clearQueue ohne Hand am laufenden Song (Review R04)", () => {
  it("remove schreibt removed statt skipped", async () => {
    useSongRequestStore.setState({ queue: [makeRequest("sr-1")] });

    expect(await useSongRequestStore.getState().remove("sr-1")).toBe(true);

    expect(songrequestsRepo.updateState).toHaveBeenCalledWith("sr-1", "removed");
    expect(songrequestsRepo.updateState).not.toHaveBeenCalledWith("sr-1", "skipped");
    expect(useSongRequestStore.getState().queue).toEqual([]);
  });

  it("remove des laufenden Titels führt zu removed, nicht zu skipped", async () => {
    useSongRequestStore.setState({ current: makeRequest("sr-1", "playing"), queue: [makeRequest("sr-2")] });

    expect(await useSongRequestStore.getState().remove("sr-1")).toBe(true);

    expect(songrequestsRepo.updateState).toHaveBeenCalledWith("sr-1", "removed", undefined);
    expect(songrequestsRepo.updateState).not.toHaveBeenCalledWith("sr-1", "skipped", undefined);
    expect(useSongRequestStore.getState().current?.id).toBe("sr-2");
  });

  it("clearQueue entfernt wartende Einträge als removed und lässt current unangetastet", async () => {
    useSongRequestStore.setState({
      current: makeRequest("sr-0", "playing"),
      queue: [makeRequest("sr-1"), makeRequest("sr-2")],
      awaiting: [makeRequest("sr-3", "awaiting_approval")],
    });
    songrequestsRepo.markStates.mockResolvedValue(3);

    const removed = await useSongRequestStore.getState().clearQueue();

    expect(removed).toBe(3);
    expect(songrequestsRepo.markStates).toHaveBeenCalledWith(["sr-1", "sr-2", "sr-3"], "removed");
    expect(songrequestsRepo.updateState).not.toHaveBeenCalled();
    expect(songrequestsRepo.updateState).not.toHaveBeenCalledWith("sr-0", "played", undefined);
    const s = useSongRequestStore.getState();
    expect(s.current?.id).toBe("sr-0");
    expect(s.queue).toEqual([]);
    expect(s.awaiting).toEqual([]);
  });

  it("clearQueue mit leerer Bestand schreibt nichts", async () => {
    expect(await useSongRequestStore.getState().clearQueue()).toBe(0);
    expect(songrequestsRepo.markStates).not.toHaveBeenCalled();
  });

  it("Persistenzfehler bleibt sichtbar und ändert die Listen nicht (§06)", async () => {
    useSongRequestStore.setState({ queue: [makeRequest("sr-1")] });
    songrequestsRepo.updateState.mockRejectedValueOnce(new Error("db down"));

    expect(await useSongRequestStore.getState().remove("sr-1")).toBe(false);
    expect(useSongRequestStore.getState().queue.map((sr) => sr.id)).toEqual(["sr-1"]);
    expect(useSongRequestStore.getState().error).toBe("db down");
  });
});

describe("Lautstärke (§3.5, YouTube-IFrame 0–100)", () => {
  it("persistiert den Key songrequests.volume vor dem UI-Update", async () => {
    expect(await useSongRequestStore.getState().setVolume(35)).toBe(true);
    expect(settingsRepo.set).toHaveBeenCalledWith("songrequests.volume", 35);
    expect(useSongRequestStore.getState().volume).toBe(35);
  });

  it("clamped auf 0–100", async () => {
    await useSongRequestStore.getState().setVolume(140);
    expect(settingsRepo.set).toHaveBeenLastCalledWith("songrequests.volume", 100);
    await useSongRequestStore.getState().setVolume(-9);
    expect(settingsRepo.set).toHaveBeenLastCalledWith("songrequests.volume", 0);
  });

  it("behält den alten Wert bei Schreibfehler (§06)", async () => {
    settingsRepo.set.mockRejectedValueOnce(new Error("unregistered settings key: songrequests.volume"));

    expect(await useSongRequestStore.getState().setVolume(50)).toBe(false);
    expect(useSongRequestStore.getState().volume).toBe(80);
    expect(useSongRequestStore.getState().error).toContain("unregistered settings key");
  });

  it("loadPolicy liest alle fünf registrierten Keys", async () => {
    settingsRepo.getAll.mockResolvedValue({
      "songrequests.enabled": true,
      "songrequests.maxQueueLength": 7,
      "songrequests.approvalRequired": true,
      "songrequests.volume": 25,
      "songrequests.playbackTarget": "app",
    });

    const policy = await useSongRequestStore.getState().loadPolicy();

    expect(policy).toEqual({
      enabled: true,
      maxQueueLength: 7,
      approvalRequired: true,
      volume: 25,
      playbackTarget: "app",
    });
    expect(useSongRequestStore.getState().volume).toBe(25);
  });

  it("Lesefehler der Settings ⇒ deaktiviert, nicht geraten (§06)", async () => {
    settingsRepo.getAll.mockRejectedValueOnce(new Error("db offline"));

    const policy = await useSongRequestStore.getState().loadPolicy();

    expect(policy.enabled).toBe(false);
    expect(policy.maxQueueLength).toBe(20);
  });

  it("ein später einlaufender Policy-Read überschreibt eine frische Nutzereinstellung nicht", async () => {
    let release!: (v: Record<string, unknown>) => void;
    settingsRepo.getAll.mockImplementationOnce(
      () => new Promise<Record<string, unknown>>((resolve) => { release = resolve; }),
    );

    const reading = useSongRequestStore.getState().loadPolicy();
    await useSongRequestStore.getState().setVolume(11);
    release({ "songrequests.enabled": true, "songrequests.volume": 62 });
    await reading;

    expect(useSongRequestStore.getState().volume).toBe(11);
  });

  it("confirmPlayerVolume zeigt nur die Rückmeldung des Players", () => {
    useSongRequestStore.getState().confirmPlayerVolume(64);
    expect(useSongRequestStore.getState().playerVolume).toBe(64);
    expect(settingsRepo.set).not.toHaveBeenCalled();
  });

  /**
   * Ohne Registrierung in SETTINGS_KEYS würde settingsRepo.set im ECHTBAU mit
   * „unregistered settings key" ablehnen — die Store-Tests mocken das Repo und
   * können das deshalb nicht allein beweisen.
   */
  it("nutzt nur registrierte Settings-Schlüssel (§10)", async () => {
    const keys = ["songrequests.enabled", "songrequests.maxQueueLength", "songrequests.approvalRequired", "songrequests.volume"];
    for (const key of keys) expect(isRegisteredSettingsKey(key)).toBe(true);

    await useSongRequestStore.getState().setVolume(50);
    const geschrieben = settingsRepo.set.mock.calls[0]?.[0];
    expect(isRegisteredSettingsKey(String(geschrieben))).toBe(true);
    // allowExplicit ist bewusst aus der Registry geflogen (kein Altersmerkmal verfügbar).
    expect(isRegisteredSettingsKey("songrequests.allowExplicit")).toBe(false);
  });
});

describe("durationSec aus echter Quelle + Bestand laden", () => {
  it("trägt eine unbekannte Länge nach und aktualisiert alle Listen", async () => {
    useSongRequestStore.setState({ current: makeRequest("sr-1", "playing") });

    expect(await useSongRequestStore.getState().reportDuration("sr-1", 213.4)).toBe(true);

    expect(songrequestsRepo.setDuration).toHaveBeenCalledWith("sr-1", 213);
    expect(useSongRequestStore.getState().current?.durationSec).toBe(213);
  });

  it("schreibt nichts bei unbrauchbarer Länge oder unbekanntem Eintrag", async () => {
    useSongRequestStore.setState({ current: makeRequest("sr-1", "playing", { durationSec: 100 }) });

    expect(await useSongRequestStore.getState().reportDuration("sr-1", 0)).toBe(false);
    expect(await useSongRequestStore.getState().reportDuration("sr-1", Number.NaN)).toBe(false);
    expect(await useSongRequestStore.getState().reportDuration("sr-1", 100)).toBe(true); // gleicher Wert → kein Schreibvorgang
    expect(await useSongRequestStore.getState().reportDuration("unbekannt", 120)).toBe(false);
    expect(songrequestsRepo.setDuration).not.toHaveBeenCalled();
  });

  it("load() füllt Queue, Freigabepuffer und Ablehnungs-Historie", async () => {
    songrequestsRepo.listPending.mockResolvedValue([makeRequest("sr-1")]);
    songrequestsRepo.listAwaitingApproval.mockResolvedValue([makeRequest("sr-2", "awaiting_approval")]);
    songrequestsRepo.listByState.mockResolvedValue([makeRequest("sr-3", "rejected", { errorReason: "passt nicht" })]);

    await useSongRequestStore.getState().load();

    const s = useSongRequestStore.getState();
    expect(s.queue.map((sr) => sr.id)).toEqual(["sr-1"]);
    expect(s.awaiting.map((sr) => sr.id)).toEqual(["sr-2"]);
    expect(s.rejected.map((sr) => sr.id)).toEqual(["sr-3"]);
    expect(songrequestsRepo.listByState).toHaveBeenCalledWith("rejected", 5);
  });
});
