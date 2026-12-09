// @vitest-environment jsdom
/**
 * SongRequestControls (§3.5): Die Fläche ist die einzige Stelle, an der der
 * Streamer freigibt, ablehnt, entfernt, leert, manuell hinzufügt und die
 * Lautstärke ändert. Geprüft wird der Weg Klick → Store → Persistenzaufruf
 * (echter Store, gemockte Repos), damit ein Knopf nicht nur „klickbar" ist,
 * sondern den richtigen Zustandsübergang schreibt.
 *
 * Der Bestand wird über `world()` gesetzt: die Fläche lädt beim Mount, ein
 * gemockter Leerbestand würde die Test-Situation sonst wieder wegnehmen.
 */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SongRequest, SongRequestState } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useSongRequestStore } from "@/stores/useSongRequestStore";

const { db, settings, hook } = vi.hoisted(() => ({
  db: {
    listPending: vi.fn(),
    listAwaitingApproval: vi.fn(),
    listByState: vi.fn(),
    insert: vi.fn(),
    updateState: vi.fn(),
    markStates: vi.fn(),
    setDuration: vi.fn(),
  },
  settings: { getAll: vi.fn(), set: vi.fn() },
  hook: { addSongRequestManually: vi.fn() },
}));

vi.mock("@/services/database/repositories/songrequests", () => ({
  songrequestsRepo: db,
}));
vi.mock("@/services/database/repositories/settings", () => ({
  settingsRepo: settings,
}));
vi.mock("@/services/community/recap", () => ({
  recordRecapEventSafely: vi.fn(async () => undefined),
}));
vi.mock("@/services/gateway", () => ({
  gatewayService: {
    pair: vi.fn(async (route: string) => ({
      instanceId: "inst-1",
      overlayId: "ov-music",
      route,
      token: "tok-music",
      url: `http://127.0.0.1:18455/overlay/${route}?token=tok-music`,
    })),
    getInfo: vi.fn(async () => ({
      instanceId: "inst-1",
      running: true,
      port: 18455,
      baseUrl: "http://127.0.0.1:18455",
    })),
    start: vi.fn(async () => ({
      instanceId: "inst-1",
      running: true,
      port: 18455,
      baseUrl: "http://127.0.0.1:18455",
    })),
    stop: vi.fn(),
    unpair: vi.fn(),
  },
  isStalePairing: () => false,
  isNotPairedError: () => false,
  MUSIC_NOT_PAIRED:
    "music source is not paired — pair the Music overlay on the Overlays page",
}));
vi.mock("@/hooks/use-songrequests", () => ({
  addSongRequestManually: hook.addSongRequestManually,
  isManualRequest: (sr: SongRequest) => sr.requestedBy.userId === "manual",
  startSongRequestAutoStart: () => () => undefined,
}));

import { SongRequestControls } from "./song-request-controls";

function song(
  id: string,
  state: SongRequestState,
  over: Partial<SongRequest> = {},
): SongRequest {
  return {
    id,
    provider: "youtube",
    videoId: `vid-${id}`,
    title: `Titel ${id}`,
    channelTitle: "Kanal",
    requestedBy: { userId: "viewer-1", displayName: "CactusFan" },
    state,
    queuedAtMs: 1,
    ...over,
  };
}

/** Bestand so setzen, dass er den Mount-Reload überlebt. */
function world(
  over: {
    queue?: SongRequest[];
    awaiting?: SongRequest[];
    rejected?: SongRequest[];
    current?: SongRequest | null;
  } = {},
): void {
  const queue = over.queue ?? [];
  const awaiting = over.awaiting ?? [];
  const rejected = over.rejected ?? [];
  db.listPending.mockResolvedValue(queue);
  db.listAwaitingApproval.mockResolvedValue(awaiting);
  db.listByState.mockImplementation(async (state: SongRequestState) =>
    state === "rejected" ? rejected : [],
  );
  useSongRequestStore.setState({
    queue,
    awaiting,
    rejected,
    history: [],
    ...(over.current !== undefined ? { current: over.current } : {}),
  });
}

