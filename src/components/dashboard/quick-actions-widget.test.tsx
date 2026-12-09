// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useTwitchModerationStore } from "@/stores/useTwitchModerationStore";

const mocks = vi.hoisted(() => ({
  twitchApi: {
    createClip: vi.fn(),
    createStreamMarker: vi.fn(),
    sendShoutout: vi.fn(),
    startRaid: vi.fn(),
    cancelRaid: vi.fn(),
  },
  obsClient: {
    listScenes: vi.fn(),
    setCurrentScene: vi.fn(),
    saveReplayBuffer: vi.fn(),
    isConnected: vi.fn(),
    request: vi.fn(),
  },
  settingsRepo: {
    getAll: vi.fn(),
  },
  devicesService: {
    getUlanzi: vi.fn(),
    ulanziSendNotify: vi.fn(),
  },
  appService: {
    openExternalUrl: vi.fn(),
  },
  triggerShoutoutOverlay: vi.fn(),
  triggerClipReplayOverlay: vi.fn(),
}));

vi.mock("@/services/twitch/api", () => ({ twitchApi: mocks.twitchApi }));
vi.mock("@/services/obs/client", () => ({ obsClient: mocks.obsClient }));
vi.mock("@/services/database", () => ({ settingsRepo: mocks.settingsRepo }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: mocks.settingsRepo }));
vi.mock("@/services/devices", () => ({ devicesService: mocks.devicesService }));
vi.mock("@/services/app", () => ({ appService: mocks.appService }));
vi.mock("@/services/overlays/pub/chat", () => ({
  triggerShoutoutOverlay: mocks.triggerShoutoutOverlay,
}));
vi.mock("@/services/overlays/pub/stream", () => ({
  triggerClipReplayOverlay: mocks.triggerClipReplayOverlay,
}));

import { resetReplayGuard } from "@/services/obs/replay-buffer";
import { QuickActionsWidget } from "./quick-actions-widget";

function renderWidget() {
  return render(
    <LanguageProvider>
      <MemoryRouter>
        <QuickActionsWidget />
      </MemoryRouter>
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  vi.resetAllMocks();
  useConnectionStore.getState().resetAll();
  useTwitchModerationStore.setState({
    shieldActive: false,
    toggleShieldMode: vi.fn(),
    refreshLiveState: vi.fn(),
  });
  mocks.settingsRepo.getAll.mockResolvedValue({});
  resetReplayGuard();
  mocks.obsClient.isConnected.mockReturnValue(true);
  mocks.obsClient.request.mockResolvedValue({ availableDiskSpace: 500_000 });
  mocks.devicesService.getUlanzi.mockResolvedValue(null);
  mocks.obsClient.listScenes.mockResolvedValue({
    currentProgramSceneName: "Gameplay",
    scenes: ["Gameplay", "BRB"],
  });
});

afterEach(() => {
  cleanup();
});

describe("QuickActionsWidget (§16)", () => {
  it("weist ohne verbundene Quellen ehrlich auf fehlende Verbindungen hin", async () => {
    renderWidget();
    expect(
      await screen.findByText(
        "Twitch oder OBS verbinden, um Schnellaktionen zu nutzen.",
      ),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Clip erstellen" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Replay sichern" }),
    ).toBeDisabled();
  });

  it("erstellt Clips (inkl. Clip-Overlay-Trigger), setzt Marker, sendet Shoutouts und fragt vor Raids nach", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    mocks.twitchApi.createClip.mockResolvedValue({
      id: "clip-1",
      editUrl: "https://clips.twitch.tv/clip-1/edit",
      url: "https://clips.twitch.tv/clip-1",
    });
    mocks.twitchApi.createStreamMarker.mockResolvedValue({
      positionSeconds: 125,
    });
    mocks.twitchApi.sendShoutout.mockResolvedValue(undefined);
    mocks.twitchApi.startRaid.mockResolvedValue(undefined);

    renderWidget();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Clip erstellen" }));
    await waitFor(() =>
      expect(mocks.twitchApi.createClip).toHaveBeenCalledTimes(1),
    );
    // Ins Overlay geht nur die öffentliche Adresse; der Bearbeitungslink bleibt im Dashboard.
    expect(mocks.triggerClipReplayOverlay).toHaveBeenCalledWith(
      "https://clips.twitch.tv/clip-1",
    );
    expect(
      await screen.findByText("https://clips.twitch.tv/clip-1/edit"),
    ).toBeVisible();

    await user.type(
      screen.getByPlaceholderText("Stream-Marker Notiz…"),
      "Bosskill",
    );
    await user.click(screen.getByRole("button", { name: "Marker" }));
    await waitFor(() =>
      expect(mocks.twitchApi.createStreamMarker).toHaveBeenCalledWith(
        "Bosskill",
      ),
    );

    await user.type(
      screen.getByPlaceholderText("Kanalname…"),
      "@FriendChannel",
    );
    await user.click(screen.getByRole("button", { name: "Senden" }));
    await waitFor(() =>
      expect(mocks.twitchApi.sendShoutout).toHaveBeenCalledWith(
        "FriendChannel",
      ),
    );
    expect(mocks.triggerShoutoutOverlay).toHaveBeenCalledWith("FriendChannel");

    await user.click(screen.getByRole("button", { name: "Raid" }));
    await user.type(screen.getByPlaceholderText("Kanalname…"), "RaidTarget");
    const raidButtons = screen.getAllByRole("button", { name: "Raid" });
    await user.click(raidButtons[raidButtons.length - 1]!);
    expect(mocks.twitchApi.startRaid).not.toHaveBeenCalled();
    expect(
      await screen.findByText("Raid an RaidTarget wirklich starten?"),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Raid starten" }));
    await waitFor(() =>
      expect(mocks.twitchApi.startRaid).toHaveBeenCalledWith("RaidTarget"),
    );
  });

  it("lädt und wechselt OBS-Szenen und sichert den Replay-Buffer", async () => {
    useConnectionStore.getState().setObs("connected");
    mocks.obsClient.setCurrentScene.mockResolvedValue(undefined);
    mocks.obsClient.saveReplayBuffer.mockResolvedValue(undefined);

    renderWidget();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "BRB" }));
    await waitFor(() =>
      expect(mocks.obsClient.setCurrentScene).toHaveBeenCalledWith("BRB"),
    );

    await user.click(screen.getByRole("button", { name: "Replay sichern" }));
    await waitFor(() =>
      expect(mocks.obsClient.saveReplayBuffer).toHaveBeenCalledTimes(1),
    );
  });

  it("sichert bei knappem Aufnahmelaufwerk nicht und sagt warum", async () => {
    useConnectionStore.getState().setObs("connected");
    mocks.obsClient.request.mockResolvedValue({ availableDiskSpace: 100 });
    renderWidget();
    await userEvent.setup().click(await screen.findByRole("button", { name: "Replay sichern" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Zu wenig freier Speicherplatz");
    expect(mocks.obsClient.saveReplayBuffer).not.toHaveBeenCalled();
  });

  it("zeigt API-Fehler ehrlich als Alert statt sie still zu verschlucken", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    mocks.twitchApi.createClip.mockRejectedValue(
      new Error("Missing channel:manage:broadcast"),
    );

    renderWidget();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Clip erstellen" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Missing channel:manage:broadcast",
    );
  });
});
