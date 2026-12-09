// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { Sound } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import type { RecentActivity } from "@/services/database/repositories/events";
import { useOverlayStore } from "@/stores/useOverlayStore";
import { useSoundsStore } from "@/stores/useSoundsStore";

const mocks = vi.hoisted(() => ({
  listRecentActivity: vi.fn(),
  subscribeRecentActivity: vi.fn(),
  unsubscribe: vi.fn(),
  listSounds: vi.fn(),
  listRewards: vi.fn(),
  play: vi.fn(),
  stopAll: vi.fn(),
  sendTestAlert: vi.fn(),
}));

vi.mock("@/services/database/repositories/events", () => ({
  eventsRepo: {
    listRecentActivity: mocks.listRecentActivity,
    subscribeRecentActivity: mocks.subscribeRecentActivity,
  },
}));
vi.mock("@/services/database/repositories/sounds", () => ({
  soundsRepo: { list: mocks.listSounds },
}));
vi.mock("@/services/database/repositories/rewards", () => ({
  rewardsRepo: { list: mocks.listRewards },
}));
vi.mock("@/services/soundboard", () => ({
  soundboardService: {
    play: mocks.play,
    stopAll: mocks.stopAll,
    getMasterVolume: () => Promise.resolve(0.7),
    probeDurationMs: () => Promise.resolve(null),
    setMasterVolume: () => Promise.resolve(),
  },
}));
vi.mock("@/services/gateway", () => ({
  gatewayService: { sendTestAlert: mocks.sendTestAlert },
  isNotPairedError: () => false,
  isStalePairing: () => false,
}));

import { ActivityFeedWidget, SoundboardQuickWidget } from "./cockpit-widgets";

const FOLLOW: RecentActivity = {
  id: 11,
  event: {
    kind: "follow",
    atMs: Date.UTC(2026, 10, 12, 20, 45, 31),
    userId: "viewer-a",
    displayName: "CactusFan",
  },
};
const RAID: RecentActivity = {
  id: 12,
  event: {
    kind: "raid",
    atMs: Date.UTC(2026, 10, 12, 21, 26, 17),
    userId: "viewer-b",
    displayName: "Kanal B",
    viewers: 45,
  },
};
const SOUND: Sound = {
  id: "s-1",
  name: "Jingle",
  path: "/media/jingle.wav",
  volume: 0.5,
  enabled: true,
  category: "", createdAtMs: 1,
};
const MUTED_SOUND: Sound = {
  ...SOUND,
  id: "s-2",
  name: "Deaktivierter Sound",
  enabled: false,
};