function show() {
  return render(
    <LanguageProvider>
      <SongRequestControls />
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  for (const fn of Object.values(db)) fn.mockReset();
  for (const fn of Object.values(settings)) fn.mockReset();
  db.updateState.mockImplementation(
    async (id: string, state: SongRequestState, reason?: string) =>
      song(id, state, reason !== undefined ? { errorReason: reason } : {}),
  );
  db.markStates.mockResolvedValue(2);
  db.insert.mockImplementation(
    async (
      d: Omit<SongRequest, "id" | "state" | "queuedAtMs">,
      state: SongRequestState = "queued",
    ) => ({
      ...d,
      id: `new-${d.videoId}`,
      state,
      queuedAtMs: 1,
    }),
  );
  settings.getAll.mockResolvedValue({
    "songrequests.enabled": true,
    "songrequests.approvalRequired": true,
  });
  settings.set.mockResolvedValue(undefined);
  hook.addSongRequestManually.mockReset();

  world();
  useSongRequestStore.setState({
    current: null,
    playerMounted: false,
    isPlaying: false,
    volume: 80,
    playerVolume: null,
    policy: {
      enabled: true,
      maxQueueLength: 20,
      approvalRequired: true,
      volume: 80,
      playbackTarget: "app" as const,
    },
    loading: false,
    error: null,
  });
});

afterEach(() => {
  cleanup();
});

describe("Freigabepuffer", () => {
  it("zeigt den Puffer und schreibt bei Freigabe den Übergang nach queued", async () => {
    world({ awaiting: [song("sr-a", "awaiting_approval")] });
    show();

    await userEvent.click(
      await screen.findByRole("button", { name: "Freigeben" }),
    );

    await waitFor(() =>
      expect(db.updateState).toHaveBeenCalledWith("sr-a", "queued"),
    );
    expect(useSongRequestStore.getState().awaiting).toEqual([]);
  });

  it("lehnt mit getipptem Grund ab und der Grund bleibt sichtbar", async () => {
    world({ awaiting: [song("sr-a", "awaiting_approval")] });
    show();

    await screen.findByRole("button", { name: "Ablehnen" });
    await userEvent.type(
      screen.getByLabelText("Grund für Ablehnungen"),
      "passt nicht ins Thema",
    );
    await userEvent.click(screen.getByRole("button", { name: "Ablehnen" }));

    await waitFor(() =>
      expect(db.updateState).toHaveBeenCalledWith(
        "sr-a",
        "rejected",
        "passt nicht ins Thema",
      ),
    );
    const bereich = await screen.findByRole("region", {
      name: "Zuletzt abgelehnt",
    });
    expect(within(bereich).getByText(/passt nicht ins Thema/)).toBeTruthy();
  });

  it("ohne getippten Grund bleibt ein übersetztes Schlüsselwort, kein leerer Grund", async () => {
    world({ awaiting: [song("sr-a", "awaiting_approval")] });
    show();

    await userEvent.click(
      await screen.findByRole("button", { name: "Ablehnen" }),
    );

    await waitFor(() =>
      expect(db.updateState).toHaveBeenCalledWith(
        "sr-a",
        "rejected",
        "rejected",
      ),
    );
    const bereich = await screen.findByRole("region", {
      name: "Zuletzt abgelehnt",
    });
    expect(within(bereich).getByText("Grund: abgelehnt")).toBeTruthy();
  });

  it("zeigt die Zähler für Warteschlange und Freigaben", async () => {
    world({
      queue: [song("sr-1", "queued"), song("sr-2", "queued")],
      awaiting: [song("sr-a", "awaiting_approval")],
    });
    show();

    expect(await screen.findByText("Wartet auf Freigabe (1)")).toBeTruthy();
  });
});

