/**
 * use-songrequests (§16, BigPrompt §3.5): Chat-Pfad !sr, manuelle Aufnahme und
 * der Auto-Start-Beobachter.
 *
 * Der Store ist HIER ECHT (nur seine Repos sind gemockt): geprüft wird die
 * gesamte Kette Eingabe → Parser → Lookup → Persistierung → Antwort, damit ein
 * Test nicht bloß eine nachgebaute Implementierung bestätigt.
 */

// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NormalizedChatMessage, RedemptionEvent, SongRequest, SongRequestState } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";

const { songrequestsRepo, settingsRepo, recap, lookup, discord, chat } = vi.hoisted(() => ({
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
  lookup: { lookupSongMetadata: vi.fn() },
  discord: { notify: vi.fn(async () => true) },
  chat: { twitchChat: { send: vi.fn() } },
}));

vi.mock("@/services/database/repositories/songrequests", () => ({ songrequestsRepo }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo }));
vi.mock("@/services/community/recap", () => ({ recordRecapEventSafely: recap.recordRecapEventSafely }));
vi.mock("@/services/songrequests/lookup", () => ({ lookupSongMetadata: lookup.lookupSongMetadata }));
vi.mock("@/services/discord", () => ({ discordService: discord }));
vi.mock("@/services/twitch/chat", () => ({ twitchChat: chat.twitchChat }));

import {
  addSongRequestManually,
  runSongRequestForChatMessage,
  runSongRequestForRedemption,
  startSongRequestAutoStart,
} from "./use-songrequests";
import { useSongRequestStore } from "@/stores/useSongRequestStore";

function makeRequest(id: string, videoId: string, state: SongRequestState = "queued"): SongRequest {
  return {
    id,
    provider: "youtube",
    videoId,
    title: `Titel ${id}`,
    channelTitle: "Kanal",
    requestedBy: { userId: "u", displayName: "Zuschauer" },
    state,
    queuedAtMs: 1,
  };
}

function chatMessage(text: string): NormalizedChatMessage {
  return {
    id: "m-1",
    userId: "viewer-1",
    displayName: "CactusFan",
    text,
    channelId: "chan-1",
    isOwn: false,
    isModerator: false,
    timestampMs: 1,
  } as unknown as NormalizedChatMessage;
}

/** Alle von der Kette benutzten Versprechen leerlaufen lassen. */
async function settle(): Promise<void> {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
}

