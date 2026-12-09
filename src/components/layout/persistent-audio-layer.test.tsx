// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SongRequest } from "@cactus/contracts";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useSongRequestStore } from "@/stores/useSongRequestStore";
import { loadAppPlayerApi } from "@/services/songrequests/app-player";
import { PersistentAudioLayer } from "./persistent-audio-layer";

const { db, settings } = vi.hoisted(() => ({
  db: { updateState: vi.fn(async () => undefined), setDuration: vi.fn(async () => undefined) },
  settings: { getAll: vi.fn(async (): Promise<Record<string, unknown>> => ({ "songrequests.enabled": true })), set: vi.fn(async () => undefined) },
}));
vi.mock("@/services/database/repositories/songrequests", () => ({ songrequestsRepo: db }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: settings }));
vi.mock("@/services/community/recap", () => ({ recordRecapEventSafely: vi.fn(async () => undefined) }));
// Der echte App-Player (Frame + postMessage) hat eigene Tests; hier steht die Attrappe dafür.
vi.mock("@/services/songrequests/app-player", () => ({
  loadAppPlayerApi: vi.fn(async () => (globalThis as unknown as { YT: unknown }).YT),
}));

function song(id: string, videoId: string, state: SongRequest["state"]): SongRequest {
  return { id, provider: "youtube", videoId, state, title: id, channelTitle: "channel",
    requestedBy: { userId: "viewer", displayName: "Viewer" }, queuedAtMs: 1 };
}

class Player {
  static created: Player[] = [];
  /** Der Player meldet bewusst einen anderen Wert als gesetzt wurde: nur so
   *  zeigt der Test, dass getVolume() wirklich gelesen wird (und nicht der
   *  SOLL-Wert zurückgegeben wird). */
  reportedVolume = 55;
  durationSec = 213;
  loadVideoById = vi.fn();
  destroy = vi.fn();
  playVideo = vi.fn();
  pauseVideo = vi.fn();
  setVolume = vi.fn();
  getVolume = vi.fn(() => this.reportedVolume);
  getDuration = vi.fn(() => this.durationSec);
  constructor(_element: HTMLElement, readonly options: Record<string, unknown>) {
    Player.created.push(this);
  }
  emit(name: string, data = 0): void {
    const events = this.options.events as Record<string, (event: { target: Player; data: number }) => void>;
    events[name]?.({ target: this, data });
  }
}

beforeEach(() => {
  Player.created = [];
  db.updateState.mockClear();
  db.setDuration.mockClear();
  settings.getAll.mockReset();
  // Diese Suite prüft den IFrame-Pfad im App-Fenster; das OBS-Ziel hat eigene Tests.
  settings.getAll.mockResolvedValue({ "songrequests.enabled": true, "songrequests.playbackTarget": "app" });
  settings.set.mockClear();
  useSongRequestStore.setState({
    policy: { ...useSongRequestStore.getState().policy, playbackTarget: "app" },
  });
});

afterEach(() => {
  cleanup();
  useSongRequestStore.setState({
    current: null,
    queue: [],
    awaiting: [],
    rejected: [],
    playbackStarted: false,
    history: [],
    isPlaying: false,
    volume: 80,
    playerVolume: null,
    playerMounted: false,
    error: null,
  });
  vi.unstubAllGlobals();
});

it("ein IFrame-Player beendet drei Queue-Einträge einschließlich gleicher Video-ID und Fehler", async () => {
  const first = song("first", "same-video", "playing");
  const second = song("second", "same-video", "queued");
  const third = song("third", "third-video", "queued");
  vi.stubGlobal("YT", { Player });
  useSongRequestStore.setState({ current: first, queue: [second, third], isPlaying: true });
  render(<LanguageProvider><PersistentAudioLayer /></LanguageProvider>);
  await waitFor(() => expect(Player.created).toHaveLength(1));
  const player = Player.created[0]!;
  expect(player.options).toMatchObject({ width: 320, height: 200 });

  await act(async () => {
    player.emit("onReady");
    player.emit("onStateChange", 1);
    player.emit("onStateChange", 0);
  });
  // Der Queue-Eintrag „second" hat dieselbe Video-ID wie der erste — ohne
  // id-bezogene Behandlung würde er als „already loaded" übersprungen.
  expect(useSongRequestStore.getState().current?.id).toBe("second");
  await act(async () => { player.emit("onError", 100); });
  expect(useSongRequestStore.getState().current?.id).toBe("third");
  await act(async () => {
    player.emit("onStateChange", 1);
    player.emit("onStateChange", 0);
  });
  expect(useSongRequestStore.getState().current).toBeNull();
  expect(Player.created).toHaveLength(1);
  expect(player.loadVideoById.mock.calls).toEqual([
    [{ videoId: "same-video" }], [{ videoId: "same-video" }], [{ videoId: "third-video" }],
  ]);
  expect(db.updateState.mock.calls).toEqual([
    ["first", "played", undefined], ["second", "playing"], ["second", "failed", "youtube-playback-error (100)"],
    ["third", "playing"], ["third", "played", undefined],
  ]);
});