describe("Warteschlange", () => {
  it("entfernt einen wartenden Wunsch als removed (nicht skipped)", async () => {
    world({ queue: [song("sr-1", "queued")] });
    show();

    await userEvent.click(
      await screen.findByRole("button", { name: /entfernen/i }),
    );

    await waitFor(() =>
      expect(db.updateState).toHaveBeenCalledWith("sr-1", "removed"),
    );
    expect(db.updateState).not.toHaveBeenCalledWith("sr-1", "skipped");
    expect(useSongRequestStore.getState().queue).toEqual([]);
  });

  it("leeren braucht zwei Klicks und lässt den laufenden Song in Ruhe", async () => {
    world({
      current: song("sr-0", "playing"),
      queue: [song("sr-1", "queued")],
      awaiting: [song("sr-2", "awaiting_approval")],
    });
    show();

    const leeren = await screen.findByRole("button", { name: "Leeren" });
    await userEvent.click(leeren);
    // Erster Klick ist nur die Rückfrage — geschrieben wird noch nichts.
    expect(db.markStates).not.toHaveBeenCalled();

    await userEvent.click(
      await screen.findByRole("button", { name: "Wirklich leeren?" }),
    );

    await waitFor(() =>
      expect(db.markStates).toHaveBeenCalledWith(["sr-1", "sr-2"], "removed"),
    );
    const s = useSongRequestStore.getState();
    expect(s.current?.id).toBe("sr-0");
    expect(s.queue).toEqual([]);
    expect(s.awaiting).toEqual([]);
  });

  it("ist beim Leeren der leeren Queue deaktiviert (kein Erfolg ohne Tatbestand)", async () => {
    world();
    show();
    const leeren = await screen.findByRole("button", { name: "Leeren" });
    expect(leeren.hasAttribute("disabled")).toBe(true);
    await userEvent.click(leeren);
    expect(db.markStates).not.toHaveBeenCalled();
  });
});

describe("Wiedergabe und Lautstärke", () => {
  it("Pause-Knopf dreht den Wiedergabe-Sollwert", async () => {
    world({ current: song("sr-0", "playing") });
    useSongRequestStore.setState({ isPlaying: true });
    show();

    await userEvent.click(await screen.findByRole("button", { name: "Pause" }));

    expect(useSongRequestStore.getState().isPlaying).toBe(false);
  });

  it("legt den Slider sofort als Settings-Key an", async () => {
    world();
    show();
    const slider = await screen.findByRole("slider");

    await act(async () => {
      fireEvent.change(slider, { target: { value: "35" } });
    });

    await waitFor(() =>
      expect(settings.set).toHaveBeenCalledWith("songrequests.volume", 35),
    );
    expect(useSongRequestStore.getState().volume).toBe(35);
  });

  it("zeigt die Abweichung, die der Player meldet", async () => {
    world();
    useSongRequestStore.setState({ volume: 40, playerVolume: 62 });
    show();
    await screen.findByRole("slider");
    expect(screen.getByText("Der Player meldet 62 %.")).toBeTruthy();
  });
});