function sentTexts(): string[] {
  return chat.twitchChat.send.mock.calls.map((call) => String(call[0]));
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  for (const fn of Object.values(songrequestsRepo)) fn.mockReset();
  for (const fn of Object.values(settingsRepo)) fn.mockReset();
  recap.recordRecapEventSafely.mockReset();
  lookup.lookupSongMetadata.mockReset();
  discord.notify.mockReset();
  discord.notify.mockResolvedValue(true);
  chat.twitchChat.send.mockReset();

  songrequestsRepo.insert.mockImplementation(
    async (d: Omit<SongRequest, "id" | "state" | "queuedAtMs">, state: SongRequestState = "queued") => ({
      ...d,
      id: `new-${d.videoId}`,
      state,
      queuedAtMs: 1,
    }),
  );
  songrequestsRepo.updateState.mockImplementation(async (id: string, state: SongRequestState) =>
    makeRequest(id, `vid-${id}`, state),
  );
  lookup.lookupSongMetadata.mockResolvedValue({ title: "Song A", channelTitle: "Kanal A" });
  // Default: Funktion an, sonst liest loadPolicy ein leeres Settings-Bild.
  settingsRepo.getAll.mockResolvedValue({ "songrequests.enabled": true });

  useSongRequestStore.setState({
    queue: [],
    awaiting: [],
    rejected: [],
    playbackStarted: false,
    history: [],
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

describe("!sr aus dem Chat", () => {
  it("ignoriert fremdetexte und befehle, die nur mit !sr beginnen", async () => {
    await runSongRequestForChatMessage(chatMessage("sr game?"));
    await runSongRequestForChatMessage(chatMessage("!srgame"));
    expect(chat.twitchChat.send).not.toHaveBeenCalled();
    expect(lookup.lookupSongMetadata).not.toHaveBeenCalled();
  });

  it("erklärt die Benutzung, wenn das Argument fehlt", async () => {
    await runSongRequestForChatMessage(chatMessage("!sr"));
    expect(sentTexts()[0]).toContain("!sr <YouTube-Link oder Video-ID>");
  });

  it("ist komplett still, wenn songrequests.enabled false ist", async () => {
    settingsRepo.getAll.mockResolvedValue({ "songrequests.enabled": false });
    await runSongRequestForChatMessage(chatMessage("!sr dQw4w9WgXcQ"));
    expect(chat.twitchChat.send).not.toHaveBeenCalled();
    expect(songrequestsRepo.insert).not.toHaveBeenCalled();
  });

  it("lehnt eine ungültige Eingabe sichtbar ab, ohne ins Netz zu gehen", async () => {
    await runSongRequestForChatMessage(chatMessage("!sr https://example.com/watch?v=nope"));
    expect(sentTexts()[0]).toContain("kein gültiger YouTube-Link");
    expect(lookup.lookupSongMetadata).not.toHaveBeenCalled();
  });

  it("reiht einen gültigen Link in die Abspiel-Queue ein", async () => {
    await runSongRequestForChatMessage(chatMessage("!sr https://youtu.be/dQw4w9WgXcQ"));

    expect(lookup.lookupSongMetadata).toHaveBeenCalledWith("dQw4w9WgXcQ");
    expect(songrequestsRepo.insert).toHaveBeenCalledWith(expect.objectContaining({ videoId: "dQw4w9WgXcQ" }), "queued");
    expect(sentTexts()[0]).toContain("Song A");
    expect(useSongRequestStore.getState().queue.map((sr) => sr.videoId)).toEqual(["dQw4w9WgXcQ"]);
    expect(discord.notify).toHaveBeenCalledWith("song-request", "Songwunsch von CactusFan: Song A");
  });

  it("legt den Wunsch in den Freigabepuffer, wenn approvalRequired true ist", async () => {
    settingsRepo.getAll.mockResolvedValue({ "songrequests.enabled": true, "songrequests.approvalRequired": true });

    await runSongRequestForChatMessage(chatMessage("!sr dQw4w9WgXcQ"));

    expect(songrequestsRepo.insert).toHaveBeenCalledWith(expect.objectContaining({ videoId: "dQw4w9WgXcQ" }), "awaiting_approval");
    const s = useSongRequestStore.getState();
    expect(s.queue).toEqual([]);
    expect(s.awaiting.map((sr) => sr.videoId)).toEqual(["dQw4w9WgXcQ"]);
    // Dem Zuschauer wird NICHT „eingereiht" versprochen — er wartet auf Freigabe.
    expect(sentTexts()[0]).toContain("wartet auf Freigabe");
    expect(sentTexts()[0]).not.toContain("ist eingereiht");
  });

  it("weist Duplikat, volle Queue, Lookup- und Speichelfehler getrennt aus", async () => {
    useSongRequestStore.setState({ queue: [makeRequest("sr-1", "dQw4w9WgXcQ")] });
    await runSongRequestForChatMessage(chatMessage("!sr dQw4w9WgXcQ"));
    expect(sentTexts()[0]).toContain("schon in der Warteschlange");

    chat.twitchChat.send.mockClear();
    // Grenze kommt aus den Settings (der Hook liest sie frisch, nicht aus dem
    // Store-Default): 1 erlaubt, Queue hat 1 Eintrag ⇒ voll.
    settingsRepo.getAll.mockResolvedValue({ "songrequests.enabled": true, "songrequests.maxQueueLength": 1 });
    await runSongRequestForChatMessage(chatMessage("!sr abcdefGHIjk"));
    expect(sentTexts()[0]).toContain("Warteschlange ist gerade voll");

    chat.twitchChat.send.mockClear();
    settingsRepo.getAll.mockResolvedValue({ "songrequests.enabled": true, "songrequests.maxQueueLength": 20 });
    lookup.lookupSongMetadata.mockRejectedValueOnce(new Error("HTTP 401"));
    await runSongRequestForChatMessage(chatMessage("!sr zzzzzzzzzzz"));
    expect(sentTexts()[0]).toContain("nicht geprüft werden");

    chat.twitchChat.send.mockClear();
    songrequestsRepo.insert.mockRejectedValueOnce(new Error("disk full"));
    await runSongRequestForChatMessage(chatMessage("!sr aaaaaaaaaaa"));
    expect(sentTexts()[0]).toContain("nicht gespeichert");
    expect(useSongRequestStore.getState().error).toBe("disk full");
  });

  it("lässt zwei schnelle Anfragen desselben Links nur einmal durch (TOCTOU, Befund 11.11.)", async () => {
    let release!: (v: { title: string; channelTitle: string }) => void;
    lookup.lookupSongMetadata.mockImplementationOnce(
      () => new Promise((resolve) => { release = resolve; }),
    );

    const first = runSongRequestForChatMessage(chatMessage("!sr dQw4w9WgXcQ"));
    await settle();
    const second = runSongRequestForChatMessage(chatMessage("!sr https://www.youtube.com/watch?v=dQw4w9WgXcQ"));
    release({ title: "Song A", channelTitle: "Kanal A" });
    await Promise.all([first, second]);

    expect(lookup.lookupSongMetadata).toHaveBeenCalledTimes(1);
    expect(songrequestsRepo.insert).toHaveBeenCalledTimes(1);
    expect(sentTexts().some((text) => text.includes("schon in der Warteschlange"))).toBe(true);
  });
});

describe("Songwünsche per Kanalpunkte", () => {
  const redemption: RedemptionEvent = {
    eventId: "reward-event",
    subscriptionType: "channel.channel_points_custom_reward_redemption.add",
    atMs: 1,
    id: "redemption",
    userId: "redeemer-1",
    userName: "TwitchZuschauer",
    rewardId: "reward",
    rewardTitle: "Songwunsch",
    userInput: " https://youtu.be/dQw4w9WgXcQ ",
    status: "unfulfilled",
  };

  it("legt einen YouTube-Link mit dem Twitch-Absender in den Freigabepuffer", async () => {
    settingsRepo.getAll.mockResolvedValue({ "songrequests.enabled": true, "songrequests.approvalRequired": true });
    await runSongRequestForRedemption(redemption);

    expect(useSongRequestStore.getState().awaiting).toEqual([
      expect.objectContaining({
        videoId: "dQw4w9WgXcQ",
        requestedBy: { userId: "redeemer-1", displayName: "TwitchZuschauer" },
      }),
    ]);
    expect(useSongRequestStore.getState().queue).toEqual([]);
  });

  it("überspringt Lookup und Queue bei deaktivierten Songwünschen", async () => {
    settingsRepo.getAll.mockResolvedValue({ "songrequests.enabled": false });
    await runSongRequestForRedemption(redemption);

    expect(lookup.lookupSongMetadata).not.toHaveBeenCalled();
    expect(songrequestsRepo.insert).not.toHaveBeenCalled();
  });
});

describe("manuelles Hinzufügen (Dashboard, §3.5)", () => {
  it("lehnt leere und unbrauchbare Eingabe erklärbar ab", async () => {
    expect(await addSongRequestManually("   ")).toMatchObject({ ok: false, reason: "empty" });
    expect(await addSongRequestManually("Liebes fernsehen")).toMatchObject({ ok: false, reason: "invalid-link" });
    expect(lookup.lookupSongMetadata).not.toHaveBeenCalled();
    expect(songrequestsRepo.insert).not.toHaveBeenCalled();
  });

  it("versteht watch-Links, shorts und rohe IDs", async () => {
    await expect(addSongRequestManually("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42")).resolves.toMatchObject({
      ok: true,
      state: "queued",
    });
    await expect(addSongRequestManually("youtube.com/shorts/aaaaaaaaaaa")).resolves.toMatchObject({ ok: true });
    await expect(addSongRequestManually("bBBBBBBBBBB")).resolves.toMatchObject({ ok: true });

    expect(songrequestsRepo.insert.mock.calls.map((call) => (call[0] as SongRequest).videoId)).toEqual([
      "dQw4w9WgXcQ",
      "aaaaaaaaaaa",
      "bBBBBBBBBBB",
    ]);
  });

  it("meldet Lookup-Fehler als eigenen Grund (nicht als Speichelfehler)", async () => {
    lookup.lookupSongMetadata.mockRejectedValueOnce(new Error("oEmbed answered HTTP 404"));
    await expect(addSongRequestManually("dQw4w9WgXcQ")).resolves.toMatchObject({
      ok: false,
      reason: "lookup-failed",
    });
    expect(songrequestsRepo.insert).not.toHaveBeenCalled();
  });

  it("nutzt denselben Duplikat- und Limitschutz wie der Chat", async () => {
    await addSongRequestManually("dQw4w9WgXcQ");
    await expect(addSongRequestManually("dQw4w9WgXcQ")).resolves.toMatchObject({ ok: false, reason: "duplicate" });

    useSongRequestStore.setState({
      policy: { enabled: true, maxQueueLength: 2, approvalRequired: true, volume: 80 , playbackTarget: "app" as const},
      awaiting: [makeRequest("sr-a", "ccccccccccc", "awaiting_approval")],
    });
    await expect(addSongRequestManually("ddddddddddd")).resolves.toMatchObject({ ok: false, reason: "queue-full" });
  });

  it("zeichnet manuelle Wünsche als solche aus (fester Absender)", async () => {
    await addSongRequestManually("dQw4w9WgXcQ");
    expect(songrequestsRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({ requestedBy: { userId: "manual", displayName: "Manuell" } }),
      "queued",
    );
  });
});

describe("Auto-Start / Weiterlaufen (§3.5, V2: „Wenn keine aktuelle Wiedergabe: automatisch playNext()“)", () => {
  it("wartet mit dem ersten Wunsch auf Play", async () => {
    useSongRequestStore.setState({ current: null, queue: [makeRequest("sr-1", "vid-1")] });

    const stop = startSongRequestAutoStart();
    await settle();

    expect(useSongRequestStore.getState().current).toBeNull();
    expect(songrequestsRepo.updateState).not.toHaveBeenCalled();
    stop();
  });

  it("startet nicht, wenn songrequests.enabled false ist", async () => {
    settingsRepo.getAll.mockResolvedValue({ "songrequests.enabled": false });
    useSongRequestStore.setState({ current: null, queue: [makeRequest("sr-1", "vid-1")] });

    const stop = startSongRequestAutoStart();
    await settle();

    expect(useSongRequestStore.getState().current).toBeNull();
    expect(songrequestsRepo.updateState).not.toHaveBeenCalled();
    stop();
  });

  it("startet nichts, während etwas läuft, und rückt nach `played` automatisch weiter", async () => {
    useSongRequestStore.setState({
      current: makeRequest("sr-1", "vid-1", "playing"),
      queue: [makeRequest("sr-2", "vid-2")],
    });

    const stop = startSongRequestAutoStart();
    await settle();
    expect(useSongRequestStore.getState().current?.id).toBe("sr-1");
    expect(useSongRequestStore.getState().queue).toHaveLength(1);

    await useSongRequestStore.getState().onEnded();
    await settle();
    expect(useSongRequestStore.getState().current?.id).toBe("sr-2");
    stop();
  });

  it("startet erneut, wenn die Queue im Leerlauf wächst", async () => {
    useSongRequestStore.setState({ playbackStarted: true });
    const stop = startSongRequestAutoStart();
    await settle();
    expect(useSongRequestStore.getState().current).toBeNull();

    await useSongRequestStore.getState().enqueue({
      provider: "youtube",
      videoId: "vid-9",
      title: "Später gewünscht",
      channelTitle: "Kanal",
      requestedBy: { userId: "u", displayName: "Zuschauer" },
    });
    await settle();

    expect(useSongRequestStore.getState().current?.videoId).toBe("vid-9");
    stop();
  });

  it("zwei Beobachter erzeugen keinen Doppelstart", async () => {
    useSongRequestStore.setState({ playbackStarted: true });
    useSongRequestStore.setState({ current: null, queue: [makeRequest("sr-1", "vid-1"), makeRequest("sr-2", "vid-2")] });

    const stopA = startSongRequestAutoStart();
    const stopB = startSongRequestAutoStart();
    await settle();

    expect(useSongRequestStore.getState().current?.id).toBe("sr-1");
    expect(useSongRequestStore.getState().queue.map((sr) => sr.id)).toEqual(["sr-2"]);
    stopA();
    stopB();
  });

  it("nach dem Abbestellen startet nichts mehr (Achtung: StrictMode-Abbau)", async () => {
    const stop = startSongRequestAutoStart();
    await settle();
    stop();

    useSongRequestStore.setState({ current: null, queue: [makeRequest("sr-1", "vid-1")] });
    await settle();

    expect(useSongRequestStore.getState().current).toBeNull();
    expect(songrequestsRepo.updateState).not.toHaveBeenCalled();
  });
});

describe("Songplätze werden vor der Prüfung belegt (Audit M3)", () => {
  type Meta = { title: string; channelTitle: string };
  const releases: Array<(meta: Meta) => void> = [];
  const releaseAll = () => releases.splice(0).forEach((release) => release({ title: "Song A", channelTitle: "Kanal A" }));
  const policy = (extra: Record<string, unknown>) => settingsRepo.getAll.mockResolvedValue({ "songrequests.enabled": true, ...extra });
  const wish = (userId: string, videoId: string) => runSongRequestForChatMessage({ ...chatMessage(`!sr ${videoId}`), userId } as NormalizedChatMessage);
  const replies = () => chat.twitchChat.send.mock.calls.map((call) => [String(call[0]), (call as unknown[])[1]] as const);

  beforeEach(() => {
    releases.length = 0;
    lookup.lookupSongMetadata.mockImplementation(() => new Promise<Meta>((resolve) => releases.push(resolve)));
    // Speichern dauert: genau dazwischen lasen früher mehrere Wünsche denselben freien Platz.
    songrequestsRepo.insert.mockImplementation(async (d: Omit<SongRequest, "id" | "state" | "queuedAtMs">, state: SongRequestState = "queued") => {
      await Promise.resolve();
      await Promise.resolve();
      return { ...d, id: `new-${d.videoId}`, state, queuedAtMs: 1 };
    });
  });

  it.each([false, true])("zwei Wünsche auf den letzten Platz ergeben genau einen Eintrag (Freigabepflicht: %s)", async (approval) => {
    policy({ "songrequests.maxQueueLength": 1, "songrequests.approvalRequired": approval });
    const both = [wish("a", "aaaaaaaaaaa"), wish("b", "bbbbbbbbbbb")];
    await settle();
    releaseAll();
    await Promise.all(both);

    expect(lookup.lookupSongMetadata).toHaveBeenCalledTimes(1);
    expect(songrequestsRepo.insert).toHaveBeenCalledTimes(1);
    const state = useSongRequestStore.getState();
    expect(state.queue.length + state.awaiting.length).toBe(1);
    expect(replies()).toContainEqual([expect.stringContaining("Warteschlange ist gerade voll"), { repeatKey: "sr-queue-full" }]);
  });

  it("hält die Grenze auch beim gleichzeitigen Speichern ohne vorherige Prüfung ein", async () => {
    useSongRequestStore.setState({ policy: { enabled: true, maxQueueLength: 1, approvalRequired: false, volume: 80, playbackTarget: "app" } });
    const draft = (videoId: string) => ({ provider: "youtube" as const, videoId, title: "t", channelTitle: "k", requestedBy: { userId: videoId, displayName: "x" } });
    const outcomes = await Promise.all([
      useSongRequestStore.getState().enqueue(draft("aaaaaaaaaaa")),
      useSongRequestStore.getState().enqueue(draft("bbbbbbbbbbb")),
    ]);
    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, false]);
    expect(songrequestsRepo.insert).toHaveBeenCalledTimes(1);
    expect(useSongRequestStore.getState().queue).toHaveLength(1);
  });

  it("prüft je Zuschauer nur einen Wunsch gleichzeitig", async () => {
    const first = wish("a", "aaaaaaaaaaa");
    await settle();
    await wish("a", "bbbbbbbbbbb");
    expect(lookup.lookupSongMetadata).toHaveBeenCalledTimes(1);
    expect(replies().at(-1)).toEqual(["Dein letzter Songwunsch wird noch geprüft.", { repeatKey: "sr-still-checking" }]);
    releaseAll();
    await first;

    const next = wish("a", "bbbbbbbbbbb");
    await settle();
    releaseAll();
    await next;
    expect(useSongRequestStore.getState().queue).toHaveLength(2);
  });

  it("prüft höchstens fünf Wünsche gleichzeitig", async () => {
    const running = ["a", "b", "c", "d", "e"].map((user) => wish(user, user.repeat(11)));
    await settle();
    await wish("f", "fffffffffff");
    expect(lookup.lookupSongMetadata).toHaveBeenCalledTimes(5);
    expect(replies().at(-1)?.[1]).toEqual({ repeatKey: "sr-busy" });
    releaseAll();
    await Promise.all(running);
  });

  it("gibt den Platz nach einem Fehler wieder frei", async () => {
    policy({ "songrequests.maxQueueLength": 1 });
    lookup.lookupSongMetadata.mockRejectedValueOnce(new Error("HTTP 404"));
    await wish("a", "aaaaaaaaaaa");
    const next = wish("a", "bbbbbbbbbbb");
    await settle();
    releaseAll();
    await next;
    expect(useSongRequestStore.getState().queue.map((sr) => sr.videoId)).toEqual(["bbbbbbbbbbb"]);
  });

  it("bremst die Streamerin beim Hinzufügen im Dashboard nicht", async () => {
    const both = [addSongRequestManually("aaaaaaaaaaa"), addSongRequestManually("bbbbbbbbbbb")];
    await settle();
    releaseAll();
    await expect(Promise.all(both)).resolves.toMatchObject([{ ok: true }, { ok: true }]);
  });

  it("sendet die Erfolgsmeldung ohne Kennung", async () => {
    lookup.lookupSongMetadata.mockResolvedValue({ title: "Song A", channelTitle: "Kanal A" });
    await wish("a", "aaaaaaaaaaa");
    expect(chat.twitchChat.send.mock.calls.at(-1)).toHaveLength(1);
  });
});
