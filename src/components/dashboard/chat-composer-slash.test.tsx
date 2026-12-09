// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { TwitchApiError } from "@/services/twitch/api-error";

const { send, api, missingScopes, NotFound, errors } = vi.hoisted(() => ({
  send: vi.fn(),
  missingScopes: vi.fn(),
  NotFound: class extends Error {
    constructor(readonly login: string) {
      super(`Twitch channel "${login}" was not found`);
    }
  },
  errors: {
    BroadcasterOnly: class extends Error {},
    NothingPinned: class extends Error {},
    Dropped: class extends Error {
      constructor(readonly reason: string) {
        super(reason);
      }
    },
  },
  api: {
    getUserId: vi.fn(),
    clearChat: vi.fn(),
    banUser: vi.fn(),
    timeoutUser: vi.fn(),
    sendAnnouncement: vi.fn(),
    updateChatSettings: vi.fn(),
    updateShieldMode: vi.fn(),
    sendShoutout: vi.fn(),
    startRaid: vi.fn(),
    cancelRaid: vi.fn(),
    createStreamMarker: vi.fn(),
    unbanUser: vi.fn(),
    warnUser: vi.fn(),
    setSuspiciousStatus: vi.fn(),
    setBlocked: vi.fn(),
    startCommercial: vi.fn(),
    sendPinnedMessage: vi.fn(),
    unpinMessage: vi.fn(),
    setModerator: vi.fn(),
    setVip: vi.fn(),
    listRoleMembers: vi.fn(),
    sendWhisper: vi.fn(),
    setChatColor: vi.fn(),
  },
}));
vi.mock("@/services/twitch/chat", () => ({ twitchChat: { send } }));
vi.mock("@/services/twitch/api", () => ({
  twitchApi: api,
  TwitchUserNotFoundError: NotFound,
  TwitchBroadcasterOnlyError: errors.BroadcasterOnly,
  TwitchNothingPinnedError: errors.NothingPinned,
  TwitchMessageDroppedError: errors.Dropped,
}));
vi.mock("@/services/twitch/scopes", () => ({ missingScopes }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll: vi.fn().mockResolvedValue({}) } }));
vi.mock("@/stores/useConnectionStore", () => ({
  useConnectionStore: (selector: (s: { twitch: { chat: { state: string } } }) => unknown) =>
    selector({ twitch: { chat: { state: "connected" } } }),
}));

import { useChatSettingsStore } from "@/stores/useChatSettingsStore";
import { ChatComposer } from "./chat-composer";

const input = () => screen.getByRole("combobox", { name: "Nachricht an den Twitch-Chat" });
const options = () => screen.queryAllByRole("option").map((option) => option.textContent);
const selected = () => screen.getAllByRole("option").find((option) => option.getAttribute("aria-selected") === "true")?.textContent;
const show = () => render(<LanguageProvider><ChatComposer /></LanguageProvider>);

async function enter(text: string) {
  const user = userEvent.setup();
  show();
  await user.type(input(), text);
  await user.keyboard("{Enter}");
  return user;
}