describe("Manuell hinzufügen", () => {
  it("zeigt eine abgelehnte Eingabe und löscht sie nicht still", async () => {
    world();
    hook.addSongRequestManually.mockResolvedValue({
      ok: false,
      reason: "invalid-link",
      message: "xyz",
    });
    show();

    const feld = await screen.findByPlaceholderText(
      /YouTube-URL oder Video-ID/,
    );
    await userEvent.type(feld, "https://example.com/x");
    await userEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));

    await waitFor(() =>
      expect(hook.addSongRequestManually).toHaveBeenCalledWith(
        "https://example.com/x",
      ),
    );
    expect(screen.getByText(/keine gültige YouTube-URL/)).toBeTruthy();
    // Eingabe bleibt erhalten, damit der Nutzer sie korrigieren kann.
    expect((feld as HTMLInputElement).value).toBe("https://example.com/x");
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("meldet die Warteschlange als Erfolg und leert das Feld", async () => {
    world();
    hook.addSongRequestManually.mockResolvedValue({
      ok: true,
      title: "Song A",
      state: "queued",
    });
    show();

    const feld = await screen.findByPlaceholderText(
      /YouTube-URL oder Video-ID/,
    );
    await userEvent.type(feld, "dQw4w9WgXcQ");
    await userEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));

    await waitFor(() =>
      expect(
        screen.getByText(/„Song A“ ist in der Warteschlange/),
      ).toBeTruthy(),
    );
    expect((feld as HTMLInputElement).value).toBe("");
  });

  it("unterscheidet Freigabepuffer von der Warteschlange", async () => {
    world();
    hook.addSongRequestManually.mockResolvedValue({
      ok: true,
      title: "Song A",
      state: "awaiting_approval",
    });
    show();

    await userEvent.type(
      await screen.findByPlaceholderText(/YouTube-URL oder Video-ID/),
      "dQw4w9WgXcQ",
    );
    await userEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));

    await waitFor(() =>
      expect(screen.getByText(/„Song A“ wartet auf Freigabe/)).toBeTruthy(),
    );
  });

  async function submitAndWatch(): Promise<void> {
    show();
    await userEvent.type(
      await screen.findByPlaceholderText(/YouTube-URL oder Video-ID/),
      "dQw4w9WgXcQ",
    );
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));
    });
  }

  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  it("blendet die Erfolgsmeldung nach wenigen Sekunden wieder aus", async () => {
    world();
    hook.addSongRequestManually.mockResolvedValue({
      ok: true,
      title: "Song A",
      state: "awaiting_approval",
    });
    try {
      await submitAndWatch();
      await wait(4000);
      expect(screen.getByText(/„Song A“ wartet auf Freigabe/)).toBeTruthy();
      await wait(1500);
      expect(screen.queryByText(/„Song A“ wartet auf Freigabe/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lässt eine Fehlermeldung stehen, bis eine neue sie ablöst", async () => {
    world();
    hook.addSongRequestManually.mockResolvedValue({ ok: false, reason: "duplicate", message: "x" });
    try {
      await submitAndWatch();
      await wait(60_000);
      expect(screen.getAllByRole("alert").length).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sendet bei leerer Eingabe gar nichts", async () => {
    world();
    show();
    await screen.findByPlaceholderText(/YouTube-URL oder Video-ID/);
    const absenden = screen.getByRole("button", { name: "Hinzufügen" });
    expect(absenden.hasAttribute("disabled")).toBe(true);
    expect(hook.addSongRequestManually).not.toHaveBeenCalled();
  });
});

describe("Musikquelle (OBS-Ziel, Generalprobe 16.11.2026)", () => {
  async function overlayWorld(paired: boolean): Promise<void> {
    const { useOverlayStore } = await import("@/stores/useOverlayStore");
    useOverlayStore.setState({
      gateway: {
        instanceId: "inst-1",
        running: true,
        port: 18455,
        baseUrl: "http://127.0.0.1:18455",
      },
      pairings: paired
        ? [
            {
              instanceId: "inst-1",
              overlayId: "ov-music",
              route: "music",
              token: "tok-music",
              url: "http://127.0.0.1:18455/overlay/music?token=tok-music",
              storedAtMs: 1,
            },
          ]
        : [],
    });
  }

  it("ohne Kopplung: Chip + „Musikquelle einrichten“ koppelt und kopiert die OBS-Daten", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: vi.fn(async (text: string) => void written.push(text)),
      },
      configurable: true,
    });
    await overlayWorld(false);
    world();
    show();
    const chip = await screen.findByTestId("music-source-chip");
    expect(chip.getAttribute("data-state")).toBe("unpaired");

    await userEvent.click(screen.getByTestId("music-source-setup"));
    const { gatewayService } = await import("@/services/gateway");
    await waitFor(() =>
      expect(gatewayService.pair).toHaveBeenCalledWith("music"),
    );
    await waitFor(() => expect(written).toHaveLength(1));
    // Auch eine 127.0.0.1-Antwort wird für die Musikquelle auf localhost umgestellt.
    expect(written[0]).toContain(
      "http://localhost:18455/overlay/music?token=tok-music",
    );
    expect(written[0]).toContain("320 × 180 px");
  });

  it("gekoppelt, aber OBS-Quelle nicht verbunden: Chip warnt, Fehlertext ist deutsch", async () => {
    await overlayWorld(true);
    world({ current: song("c1", "playing") });
    show();
    await screen.findByTestId("music-source-chip");
    // Fehler NACH dem Mount setzen — der Lade-Erfolg beim Mount räumt `error` auf.
    act(() => {
      useSongRequestStore.setState({
        isPlaying: true,
        error:
          "OBS music source is not connected — is OBS open with the Music source?",
      });
    });
    const chip = screen.getByTestId("music-source-chip");
    expect(chip.getAttribute("data-state")).toBe("disconnected");
    expect(chip.textContent).toContain("nicht verbunden");
    expect(
      screen.getByText(/OBS-Musikquelle ist nicht verbunden/),
    ).toBeTruthy();
    expect(screen.queryByText(/is OBS open with the Music source/)).toBeNull();
  });

  it("Ziel App-Fenster: kein Musikquellen-Chip", async () => {
    await overlayWorld(false);
    world();
    // Ziel kommt aus den Settings — der Mount-Reload würde ein reines setState überschreiben.
    settings.getAll.mockResolvedValue({
      "songrequests.enabled": true,
      "songrequests.playbackTarget": "app",
    });
    show();
    await screen.findByRole("slider");
    expect(screen.queryByTestId("music-source-chip")).toBeNull();
  });
});

