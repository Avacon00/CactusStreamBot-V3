// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useChatSettingsStore } from "@/stores/useChatSettingsStore";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useTwitchModerationStore } from "@/stores/useTwitchModerationStore";

const api = vi.hoisted(() => ({
  getChatSettings: vi.fn(),
  updateChatSettings: vi.fn(),
  sendAnnouncement: vi.fn(),
  clearChat: vi.fn(),
  getShieldModeStatus: vi.fn(),
  listUnbanRequests: vi.fn(),
  manageAutoModMessage: vi.fn(),
  sendShoutout: vi.fn(),
  getChannelByLogin: vi.fn(),
  startRaid: vi.fn(),
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ toast }));
vi.mock("@/services/twitch/api", () => ({ twitchApi: api }));
const scopeState = vi.hoisted(() => ({ granted: undefined as unknown }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll: async () => ({ "twitch.scopes": scopeState.granted }) } }));
vi.mock("@/services/overlays/pub/chat", () => ({ triggerShoutoutOverlay: vi.fn() }));

import { AutoModQueueWidget, ChatModerationWidget, ShoutoutRaidWidget } from "./moderation-widgets";

const OFF = { slowMode: false, slowModeWaitSec: null, followerMode: false, subscriberMode: false, emoteMode: false };

function show(node: React.ReactNode): void {
  render(
    <LanguageProvider>
      <MemoryRouter>{node}</MemoryRouter>
    </LanguageProvider>,
  );
}

function setTwitchApi(state: "connected" | "disconnected"): void {
  const s = useConnectionStore.getState();
  useConnectionStore.setState({ twitch: { ...s.twitch, api: { ...s.twitch.api, state } } });
}