function show(widget: React.JSX.Element) {
  return render(
    <LanguageProvider>
      <MemoryRouter>{widget}</MemoryRouter>
    </LanguageProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  mocks.listRecentActivity.mockResolvedValue([]);
  mocks.subscribeRecentActivity.mockReturnValue(mocks.unsubscribe);
  mocks.listSounds.mockResolvedValue([SOUND]);
  mocks.listRewards.mockResolvedValue([]);
  mocks.sendTestAlert.mockResolvedValue(undefined);
  useSoundsStore.setState({
    items: [],
    rewardMappings: [],
    error: null,
    loading: false,
  });
  useOverlayStore.setState({ gateway: null, pairings: [] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Der Name steht fett in einem eigenen Element — der Text steht im Absatz als Ganzes. */
const activityText = (text: string) => (_: string, el: Element | null) =>
  el?.tagName === "P" && el.textContent === text;

describe("Letzte Aktivitäten", () => {
  it("zeigt gespeicherte Ereignisse mit ihrem Zeitstempel und bündelt bestätigte Aktualisierungen", async () => {
    vi.useFakeTimers();
    mocks.listRecentActivity
      .mockResolvedValueOnce([FOLLOW])
      .mockResolvedValueOnce([RAID, FOLLOW]);
    const view = show(<ActivityFeedWidget />);
    await act(async () => {});
    expect(
      screen.getByText(activityText("CactusFan folgt dem Kanal")),
    ).toBeVisible();
    expect(view.container.querySelector("time")).toHaveAttribute(
      "datetime",
      "2026-11-12T20:45:31.000Z",
    );

    const notify: () => void = mocks.subscribeRecentActivity.mock.calls[0]?.[0];
    notify();
    notify();
    notify();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(249);
    });
    expect(mocks.listRecentActivity).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(mocks.listRecentActivity).toHaveBeenCalledTimes(2);
    expect(
      screen
        .getAllByRole("listitem")
        .map((item) => item.querySelector("time")?.dateTime),
    ).toEqual(["2026-11-12T21:26:17.000Z", "2026-11-12T20:45:31.000Z"]);
    expect(
      screen.getByText(activityText("Raid von Kanal B (45 Zuschauende)")),
    ).toBeVisible();
    view.unmount();
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("trennt den Lesefehler von der leeren Aktivitätsliste und lässt erneut laden", async () => {
    mocks.listRecentActivity.mockRejectedValueOnce(new Error("read error"));
    const user = userEvent.setup();
    show(<ActivityFeedWidget />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Aktivitäten konnten nicht geladen werden.",
    );
    expect(
      screen.queryByText("Noch keine Aktivitäten. Gespeichert wird nur, während dein Stream läuft."),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    expect(
      await screen.findByText("Noch keine Aktivitäten. Gespeichert wird nur, während dein Stream läuft."),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("filtert Aktivitäten nach Kategorie und ermöglicht Alert-Replay bei gekoppeltem Alerts-Overlay", async () => {
    const sub: RecentActivity = {
      id: 13,
      event: {
        kind: "sub",
        atMs: Date.UTC(2026, 10, 12, 21, 30, 0),
        userId: "viewer-c",
        displayName: "SubUser",
      },
    };
    mocks.listRecentActivity.mockResolvedValue([FOLLOW, RAID, sub]);
    useOverlayStore.setState({
      gateway: {
        running: true,
        port: 47831,
        baseUrl: "http://127.0.0.1:47831",
      },
      pairings: [
        {
          overlayId: "ov-alerts",
          route: "alerts",
          token: "tok",
          url: "http://127.0.0.1:47831/overlay/alerts?t=tok",
          storedAtMs: 1_700_000_000_000,
        },
      ],
    });
    const user = userEvent.setup();
    show(<ActivityFeedWidget />);

    expect(
      await screen.findByText(activityText("CactusFan folgt dem Kanal")),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Support" }));
    expect(
      screen.queryByText(activityText("CactusFan folgt dem Kanal")),
    ).toBeNull();
    expect(
      screen.getByText(activityText("SubUser hat ein Abo abgeschlossen")),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Alle" }));
    const replayButtons = screen.getAllByRole("button", {
      name: "Alert erneut auslösen",
    });
    expect(replayButtons.length).toBeGreaterThanOrEqual(2);
    await user.click(replayButtons[0]!);
    await waitFor(() =>
      expect(mocks.sendTestAlert).toHaveBeenCalledWith("follow"),
    );
  });
});

describe("Soundboard-Schnellzugriff", () => {
  it("spielt aktivierte Sounds, zeigt den laufenden Sound und beendet die Wiedergabe über Stopp", async () => {
    useSoundsStore.setState({ items: [MUTED_SOUND, SOUND] });
    let onPlaying!: () => void;
    let finish!: () => void;
    mocks.play.mockImplementation(
      (_sound: Sound, notify: () => void) =>
        new Promise<void>((resolve) => {
          onPlaying = notify;
          finish = resolve;
        }),
    );
    mocks.stopAll.mockImplementation(() => finish());
    const user = userEvent.setup();
    show(<SoundboardQuickWidget />);
    expect(
      screen.queryByRole("button", { name: "Deaktivierter Sound abspielen" }),
    ).toBeNull();
    expect(
      screen.getByRole("link", { name: "Soundboard öffnen" }),
    ).toHaveAttribute("href", "/soundboard");
    const play = screen.getByRole("button", { name: "Jingle abspielen" });

    await user.click(play);
    expect(mocks.play).toHaveBeenCalledWith(SOUND, expect.any(Function));
    expect(play).toHaveAttribute("aria-busy", "true");
    act(() => onPlaying());
    expect(screen.getByRole("status")).toHaveTextContent(
      "Jingle wird abgespielt.",
    );
    expect(play).toBeDisabled();

    await user.click(
      screen.getByRole("button", { name: "Alle Sounds stoppen" }),
    );
    expect(mocks.stopAll).toHaveBeenCalledTimes(1);
    expect(play).toBeEnabled();
    expect(screen.queryByText("Jingle wird abgespielt.")).toBeNull();
  });

  it("kennzeichnet eine fehlgeschlagene Audiodatei beim betroffenen Sound", async () => {
    useSoundsStore.setState({ items: [SOUND] });
    mocks.play.mockRejectedValueOnce(new Error("missing file"));
    const user = userEvent.setup();
    show(<SoundboardQuickWidget />);
    const play = screen.getByRole("button", { name: "Jingle abspielen" });
    await user.click(play);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Jingle konnte nicht abgespielt werden.",
    );
    expect(play).toBeEnabled();
    expect(screen.queryByText("Jingle wird abgespielt.")).toBeNull();
  });

  it("unterscheidet deaktivierte Sounds und einen Lesefehler mit Wiederholungsweg", async () => {
    useSoundsStore.setState({ items: [MUTED_SOUND] });
    const user = userEvent.setup();
    show(<SoundboardQuickWidget />);
    expect(screen.getByText("Keine aktiven Sounds.")).toBeVisible();

    mocks.listSounds.mockRejectedValueOnce(new Error("read error"));
    await act(async () => {
      await useSoundsStore.getState().load();
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Sounds konnten nicht geladen werden.",
    );
    expect(screen.queryByText("Keine aktiven Sounds.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Jingle abspielen" }),
      ).toBeEnabled(),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("zeigt bei mehr als 6 aktiven Sounds ein Suchfeld zum Filtern an", async () => {
    const many = Array.from({ length: 7 }, (_, i) => ({
      ...SOUND,
      id: `s-${i + 1}`,
      name: i === 6 ? "Airhorn" : `Sound ${i + 1}`,
    }));
    useSoundsStore.setState({ items: many });
    const user = userEvent.setup();
    show(<SoundboardQuickWidget />);

    const search = screen.getByPlaceholderText("Sound filtern…");
    await user.type(search, "Airhorn");
    expect(
      screen.getByRole("button", { name: "Airhorn abspielen" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Sound 1 abspielen" }),
    ).toBeNull();
  });
});