describe("Player-Anzeige (16.11.2026)", () => {
  it("zeigt Artwork, Fortschritt und Spieluhr aus der Player-Meldung", async () => {
    const current = song("c1", "playing", { durationSec: 200 });
    world({ current });
    useSongRequestStore.setState({
      isPlaying: false,
      progress: { requestId: "c1", positionSec: 30, atMs: Date.now() },
    });
    show();
    const player = await screen.findByTestId("sr-player");
    expect(player.querySelector("img")?.getAttribute("src")).toContain(
      "vid-c1",
    );
    const progress = within(player).getByTestId("sr-progress");
    expect(within(player).getByTestId("sr-progress-elapsed").textContent).toBe(
      "0:30",
    );
    expect(progress.textContent).toContain("3:20");
  });

  it("Meldungen eines anderen Titels zählen nicht als Fortschritt", async () => {
    world({ current: song("c2", "playing", { durationSec: 100 }) });
    useSongRequestStore.setState({
      progress: { requestId: "c1", positionSec: 30, atMs: Date.now() },
    });
    show();
    const player = await screen.findByTestId("sr-player");
    expect(within(player).getByTestId("sr-progress-elapsed").textContent).toBe(
      "–:––",
    );
  });
});

describe("Player-Fehler mit Anleitung", () => {
  it.each([
    ["app", "OBS-Musikquelle"],
    ["obs", "http://localhost"],
  ])("erklärt Fehler 153 (%s), behält den Hinweis beim Neuladen und startet neu", async (target, advice) => {
    settings.getAll.mockResolvedValue({ "songrequests.enabled": true, "songrequests.playbackTarget": target });
    world({ current: song("sr-a", "playing") });
    useSongRequestStore.setState({ error: "youtube-playback-error (153)", playerMounted: true, playbackAttempt: 0 });
    show();

    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(alert.textContent).toContain(advice));
    expect(alert.textContent).toContain("Fehler 153");
    expect(alert.textContent).toContain("So behebst du es");
    expect(alert.textContent).not.toContain("youtube-playback-error");

    await userEvent.click(within(alert).getByRole("button", { name: "Erneut versuchen" }));
    expect(useSongRequestStore.getState()).toMatchObject({ error: null, isPlaying: true, playbackAttempt: 1 });
  });

  it("der Hinweis bleibt, wenn währenddessen ein Wunsch eingereiht wird", async () => {
    useSongRequestStore.setState({ current: song("sr-a", "playing"), error: "youtube-playback-error (153)" });
    await act(async () => {
      await useSongRequestStore.getState().enqueue({
        provider: "youtube", videoId: "vid-neu", title: "Neu", channelTitle: "Kanal",
        requestedBy: { userId: "viewer-2", displayName: "Zweite" },
      });
    });
    expect(useSongRequestStore.getState().error).toBe("youtube-playback-error (153)");
  });
});