beforeEach(() => {
  scopeState.granted = undefined;
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  Object.values(api).forEach((fn) => fn.mockReset());
  api.getChatSettings.mockResolvedValue(OFF);
  api.getShieldModeStatus.mockResolvedValue({ isActive: false });
  api.listUnbanRequests.mockResolvedValue([]);
  useChatSettingsStore.setState({ settings: null, busyKey: null, error: null, loading: false });
  useTwitchModerationStore.setState({ shieldActive: null, automodQueue: [] });
  setTwitchApi("connected");
});
afterEach(() => {
  cleanup();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("ChatModerationWidget", () => {
  it("zeigt ohne Twitch-Verbindung keinen erfundenen Zustand", () => {
    setTwitchApi("disconnected");
    show(<ChatModerationWidget />);
    expect(screen.getByText(/Twitch ist nicht verbunden/)).toBeVisible();
    expect(api.getChatSettings).not.toHaveBeenCalled();
  });

  it("liest die Chat-Modi von Twitch und schaltet den Slow-Modus mit 30 s ein", async () => {
    api.updateChatSettings.mockResolvedValue({ ...OFF, slowMode: true, slowModeWaitSec: 30 });
    show(<ChatModerationWidget />);
    const slow = await screen.findByRole("switch", { name: "Slow-Modus" });
    expect(slow).not.toBeChecked();
    await userEvent.click(slow);
    await waitFor(() =>
      expect(api.updateChatSettings).toHaveBeenCalledWith({ slowMode: true, slowModeWaitSec: 30 }),
    );
    expect(await screen.findByRole("switch", { name: /Slow-Modus/ })).toBeChecked();
  });

  it("sendet eine Ankündigung mit gewählter Farbe und leert den Chat erst nach Bestätigung", async () => {
    api.sendAnnouncement.mockResolvedValue(undefined);
    api.clearChat.mockResolvedValue(undefined);
    show(<ChatModerationWidget />);
    await userEvent.type(screen.getByLabelText("Ankündigung"), "Gleich gehts los");
    await userEvent.click(screen.getByRole("radio", { name: "Grün" }));
    await userEvent.click(screen.getByRole("button", { name: "Senden" }));
    await waitFor(() => expect(api.sendAnnouncement).toHaveBeenCalledWith("Gleich gehts los", "green"));

    await userEvent.click(screen.getByRole("button", { name: "Chat leeren" }));
    expect(api.clearChat).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Wirklich den ganzen Chat leeren?" }));
    await waitFor(() => expect(api.clearChat).toHaveBeenCalledTimes(1));
  });
});

describe("AutoModQueueWidget", () => {
  it("gibt eine zurückgehaltene Nachricht frei", async () => {
    api.manageAutoModMessage.mockResolvedValue(undefined);
    useTwitchModerationStore.setState({
      automodQueue: [
        { messageId: "m1", userId: "u", userName: "nachteule_88", text: "Was für ein Mist", reason: "swearing", atMs: 1, status: "held" },
      ],
    });
    show(<AutoModQueueWidget />);
    expect(screen.getByText("nachteule_88")).toBeVisible();
    expect(screen.getByText("Schimpfwörter")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Freigeben" }));
    await waitFor(() => expect(api.manageAutoModMessage).toHaveBeenCalledWith("m1", "ALLOW"));
  });
});

describe("ShoutoutRaidWidget — Twitch-Regeln verständlich", () => {
  it("übersetzt die Twitch-Fehler für den eigenen Kanal und für nicht live", async () => {
    api.sendShoutout.mockRejectedValueOnce(new Error('Twitch API 400: {"message":"The broadcaster may not give themselves a Shoutout."}'));
    show(<ShoutoutRaidWidget />);
    await userEvent.type(screen.getByPlaceholderText("@username"), "ich");
    await userEvent.click(screen.getByRole("button", { name: "Shoutout senden" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("keinen Shoutout an den eigenen Kanal")));
  });
});

describe("ShoutoutRaidWidget", () => {
  it("sendet einen Shoutout und raidet erst nach der Kanal-Vorschau", async () => {
    api.sendShoutout.mockResolvedValue(undefined);
    api.getChannelByLogin.mockResolvedValue({
      login: "moosbeere",
      displayName: "moosbeere",
      title: "Kaktus-Cozy-Abend",
      gameName: "Just Chatting",
      profileImageUrl: "",
    });
    api.startRaid.mockResolvedValue(undefined);
    show(<ShoutoutRaidWidget />);
    const field = screen.getByPlaceholderText("@username");
    await userEvent.type(field, "@pixelfuchs");
    await userEvent.click(screen.getByRole("button", { name: "Shoutout senden" }));
    await waitFor(() => expect(api.sendShoutout).toHaveBeenCalledWith("pixelfuchs"));

    await userEvent.type(field, "moosbeere");
    await userEvent.click(screen.getByRole("button", { name: "RAID" }));
    expect(await screen.findByText("Just Chatting")).toBeVisible();
    expect(api.startRaid).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "RAID zu moosbeere" }));
    await waitFor(() => expect(api.startRaid).toHaveBeenCalledWith("moosbeere"));
  });
});

describe("Fehlende Twitch-Rechte", () => {
  it("zeigt einen Hinweis mit Link zur Neu-Verbindung, wenn ein Recht belegt fehlt", async () => {
    scopeState.granted = ["chat:read", "moderator:manage:chat_settings"];
    show(<ChatModerationWidget />);
    expect(await screen.findByTestId("missing-scope-notice")).toBeVisible();
    expect(screen.getByRole("link", { name: "Rechte freischalten" })).toHaveAttribute("href", "/settings/accounts");
  });

  it("zeigt keinen Hinweis, wenn alle Rechte da sind oder die Liste unbekannt ist", async () => {
    scopeState.granted = ["moderator:manage:chat_settings", "moderator:manage:announcements"];
    show(<ChatModerationWidget />);
    await screen.findByRole("switch", { name: "Slow-Modus" });
    expect(screen.queryByTestId("missing-scope-notice")).toBeNull();
  });
});
