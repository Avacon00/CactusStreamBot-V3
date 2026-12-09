// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { send, getAll, shortenLinks, sendAnnouncement } = vi.hoisted(() => ({ send: vi.fn(), getAll: vi.fn(), shortenLinks: vi.fn(), sendAnnouncement: vi.fn() }));
vi.mock("@/services/twitch/chat", () => ({ twitchChat: { send } }));
vi.mock("@/services/twitch/api", () => ({ twitchApi: { sendAnnouncement }, TwitchUserNotFoundError: class extends Error {} }));
vi.mock("@/services/twitch/scopes", () => ({ missingScopes: vi.fn().mockResolvedValue([]) }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll } }));
vi.mock("@/services/chat/shorten-links", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/chat/shorten-links")>()),
  shortenLinks,
}));
vi.mock("@/stores/useConnectionStore", () => ({
  useConnectionStore: (selector: (s: { twitch: { chat: { state: string } } }) => unknown) =>
    selector({ twitch: { chat: { state: "connected" } } }),
}));

import { ChatComposer } from "./chat-composer";

const LONG = "https://www.example.com/a/very/long/path/to/something?with=query&and=more";

async function sendText(text: string) {
  const user = userEvent.setup();
  render(<LanguageProvider><ChatComposer /></LanguageProvider>);
  await user.type(screen.getByRole("combobox"), text);
  await user.click(screen.getByRole("button", { name: /Senden|Send/ }));
}

describe("ChatComposer link shortening", () => {
  beforeEach(() => {
    localStorage.setItem(LANG_STORAGE_KEY, "de");
    send.mockReset();
    getAll.mockReset().mockResolvedValue({});
    shortenLinks.mockReset().mockResolvedValue({ text: "kurz https://is.gd/abc", shortened: 1, failed: 0 });
    sendAnnouncement.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => {
    cleanup();
    localStorage.removeItem(LANG_STORAGE_KEY);
  });

  it("sends links unchanged and asks nobody while the switch is off", async () => {
    await sendText(`schau ${LONG}`);
    await vi.waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith(`schau ${LONG}`, { manual: true }));
    expect(shortenLinks).not.toHaveBeenCalled();
  });

  it("sends the shortened text when the switch is on", async () => {
    getAll.mockResolvedValue({ "chat.shortenLinks": true });
    await sendText(`schau ${LONG}`);
    await vi.waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith("kurz https://is.gd/abc", { manual: true }));
  });

  it("never shortens messages without links or slash commands", async () => {
    getAll.mockResolvedValue({ "chat.shortenLinks": true });
    await sendText("hallo zusammen");
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith("hallo zusammen", { manual: true }));
    cleanup();
    send.mockReset();
    await sendText(`/announce ${LONG}`);
    await vi.waitFor(() => expect(sendAnnouncement).toHaveBeenCalledExactlyOnceWith(LONG, "primary"));
    expect(send).not.toHaveBeenCalled();
    expect(shortenLinks).not.toHaveBeenCalled();
  });

  it("sends the message anyway and says so when a link could not be shortened", async () => {
    getAll.mockResolvedValue({ "chat.shortenLinks": true });
    shortenLinks.mockResolvedValue({ text: `schau ${LONG}`, shortened: 0, failed: 1 });
    await sendText(`schau ${LONG}`);
    await vi.waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith(`schau ${LONG}`, { manual: true }));
    expect(await screen.findByText("Ein Link konnte nicht gekürzt werden und wurde unverändert gesendet.")).toBeVisible();
  });

  it("does not send to a third party when the setting cannot be read", async () => {
    getAll.mockRejectedValue(new Error("db locked"));
    await sendText(`schau ${LONG}`);
    await vi.waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith(`schau ${LONG}`, { manual: true }));
    expect(shortenLinks).not.toHaveBeenCalled();
  });
});