function nothingHappened() {
  expect(send).not.toHaveBeenCalled();
  for (const mock of Object.values(api)) expect(mock).not.toHaveBeenCalled();
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  send.mockReset();
  for (const mock of Object.values(api)) mock.mockReset().mockResolvedValue(undefined);
  api.getUserId.mockResolvedValue("4711");
  missingScopes.mockReset().mockResolvedValue([]);
  useChatSettingsStore.setState({ settings: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("Vorschlagsliste", () => {
  it("zeigt nach „/“ die Befehle mit Erklärung und grenzt beim Tippen ein", async () => {
    const user = userEvent.setup();
    show();
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.type(input(), "/");
    expect(screen.getByRole("listbox", { name: "Chat-Befehle" })).toBeVisible();
    expect(options().length).toBeGreaterThan(20);
    await user.type(input(), "sl");
    expect(options()).toEqual([
      expect.stringMatching(/^\/slow .*\[Sekunden\].*Slow-Modus einschalten/),
      expect.stringMatching(/^\/slowoff.*Slow-Modus ausschalten/),
    ]);
    expect(input()).toHaveAttribute("aria-expanded", "true");
  });

  it("wählt mit den Pfeiltasten und übernimmt mit Tab, ohne etwas auszuführen", async () => {
    const user = userEvent.setup();
    show();
    await user.type(input(), "/sl");
    expect(selected()).toMatch(/^\/slow /);
    await user.keyboard("{ArrowDown}");
    expect(selected()).toMatch(/^\/slowoff/);
    expect(input().getAttribute("aria-activedescendant")).toBe(screen.getAllByRole("option")[1]!.id);
    await user.keyboard("{ArrowDown}");
    expect(selected()).toMatch(/^\/slow /);
    await user.keyboard("{ArrowUp}{Tab}");
    expect(input()).toHaveValue("/slowoff");
    expect(input()).toHaveFocus();
    nothingHappened();
  });

  it("übernimmt beim ersten Enter und führt erst beim zweiten aus", async () => {
    const user = await enter("/emote");
    expect(input()).toHaveValue("/emoteonly");
    nothingHappened();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(api.updateChatSettings).toHaveBeenCalledExactlyOnceWith({ emoteMode: true }));
  });

  it("ergänzt Befehle, die Angaben brauchen, statt sie unvollständig auszuführen", async () => {
    await enter("/timeout");
    expect(input()).toHaveValue("/timeout ");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByText(/\/timeout <Name> \[Dauer\] \[Grund\]/)).toBeVisible();
    nothingHappened();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("schließt mit Escape und öffnet beim Weitertippen wieder", async () => {
    const user = userEvent.setup();
    show();
    await user.type(input(), "/sh");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.type(input(), "i");
    expect(screen.getByRole("listbox")).toBeVisible();
  });

  it("übernimmt einen angeklickten Vorschlag", async () => {
    const user = userEvent.setup();
    show();
    await user.type(input(), "/ra");
    await user.click(within(screen.getByRole("listbox")).getByText("/raid"));
    expect(input()).toHaveValue("/raid ");
    expect(input()).toHaveFocus();
    nothingHappened();
  });
});

describe("Befehle ausführen", () => {
  it("führt den Befehl über Twitch aus, schreibt nichts in den Chat und übernimmt die neuen Chat-Modi", async () => {
    const settings = { slowMode: true, slowModeWaitSec: 5, followerMode: false, subscriberMode: false, emoteMode: false };
    api.updateChatSettings.mockResolvedValue(settings);
    await enter("/slow 5");
    await waitFor(() => expect(input()).toHaveValue(""));
    expect(api.updateChatSettings).toHaveBeenCalledExactlyOnceWith({ slowMode: true, slowModeWaitSec: 5 });
    expect(missingScopes).toHaveBeenCalledWith(["moderator:manage:chat_settings"]);
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("„/slow“ wurde ausgeführt.");
    expect(useChatSettingsStore.getState().settings).toEqual(settings);
  });

  it("blendet die Erfolgsmeldung nach kurzer Zeit aus", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await enter("/shield");
    await screen.findByText("„/shield“ wurde ausgeführt.");
    await act(() => vi.advanceTimersByTimeAsync(5_100));
    expect(screen.queryByText("„/shield“ wurde ausgeführt.")).toBeNull();
  });

  it("nimmt die alte Erfolgsmeldung weg, sobald der nächste Befehl nachfragt", async () => {
    const user = await enter("/shield");
    await screen.findByText("„/shield“ wurde ausgeführt.");
    await user.type(input(), "/clear");
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Abbrechen" }));
    // Sonst stünde neben dem abgebrochenen /clear noch „wurde ausgeführt“.
    expect(screen.queryByText(/wurde ausgeführt/)).toBeNull();
  });

  it("nennt bei einem Timeout Person und Dauer", async () => {
    await enter("/timeout spammer 10m Werbung");
    await screen.findByText("spammer für 600 s stummgeschaltet.");
    expect(api.timeoutUser).toHaveBeenCalledExactlyOnceWith("4711", 600, "Werbung");
  });

  it.each([
    ["/clear", "Chat für alle leeren?", "Chat leeren", () => api.clearChat],
    ["/ban spammer", "spammer bannen?", "Dauerhaft bannen", () => api.banUser],
    ["/raid freundin", "Raid zu freundin starten?", "Raid starten", () => api.startRaid],
  ])("fragt vor %s nach und tut bei Abbruch nichts", async (command, title, confirmLabel, mock) => {
    const user = await enter(command);
    let dialog = await screen.findByRole("dialog", { name: title });
    nothingHappened();
    await user.click(within(dialog).getByRole("button", { name: "Abbrechen" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(input()).toHaveValue(command);
    nothingHappened();
    await user.click(screen.getByRole("button", { name: "Senden" }));
    dialog = await screen.findByRole("dialog", { name: title });
    await user.click(within(dialog).getByRole("button", { name: confirmLabel }));
    await waitFor(() => expect(mock()).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(input()).toHaveValue(""));
    expect(send).not.toHaveBeenCalled();
  });

  it("führt einen Befehl nicht doppelt aus, solange er noch läuft", async () => {
    let finish = (): void => undefined;
    api.updateShieldMode.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const user = await enter("/shield");
    await user.keyboard("{Enter}{Enter}");
    await act(async () => finish());
    expect(api.updateShieldMode).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["/xyz hallo", "Unbekannter Befehl „/xyz“. Er wurde nicht gesendet."],
    ["/poll", "„/poll“ gibt es in der App nicht. Nutze dafür den Twitch-Chat."],
    ["/timeout spammer morgen", "So geht es: /timeout <Name> [Dauer] [Grund]"],
    ["/clear spammer", "So geht es: /clear"],
  ])("schickt %s weder an den Chat noch an Twitch und erklärt warum", async (command, message) => {
    await enter(command);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(input()).toHaveValue(command);
    nothingHappened();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("nennt eine fehlende Berechtigung, ohne Twitch zu fragen", async () => {
    missingScopes.mockResolvedValue(["moderator:manage:shield_mode"]);
    await enter("/shield");
    expect(await screen.findByRole("alert")).toHaveTextContent("moderator:manage:shield_mode");
    nothingHappened();
  });

  it("zeigt die Antwort von Twitch und behält die Eingabe", async () => {
    api.sendShoutout.mockRejectedValue(new TwitchApiError(429, '{"message":"The broadcaster must wait."}'));
    await enter("/shoutout freundin");
    expect(await screen.findByRole("alert")).toHaveTextContent("Twitch hat „/shoutout“ abgelehnt: The broadcaster must wait.");
    expect(input()).toHaveValue("/shoutout freundin");
  });

  it("sagt, wenn es den Namen nicht gibt", async () => {
    api.getUserId.mockRejectedValue(new NotFound("niemand"));
    await enter("/timeout niemand");
    expect(await screen.findByRole("alert")).toHaveTextContent("Den Twitch-Namen „niemand“ gibt es nicht.");
    expect(api.timeoutUser).not.toHaveBeenCalled();
  });

  it("schickt /me als Chat-Nachricht", async () => {
    await enter("/me winkt");
    await waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith("/me winkt", { manual: true }));
    for (const mock of Object.values(api)) expect(mock).not.toHaveBeenCalled();
  });
});

describe("Befehle zu Rollen, Werbung und Anheften", () => {
  it.each([
    ["/mod freundin", "freundin zum Moderator machen?", "Moderator machen", () => api.setModerator],
    ["/commercial 60", "Werbung für 60 Sekunden starten?", "Werbung starten", () => api.startCommercial],
  ])("fragt vor %s nach", async (command, title, confirmLabel, mock) => {
    api.startCommercial.mockResolvedValue({ seconds: 60, message: "", retryAfterSec: 480 });
    const user = await enter(command);
    const dialog = await screen.findByRole("dialog", { name: title });
    nothingHappened();
    await user.click(within(dialog).getByRole("button", { name: confirmLabel }));
    await waitFor(() => expect(mock()).toHaveBeenCalledTimes(1));
  });

  it.each([
    ["/unban x", "x darf wieder schreiben."],
    ["/untimeout x", "x darf wieder schreiben."],
    ["/warn x Bitte keine Links", "x wurde verwarnt."],
    ["/monitor x", "x wird jetzt beobachtet."],
    ["/restrict x", "Nachrichten von x sehen jetzt nur noch Mods."],
    ["/unrestrict x", "Beobachtung und Einschränkung für x sind aufgehoben."],
    ["/block x", "x ist blockiert."],
    ["/unblock x", "x ist nicht mehr blockiert."],
    ["/unmod x", "x hat keine Moderator-Rechte mehr."],
    ["/vip x", "x ist jetzt VIP."],
    ["/unvip x", "x ist kein VIP mehr."],
    ["/w x Hallo", "Flüsternachricht an x übergeben. Ob sie ankommt, meldet Twitch nicht."],
    ["/pin Hallo zusammen", "Nachricht gesendet und für 20 Minuten angeheftet."],
    ["/unpin", "Angeheftete Nachricht gelöst."],
    ["/color blue", "Deine Chatfarbe ist geändert."],
    ["/uniquechat", "„/uniquechat“ wurde ausgeführt."],
  ])("sagt nach %s, was passiert ist", async (command, message) => {
    await enter(command);
    expect(await screen.findByRole("status")).toHaveTextContent(message);
    await waitFor(() => expect(input()).toHaveValue(""));
    expect(send).not.toHaveBeenCalled();
  });

  it("nennt die Länge der gestarteten Werbung und was Twitch dazu sagt", async () => {
    api.startCommercial.mockResolvedValue({ seconds: 90, message: "Twitch hat gekürzt.", retryAfterSec: 480 });
    const user = await enter("/commercial 180");
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Werbung starten" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Werbung läuft (90 s). Twitch hat gekürzt.");
  });

  it("lässt eine Namensliste stehen, bis weitergetippt wird", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.listRoleMembers.mockResolvedValue({ names: ["Anna", "Ben"], more: false });
    const user = await enter("/mods");
    await screen.findByText("Moderatoren (2): Anna, Ben");
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(screen.getByText("Moderatoren (2): Anna, Ben")).toBeVisible();
    await user.type(input(), "h");
    expect(screen.queryByText("Moderatoren (2): Anna, Ben")).toBeNull();
  });

  it.each([
    ["/vips", { names: [], more: false }, "Es gibt keine VIPs."],
    ["/vips", { names: ["Anna"], more: true }, "VIPs (die ersten 1): Anna – es gibt noch weitere."],
    ["/mods", { names: [], more: false }, "Es gibt keine Moderatoren."],
  ])("beschreibt die Liste von %s ehrlich", async (command, members, message) => {
    api.listRoleMembers.mockResolvedValue(members);
    await enter(command);
    expect(await screen.findByText(message)).toBeVisible();
  });

  it("verlangt für /pin beide Rechte", async () => {
    await enter("/pin Hallo");
    await waitFor(() => expect(api.sendPinnedMessage).toHaveBeenCalled());
    expect(missingScopes).toHaveBeenCalledWith(["user:write:chat", "moderator:manage:chat_messages"]);
  });

  it.each([
    ["/vips", () => api.listRoleMembers, new errors.BroadcasterOnly(), "„/vips“ geht nur mit dem Konto des Kanals."],
    ["/unpin", () => api.unpinMessage, new errors.NothingPinned(), "Es ist gerade nichts angeheftet."],
    ["/pin Hallo", () => api.sendPinnedMessage, new errors.Dropped("Zu viele gleiche Nachrichten."), "Twitch hat die Nachricht nicht angenommen: Zu viele gleiche Nachrichten."],
  ])("erklärt, warum %s nicht ging", async (command, mock, error, message) => {
    mock().mockRejectedValue(error);
    await enter(command);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(input()).toHaveValue(command);
  });
});
