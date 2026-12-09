// @vitest-environment jsdom
/**
 * Dashboard-Chat-Widget mit Eingabefeld (§16; V2: ChatEmbed mit Eingabe,
 * rebuild/05-DASHBOARD-WIDGETS.md:8, Plattformbefehle im Eingabefeld,
 * FUNKTIONSKATALOG_DE.md:82 ff.).
 *
 * Getestet wird das vereinbarte Verhalten — und ausdrücklich NICHTS darüber
 * hinaus:
 * - Senden geht über GENAU EINEN twitchChat.send-Aufruf, Text unverändert
 *   (auch Schrägstrich- und Bot-Befehle). Das Feld führt nichts lokal aus,
 *   weil der Bot seine Nachricht über IRC zurückbekommt und use-commands sie
 *   dort genau einmal auswertet (Doppel-Ausführung ist der Fehlerfall).
 * - Ohne Twitch-Verbindung ist Senden nicht möglich (auch nicht per Enter).
 * - Leereingabe wird verhindert, Fehler sind sichtbar, nach Erfolg ist das
 *   Feld leer.
 * - Es existiert kein Puffer: nur ein Versuch pro Absenden, kein Nachholen.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { NormalizedChatMessage } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useChatStore } from "@/stores/useChatStore";
import { useConnectionStore } from "@/stores/useConnectionStore";

const {
  twitchChat,
  twitchApi,
  communityRepo,
  eventsRepo,
  soundsRepo,
  rewardsRepo,
} = vi.hoisted(() => ({
  twitchChat: { send: vi.fn() },
  twitchApi: {
    deleteChatMessage: vi.fn(),
    updateChatSettings: vi.fn(),
    timeoutUser: vi.fn(),
    banUser: vi.fn(),
    sendShoutout: vi.fn(),
    getShieldModeStatus: vi.fn(async () => ({ isActive: false })),
    listUnbanRequests: vi.fn(async () => []),
  },
  communityRepo: {
    listPolls: vi.fn(),
    createPoll: vi.fn(),
    votePoll: vi.fn(),
    setPollStatus: vi.fn(),
    getPoll: vi.fn(),
  },
  eventsRepo: { listRecentActivity: vi.fn(), subscribeRecentActivity: vi.fn() },
  soundsRepo: { list: vi.fn() },
  rewardsRepo: { list: vi.fn() },
}));

// Plattformsperren im Test aus, damit der YouTube-Pfad weiter geprüft wird.
vi.mock("@/lib/platform-locks", () => ({ isPlatformLocked: () => false }));
vi.mock("@/services/twitch/chat", () => ({ twitchChat }));
vi.mock("@/services/twitch/api", () => ({ twitchApi }));
vi.mock("@/services/twitch/scopes", () => ({ missingScopes: async () => [] }));
vi.mock("@/services/database", () => ({ communityRepo, commandsRepo: {} }));
vi.mock("@/services/database/repositories/community", () => ({
  communityRepo,
}));
vi.mock("@/services/database/repositories/events", () => ({
  eventsRepo: {
    listRecentActivity: eventsRepo.listRecentActivity,
    subscribeRecentActivity: eventsRepo.subscribeRecentActivity,
  },
}));
vi.mock("@/services/database/repositories/sounds", () => ({ soundsRepo }));
vi.mock("@/services/database/repositories/rewards", () => ({ rewardsRepo }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { ChatWidget, WIDGET_COMPONENTS } from "./widgets";
import { LiveQueuesWidget } from "./live-queues-widget";
import { ObsStatsWidget } from "./obs-stats-widget";
import { QuickActionsWidget } from "./quick-actions-widget";
import { SongRequestControls } from "./song-request-controls";

function message(index: number): NormalizedChatMessage {
  return {
    id: `twitch:m-${index}`,
    provider: "twitch",
    channelId: "4242",
    channelName: "kanal",
    messageId: `m-${index}`,
    userId: "u-1",
    displayName: "Zuschauer",
    roles: ["everyone"],
    text: `Nachricht ${index}`,
    timestampMs: 1_700_000_000_000 + index,
  };
}

function show() {
  return render(
    <LanguageProvider>
      <MemoryRouter>
        <ChatWidget />
      </MemoryRouter>
    </LanguageProvider>,
  );
}

const composer = () =>
  screen.getByRole("combobox", { name: "Nachricht an den Twitch-Chat" });

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  vi.resetAllMocks();
  twitchChat.send.mockReturnValue(undefined);
  eventsRepo.listRecentActivity.mockResolvedValue([]);
  eventsRepo.subscribeRecentActivity.mockReturnValue(() => {});
  soundsRepo.list.mockResolvedValue([]);
  rewardsRepo.list.mockResolvedValue([]);
  communityRepo.listPolls.mockResolvedValue([]);
  useChatStore.setState({
    messages: [message(1)],
    pause: false,
    droppedCount: 0,
  });
  useConnectionStore.getState().resetAll();
});

afterEach(() => {
  cleanup();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("Twitch-GIFs im Chat-Widget", () => {
  it("zeigt das GIF statt des Platzhaltertexts", () => {
    useChatStore.setState({
      messages: [{ ...message(2), text: "[Heart Love GIF by LINE FRIENDS]", gifs: [{ id: "a", start: 0, end: 31, url: "https://i.giphy.com/a.gif" }] }],
    });
    show();
    expect(screen.getByRole("img", { name: "Heart Love GIF by LINE FRIENDS" })).toHaveAttribute("src", "https://i.giphy.com/a.gif");
    expect(screen.queryByText("[Heart Love GIF by LINE FRIENDS]")).toBeNull();
  });
});

describe("Chat-Eingabefeld im Dashboard-Widget", () => {
  it("ist bei verbundenem Twitch-Chat benutzbar und sendet den Text genau einmal, unverändert", async () => {
    useConnectionStore.getState().setTwitch("chat", "connected");
    show();

    await userEvent.type(composer(), "  halle lole  ");
    await userEvent.click(screen.getByRole("button", { name: "Senden" }));

    expect(twitchChat.send).toHaveBeenCalledExactlyOnceWith("halle lole", { manual: true });
    // Nach Erfolg ist das Feld leer (kein hängender Entwurf).
    await waitFor(() => expect(composer()).toHaveValue(""));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("führt Schrägstrich-Befehle über Twitch aus und schreibt sie nicht in den Chat", async () => {
    useConnectionStore.getState().setTwitch("chat", "connected");
    twitchApi.updateChatSettings.mockResolvedValue({ slowMode: true, slowModeWaitSec: 5 });
    show();

    await userEvent.type(composer(), "/slow 5");
    await userEvent.click(screen.getByRole("button", { name: "Senden" }));

    // Twitch führt Befehle aus dem Chat-Kanal nicht mehr aus: Die App ruft die Funktion selbst auf.
    await waitFor(() => expect(twitchApi.updateChatSettings).toHaveBeenCalledExactlyOnceWith({ slowMode: true, slowModeWaitSec: 5 }));
    expect(twitchChat.send).not.toHaveBeenCalled();
    expect(screen.getByText("Nachricht 1")).toBeVisible();
  });

  it("leitet auch !-Befehle nur weiter (Der Echo sorgt für die eine Ausführung)", async () => {
    useConnectionStore.getState().setTwitch("chat", "connected");
    show();

    await userEvent.type(composer(), "!vote 2");
    await userEvent.click(screen.getByRole("button", { name: "Senden" }));

    expect(twitchChat.send).toHaveBeenCalledExactlyOnceWith("!vote 2", { manual: true });
    expect(communityRepo.votePoll).not.toHaveBeenCalled();
    expect(communityRepo.listPolls).not.toHaveBeenCalled();
  });

  it("ist ohne Twitch-Verbindung deaktiviert; YouTube allein reicht nicht", async () => {
    // Nur YouTube verbunden: geschrieben wird ausschließlich über den Twitch-Socket.
    useConnectionStore.getState().setYoutube("chat", "connected");
    show();

    expect(composer()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Senden" })).toBeDisabled();
    expect(twitchChat.send).not.toHaveBeenCalled();
    expect(
      screen.getByText("Zum Senden muss der Twitch-Chat verbunden sein."),
    ).toBeVisible();
  });

  it("verhindert Leertext: Knopf deaktiviert, Enter sendet nichts, und der Hinweis erklärt warum", async () => {
    useConnectionStore.getState().setTwitch("chat", "connected");
    show();
    const sendButton = screen.getByRole("button", { name: "Senden" });
    expect(sendButton).toBeDisabled();

    await userEvent.type(composer(), "   ");
    expect(sendButton).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Nur Leerzeichen — es gibt nichts zu senden.",
    );
    await userEvent.click(composer());
    await userEvent.keyboard("{Enter}");

    expect(twitchChat.send).not.toHaveBeenCalled();
  });

  it("zeigt den Ablehnungsgrund sichtbar und behält die Eingabe für einen neuen Versuch", async () => {
    useConnectionStore.getState().setTwitch("chat", "connected");
    twitchChat.send.mockImplementation(() => {
      throw new Error("Twitch chat is not open (readyState 1)");
    });
    show();

    await userEvent.type(composer(), "bitte ankommen");
    await userEvent.click(screen.getByRole("button", { name: "Senden" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Senden fehlgeschlagen: Twitch chat is not open (readyState 1)",
    );
    expect(composer()).toHaveValue("bitte ankommen"); // Eingabe bleibt erhalten
  });

  it("macht den Fehler unsichtbar, sobald weitergetippt wird, und puffert nichts nach", async () => {
    useConnectionStore.getState().setTwitch("chat", "connected");
    twitchChat.send.mockImplementationOnce(() => {
      throw new Error("Twitch chat is not connected");
    });
    show();
    const input = composer();

    await userEvent.type(input, "erster");
    await userEvent.click(screen.getByRole("button", { name: "Senden" }));
    expect(await screen.findByRole("alert")).toBeVisible();

    await userEvent.type(input, "!");
    expect(screen.queryByRole("alert")).toBeNull();
    // KEIN Nachholen: der fehlgeschlagene Versuch bleibt genau ein Versuch.
    expect(twitchChat.send).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Senden" }));
    expect(twitchChat.send).toHaveBeenCalledTimes(2);
    expect(twitchChat.send).toHaveBeenLastCalledWith("erster!", { manual: true });
  });

  it("steht auch dann bereit, wenn der Feed leer oder pausiert ist", async () => {
    useConnectionStore.getState().setTwitch("chat", "connected");
    useChatStore.setState({ messages: [], pause: true });
    show();

    expect(screen.getByText("Noch keine Nachrichten")).toBeVisible();
    expect(composer()).toBeEnabled();

    await userEvent.type(composer(), "trotz Pause");
    await userEvent.click(screen.getByRole("button", { name: "Senden" }));

    expect(twitchChat.send).toHaveBeenCalledExactlyOnceWith("trotz Pause", { manual: true });
  });

  it("längere Eingaben als eine Chat-Nachricht lässt das Feld gar nicht erst zu", () => {
    useConnectionStore.getState().setTwitch("chat", "connected");
    show();

    // Dieselbe Grenze wie die Antwortvorlagen (core renderTemplate, 500 Zeichen);
    // ohne Puffer (§16/SECURITY §7) wäre ein sicher abgelehnter Versand nur Ärger.
    expect(composer()).toHaveAttribute("maxlength", "500");
  });
});

describe("Chat-Filter, Pause-Zähler & Inline-Moderation", () => {
  it("filtert Nachrichten nach Twitch und YouTube", async () => {
    const ytMessage: NormalizedChatMessage = {
      ...message(2),
      id: "youtube:y-1",
      provider: "youtube",
      displayName: "YouTuber",
      text: "Hallo von YouTube",
    };
    useChatStore.setState({
      messages: [message(1), ytMessage],
      pause: false,
      droppedCount: 0,
    });
    show();
    const user = userEvent.setup();

    expect(screen.getByText("Nachricht 1")).toBeVisible();
    expect(screen.getByText("Hallo von YouTube")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "YouTube" }));
    expect(screen.queryByText("Nachricht 1")).toBeNull();
    expect(screen.getByText("Hallo von YouTube")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Twitch" }));
    expect(screen.getByText("Nachricht 1")).toBeVisible();
    expect(screen.queryByText("Hallo von YouTube")).toBeNull();
  });

  it("zählt ungelesene Nachrichten im Pause-Modus und setzt per Klick zurück", async () => {
    useChatStore.setState({
      messages: [message(1)],
      pause: true,
      droppedCount: 0,
    });
    show();

    useChatStore.setState({
      messages: [message(1), message(2), message(3)],
      pause: true,
      droppedCount: 0,
    });
    const pill = await screen.findByRole("button", {
      name: "2 neue Nachrichten",
    });
    expect(pill).toBeVisible();

    const user = userEvent.setup();
    await user.click(pill);
    expect(useChatStore.getState().pause).toBe(false);
    expect(screen.getByText("Nachricht 3")).toBeVisible();
  });

  it("führt Inline-Moderation für Delete, 60s-Timeout und Ban nach Bestätigung aus", async () => {
    twitchApi.deleteChatMessage.mockResolvedValue(undefined);
    twitchApi.timeoutUser.mockResolvedValue(undefined);
    twitchApi.banUser.mockResolvedValue(undefined);
    useConnectionStore.getState().setTwitch("api", "connected");
    useChatStore.setState({
      messages: [message(1)],
      pause: false,
      droppedCount: 0,
    });
    show();
    const user = userEvent.setup();

    await user.click(
      screen.getByRole("button", { name: "Nachricht von Zuschauer löschen" }),
    );
    await waitFor(() =>
      expect(twitchApi.deleteChatMessage).toHaveBeenCalledWith("m-1"),
    );

    await user.click(
      screen.getByRole("button", { name: "Timeout 60 s für Zuschauer" }),
    );
    await waitFor(() =>
      expect(twitchApi.timeoutUser).toHaveBeenCalledWith(
        "u-1",
        60,
        "Moderiert über Dashboard",
      ),
    );

    await user.click(
      screen.getByRole("button", { name: "Weitere Aktionen für Zuschauer" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Dauerhaft bannen" }),
    );
    expect(await screen.findByText("Zuschauer bannen?")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Dauerhaft bannen" }));
    await waitFor(() =>
      expect(twitchApi.banUser).toHaveBeenCalledWith(
        "u-1",
        "Moderiert über Dashboard",
      ),
    );
  });

  it("bietet nur Aktionen an, die Twitch auch ausführen kann", () => {
    const from = (index: number, name: string, extra: Partial<NormalizedChatMessage>): NormalizedChatMessage => ({
      ...message(index),
      userId: `u-${index}`,
      displayName: name,
      ...extra,
    });
    useConnectionStore.getState().setTwitch("api", "connected");
    useChatStore.setState({
      messages: [
        // Selbst gesendet: nur eine lokale Ersatz-ID, ein Löschversuch endet in 404 „local-14“ (Befund 27.11.2026).
        from(1, "Ich", { isOwnEcho: true, messageId: "local-14", roles: ["everyone", "broadcaster"] }),
        from(2, "Botkonto", { isOwnEcho: true, messageId: "local-15", roles: ["everyone", "moderator"] }),
        // Aus dem Twitch-Chat des Kanalinhabers: echte ID, aber Helix lehnt jede Maßnahme ab.
        from(3, "Streamer", { roles: ["everyone", "broadcaster"] }),
        from(4, "Mod", { roles: ["everyone", "moderator"] }),
        from(5, "Gast", {}),
      ],
      pause: false,
      droppedCount: 0,
    });
    show();

    const deletable = screen.getAllByRole("button", { name: /Nachricht von .* löschen/ });
    expect(deletable.map((button) => button.getAttribute("aria-label"))).toEqual(["Nachricht von Gast löschen"]);
    for (const name of ["Ich", "Botkonto", "Streamer"]) {
      expect(screen.queryByRole("button", { name: `Timeout 60 s für ${name}` })).toBeNull();
      expect(screen.queryByRole("button", { name: `Weitere Aktionen für ${name}` })).toBeNull();
    }
    // Andere Moderatoren: Löschen lehnt Twitch ab, Timeout und Bann darf der Kanalinhaber.
    expect(screen.getByRole("button", { name: "Timeout 60 s für Mod" })).toBeVisible();
  });

  it("fragt vor dem lokalen Leeren des Chats über ConfirmDialog nach", async () => {
    useChatStore.setState({
      messages: [message(1)],
      pause: false,
      droppedCount: 0,
    });
    show();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Chat leeren" }));
    expect(await screen.findByText("Chat-Verlauf lokal leeren?")).toBeVisible();
    expect(useChatStore.getState().messages).toHaveLength(1);

    const confirmButtons = screen.getAllByRole("button", {
      name: "Chat leeren",
    });
    const confirmBtn = confirmButtons[confirmButtons.length - 1];
    if (!confirmBtn) throw new Error("Bestätigungs-Button fehlt");
    await user.click(confirmBtn);

    await waitFor(() =>
      expect(useChatStore.getState().messages).toHaveLength(0),
    );
  });
});

/**
 * Klasse-E-Guard: eine gebaute, getestete Fläche, die an keiner Stelle
 * eingebunden ist, ist für den Nutzer nicht vorhanden. Alle Cockpit-Flächen
 * sind genau hier erreichbar — und nur hier.
 */
describe("Widget-Registry (§16)", () => {
  it("bindet song-queue an die Bedienfläche statt an die reine Anzeige", () => {
    expect(WIDGET_COMPONENTS["song-queue"]).toBe(SongRequestControls);
  });

  it("bindet obs-stats an die Statistik-Fläche", () => {
    expect(WIDGET_COMPONENTS["obs-stats"]).toBe(ObsStatsWidget);
  });

  it("bindet quick-actions und live-queues in der Registry ein", () => {
    expect(WIDGET_COMPONENTS["quick-actions"]).toBe(QuickActionsWidget);
    expect(WIDGET_COMPONENTS["live-queues"]).toBe(LiveQueuesWidget);
  });
});