it("legt die Settings-Lautstärke an den Player an und meldet dessen getVolume() zurück", async () => {
  vi.stubGlobal("YT", { Player });
  useSongRequestStore.setState({ current: song("a", "vid-a", "playing"), isPlaying: true, volume: 40 });
  render(<LanguageProvider><PersistentAudioLayer /></LanguageProvider>);
  await waitFor(() => expect(Player.created).toHaveLength(1));
  const player = Player.created[0]!;

  await act(async () => { player.emit("onReady"); });
  expect(player.setVolume).toHaveBeenCalledWith(40);
  // Nicht der SOLL-Wert, sondern was der Player tatsächlich meldet (55):
  expect(useSongRequestStore.getState().playerVolume).toBe(55);

  await act(async () => {
    await useSongRequestStore.getState().setVolume(72);
  });
  expect(settings.set).toHaveBeenCalledWith("songrequests.volume", 72);
  expect(player.setVolume).toHaveBeenLastCalledWith(72);
});

it("trägt die echte Videolänge des Players nach (oEmbed kennt keine)", async () => {
  vi.stubGlobal("YT", { Player });
  useSongRequestStore.setState({ current: song("a", "vid-a", "playing"), isPlaying: true });
  render(<LanguageProvider><PersistentAudioLayer /></LanguageProvider>);
  await waitFor(() => expect(Player.created).toHaveLength(1));
  const player = Player.created[0]!;
  player.durationSec = 187;

  await act(async () => {
    player.emit("onReady");
    player.emit("onStateChange", 1);
  });

  expect(db.setDuration).toHaveBeenCalledWith("a", 187);
  expect(useSongRequestStore.getState().current?.durationSec).toBe(187);

  // Eine Länge ist bekannt ⇒ kein zweiter Schreibvorgang pro State-Event.
  db.setDuration.mockClear();
  await act(async () => { player.emit("onStateChange", 2); });
  await act(async () => { player.emit("onStateChange", 1); });
  expect(db.setDuration).not.toHaveBeenCalled();
});

it("meldet keine Länge, solange der Player sie noch nicht kennt (0 = unbekannt)", async () => {
  vi.stubGlobal("YT", { Player });
  useSongRequestStore.setState({ current: song("a", "vid-a", "playing"), isPlaying: true });
  render(<LanguageProvider><PersistentAudioLayer /></LanguageProvider>);
  await waitFor(() => expect(Player.created).toHaveLength(1));
  const player = Player.created[0]!;
  player.durationSec = 0;

  await act(async () => {
    player.emit("onReady");
    player.emit("onStateChange", 1);
  });

  expect(db.setDuration).not.toHaveBeenCalled();
  expect(useSongRequestStore.getState().current?.durationSec).toBeUndefined();
});

it("wartet beim Mount auf Play und startet dann den ersten Eintrag", async () => {
  vi.stubGlobal("YT", { Player });
  useSongRequestStore.setState({ current: null, queue: [song("q1", "vid-q1", "queued")] });

  render(<LanguageProvider><PersistentAudioLayer /></LanguageProvider>);

  expect(Player.created).toHaveLength(0);
  await act(async () => { await useSongRequestStore.getState().play(); });
  await waitFor(() => expect(useSongRequestStore.getState().current?.id).toBe("q1"));
  await waitFor(() => expect(Player.created).toHaveLength(1));
  expect(db.updateState).toHaveBeenCalledWith("q1", "playing");
});

it("startet nichts, wenn songrequests.enabled false ist", async () => {
  settings.getAll.mockResolvedValue({ "songrequests.enabled": false, "songrequests.playbackTarget": "app" });
  vi.stubGlobal("YT", { Player });
  useSongRequestStore.setState({ current: null, queue: [song("q1", "vid-q1", "queued")] });

  render(<LanguageProvider><PersistentAudioLayer /></LanguageProvider>);
  await act(async () => {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
  });

  expect(useSongRequestStore.getState().current).toBeNull();
  expect(Player.created).toHaveLength(0);
  expect(db.updateState).not.toHaveBeenCalled();
});

it("lässt nach `played` automatisch den nächsten Titel an denselben Player", async () => {
  vi.stubGlobal("YT", { Player });
  settings.getAll.mockResolvedValue({ "songrequests.enabled": true, "songrequests.playbackTarget": "app" });
  useSongRequestStore.setState({
    current: song("q1", "vid-q1", "playing"),
    queue: [song("q2", "vid-q2", "queued")],
    isPlaying: true,
  });
  render(<LanguageProvider><PersistentAudioLayer /></LanguageProvider>);
  await waitFor(() => expect(Player.created).toHaveLength(1));
  const player = Player.created[0]!;

  await act(async () => {
    player.emit("onReady");
    player.emit("onStateChange", 1);
    player.emit("onStateChange", 0); // ENDED
  });

  expect(useSongRequestStore.getState().current?.id).toBe("q2");
  // Derselbe Player, nur neu geladen — und es wurde nichts doppelt gestartet.
  expect(Player.created).toHaveLength(1);
  expect(player.loadVideoById).toHaveBeenCalledWith({ videoId: "vid-q2" });
});

