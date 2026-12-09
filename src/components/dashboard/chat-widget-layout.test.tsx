// @vitest-environment jsdom
/**
 * Chat-Widget, Generalprobe 16.11.2026:
 * - Feste Höhe je Stufe: Das Widget wächst nicht mehr mit der Nachrichtenzahl,
 *   Leer- und Feed-Zustand sind gleich hoch, S/M/L/XL wirken sofort.
 * - „Twitch-Chat" öffnet den echten Twitch-Chat im eigenen Fenster.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { NormalizedChatMessage } from "@cactus/contracts";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "@/components/ui/toast";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useChatStore } from "@/stores/useChatStore";
import { useConnectionStore } from "@/stores/useConnectionStore";

const { twitchAuth, appService } = vi.hoisted(() => ({
  twitchAuth: { loadConfig: vi.fn() },
  appService: { openTwitchChatWindow: vi.fn() },
}));

vi.mock("@/services/twitch/chat", () => ({ twitchChat: { send: vi.fn() } }));
vi.mock("@/services/twitch/api", () => ({ twitchApi: { getShieldModeStatus: async () => false, listUnbanRequests: async () => [] } }));
vi.mock("@/services/twitch/auth", () => ({ twitchAuth }));
vi.mock("@/services/app", () => ({ appService }));
vi.mock("@/services/database", () => ({ communityRepo: {}, commandsRepo: {} }));
vi.mock("@/services/chat/emotes", () => ({
  createBuiltinEmoteMap: () => new Map(),
  loadThirdPartyEmotes: async () => new Map(),
  tokenizeChatMessage: (text: string) => [{ type: "text", text }],
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { CHAT_HEIGHT_CLASS, ChatWidget } from "./widgets";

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

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  twitchAuth.loadConfig.mockResolvedValue({
    clientId: "c",
    channelName: "sirnugg3tron",
    enabled: true,
  });
  appService.openTwitchChatWindow.mockResolvedValue(undefined);
  useConnectionStore.getState().resetAll();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

it("Feed hat bei 1 und bei 30 Nachrichten dieselbe feste Höhe (Standard M)", () => {
  useChatStore.setState({
    messages: [message(1)],
    pause: false,
    droppedCount: 0,
  });
  const { unmount } = show();
  const fewClass = screen.getByTestId("chat-feed").className;
  expect(fewClass).toContain(CHAT_HEIGHT_CLASS.M);
  expect(fewClass).not.toMatch(/\bmax-h-/);
  unmount();

  useChatStore.setState({
    messages: Array.from({ length: 30 }, (_, i) => message(i)),
    pause: false,
    droppedCount: 0,
  });
  show();
  expect(screen.getByTestId("chat-feed").className).toContain(
    CHAT_HEIGHT_CLASS.M,
  );
});

it("leerer Chat ist genauso hoch wie der Feed", () => {
  useChatStore.setState({ messages: [], pause: false, droppedCount: 0 });
  show();
  expect(screen.getByTestId("chat-feed-empty").className).toContain(
    CHAT_HEIGHT_CLASS.M,
  );
});

it("Stufen-Umschalter ändert die Höhe sofort, auch bei wenigen Nachrichten", async () => {
  useChatStore.setState({
    messages: [message(1)],
    pause: false,
    droppedCount: 0,
  });
  show();
  await userEvent.click(screen.getByRole("button", { name: /höhe|height/i }));
  expect(screen.getByTestId("chat-feed").className).toContain(
    CHAT_HEIGHT_CLASS.L,
  );
});

it("Twitch-Chat öffnet den echten Chat des eingestellten Kanals im eigenen Fenster", async () => {
  useChatStore.setState({ messages: [], pause: false, droppedCount: 0 });
  show();
  const button = screen.getByTestId("open-twitch-chat");
  await waitFor(() => expect(button).toBeEnabled());
  await userEvent.click(button);
  expect(appService.openTwitchChatWindow).toHaveBeenCalledWith("sirnugg3tron");
});

it("ohne eingestellten Kanal ist der Button deaktiviert", async () => {
  twitchAuth.loadConfig.mockResolvedValue({
    clientId: "c",
    channelName: "",
    enabled: true,
  });
  useChatStore.setState({ messages: [], pause: false, droppedCount: 0 });
  show();
  await waitFor(() => expect(twitchAuth.loadConfig).toHaveBeenCalled());
  expect(screen.getByTestId("open-twitch-chat")).toBeDisabled();
});

it("öffnet den Stream Manager für den verknüpften Kanal und entfernt den Link beim Trennen", async () => {
  const handoff = vi.spyOn(toast, "success");
  show();
  const name = "Twitch Stream Manager für #streamerin öffnen";
  expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  act(() => useConnectionStore.getState().setTwitchIdentity("botkonto", "streamerin"));
  const button = screen.getByRole("button", { name });
  button.focus();
  await userEvent.keyboard("{Enter}");
  expect(invoke).toHaveBeenCalledWith("launcher_twitch_manager", { channel: "streamerin" });
  expect(handoff).toHaveBeenCalledWith("Link an den Browser übergeben.");
  handoff.mockRestore();
  act(() => useConnectionStore.getState().setTwitch("api", "disconnected"));
  expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
});