it("behält den ausgewählten Song bei blockiertem Autoplay und erlaubt einen neuen Startversuch", async () => {
  vi.stubGlobal("YT", { Player });
  useSongRequestStore.setState({ current: song("q1", "vid-q1", "playing"), isPlaying: true });
  render(<LanguageProvider><PersistentAudioLayer /></LanguageProvider>);
  await waitFor(() => expect(Player.created).toHaveLength(1));
  const player = Player.created[0]!;
  await act(async () => {
    player.emit("onReady");
    player.emit("onAutoplayBlocked");
  });
  expect(useSongRequestStore.getState()).toMatchObject({
    current: { id: "q1" },
    isPlaying: false,
    error: "playback-autoplay-blocked",
  });
  await act(async () => { await useSongRequestStore.getState().play(); });
  expect(player.playVideo).toHaveBeenCalledTimes(1);
  expect(db.updateState).not.toHaveBeenCalled();
});

it("behält denselben Player beim Entfernen und Wiederanzeigen des Dashboard-Slots", async () => {
  vi.stubGlobal("YT", { Player });
  useSongRequestStore.setState({ current: song("q1", "vid-q1", "playing"), isPlaying: true });
  const page = (dashboard: boolean) => (
    <LanguageProvider>
      <div>
        {dashboard ? <div key="dashboard" data-song-video-slot /> : <div key="settings">Settings</div>}
        <PersistentAudioLayer key="player" />
      </div>
    </LanguageProvider>
  );
  const view = render(page(true));
  await waitFor(() => expect(Player.created).toHaveLength(1));
  const player = Player.created[0]!;
  await act(async () => { player.emit("onReady"); player.emit("onStateChange", 1); });
  view.rerender(page(false));
  view.rerender(page(true));
  expect(Player.created).toHaveLength(1);
  expect(player.destroy).not.toHaveBeenCalled();
  expect(player.pauseVideo).not.toHaveBeenCalled();
  expect(player.loadVideoById).toHaveBeenCalledTimes(1);
});

it("behält den Song bei YouTube-Fehler 153 und baut beim neuen Versuch einen frischen Player", async () => {
  vi.stubGlobal("YT", { Player });
  useSongRequestStore.setState({
    current: song("q1", "vid-q1", "playing"), queue: [song("q2", "vid-q2", "queued")], isPlaying: true,
  });
  render(<LanguageProvider><PersistentAudioLayer /></LanguageProvider>);
  await waitFor(() => expect(Player.created).toHaveLength(1));
  const player = Player.created[0]!;
  await act(async () => { player.emit("onReady"); player.emit("onError", 153); });

  expect(useSongRequestStore.getState()).toMatchObject({
    current: { id: "q1" }, isPlaying: false, error: "youtube-playback-error (153)",
  });
  expect(db.updateState).not.toHaveBeenCalled();

  await act(async () => { await useSongRequestStore.getState().play(); });
  await waitFor(() => expect(Player.created).toHaveLength(2));
  expect(player.destroy).toHaveBeenCalled();
  await act(async () => { Player.created[1]!.emit("onReady"); });
  expect(Player.created[1]!.loadVideoById).toHaveBeenCalledWith({ videoId: "vid-q1" });
});

it("Überspringen nach Fehler 153 räumt den Hinweis weg und lädt den nächsten Titel", async () => {
  vi.stubGlobal("YT", { Player });
  useSongRequestStore.setState({
    current: song("q1", "vid-q1", "playing"), queue: [song("q2", "vid-q2", "queued")], isPlaying: true,
  });
  render(<LanguageProvider><PersistentAudioLayer /></LanguageProvider>);
  await waitFor(() => expect(Player.created).toHaveLength(1));
  const player = Player.created[0]!;
  await act(async () => { player.emit("onReady"); player.emit("onError", 153); });

  await act(async () => { await useSongRequestStore.getState().skip(); });
  expect(useSongRequestStore.getState()).toMatchObject({ current: { id: "q2" }, error: null });
  expect(player.loadVideoById).toHaveBeenLastCalledWith({ videoId: "vid-q2" });
});

it("meldet ein gestopptes Gateway als behebbaren Fehler, ohne den Song zu verlieren", async () => {
  vi.mocked(loadAppPlayerApi).mockRejectedValueOnce(new Error("app-player-gateway-stopped"));
  useSongRequestStore.setState({ current: song("q1", "vid-q1", "playing"), isPlaying: true });
  render(<LanguageProvider><PersistentAudioLayer /></LanguageProvider>);
  await waitFor(() => expect(useSongRequestStore.getState().error).toBe("app-player-gateway-stopped"));
  expect(useSongRequestStore.getState().current?.id).toBe("q1");
  expect(db.updateState).not.toHaveBeenCalled();
});
