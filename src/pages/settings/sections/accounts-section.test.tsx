// @vitest-environment jsdom
/**
 * Accounts-Section (§11, Befund 11.11.): `PlatformCard` ist GETEILT — jede
 * plattformeigene Kopie (Client-ID-Hinweis, Device-Flow-Meldungen) MUSS von
 * außen gegeben werden. Hart gesetzte `wizard.twitch.*`-Keys zeigten in der
 * YouTube-Karte „Aus dem Twitch Developer Dashboard" — YouTube-Client-IDs
 * kommen aus der Google Cloud Console. Der Test sichert beide Richtungen und
 * die Feld-Beschriftung (htmlFor/Label), dazu die Key-Halbing in BEIDEN
 * Sprachdateien.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Profiler, type ProfilerOnRenderCallback } from "react";
import { useConnectionStore } from "@/stores/useConnectionStore";
import de from "@/languages/de.json";
import en from "@/languages/en.json";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import type { DeviceFlowPollResult, DeviceFlowSession } from "@/services/twitch/types";

// Services sind reine Attrappen: die Section hängt an DB/IPC/Netz, hier geht es
// ausschließlich um die plattformrichtige Textauswahl der geteilten Karte.
// Gespeicherte Twitch-Rechte (`twitch.scopes`); ohne Eintrag zeigt die Karte kein Rechte-Feld.
const stored = vi.hoisted(() => ({
  scopes: undefined as string[] | undefined,
  source: undefined as string | undefined,
  clientId: "twitch-oauth-client",
}));
vi.mock("@/services/database/repositories/settings", () => ({
  settingsRepo: {
    getAll: () =>
      Promise.resolve<Record<string, unknown>>({
        "twitch.clientId": stored.clientId,
        "twitch.channelName": "sirnug",
        "youtube.clientId": "google-oauth-client",
        "youtube.channelId": "UC0ffee",
        ...(stored.scopes ? { "twitch.scopes": stored.scopes } : {}),
        ...(stored.source ? { "twitch.tokenSource": stored.source } : {}),
      }),
    setMany: () => Promise.resolve(),
  },
}));
vi.mock("@/services/app", () => ({
  appService: { openExternalUrl: () => Promise.resolve(), openPath: () => Promise.resolve() },
}));
vi.mock("@/services/twitch/connection", () => ({
  twitchConnection: { start: () => Promise.resolve(), stop: () => Promise.resolve() },
}));
const importManual = vi.hoisted(() => vi.fn());
const beginDeviceFlow = vi.hoisted(() => vi.fn());
vi.mock("@/services/twitch/auth", () => ({
  TOKEN_GENERATOR_CLIENT_ID: "generator-app-id",
  twitchAuth: {
    beginDeviceFlow,
    disconnect: async (): Promise<void> => undefined,
    importManualTokens: importManual,
  },
}));
const { authorize, startYoutubeChat, stopYoutubeChat } = vi.hoisted(() => ({
  authorize: vi.fn<(id: string, signal: AbortSignal, channel: string) => Promise<void>>(),
  startYoutubeChat: vi.fn(async () => undefined),
  stopYoutubeChat: vi.fn(),
}));
const { isPlatformLocked } = vi.hoisted(() => ({ isPlatformLocked: vi.fn((_platform: string) => false) }));
vi.mock("@/lib/platform-locks", () => ({ isPlatformLocked }));
vi.mock("@/services/youtube/auth", () => ({ youtubeAuth: { authorize, disconnect: async () => undefined } }));
vi.mock("@/services/youtube/chat", () => ({ youtubeChat: { start: startYoutubeChat, stop: stopYoutubeChat } }));

import { AccountsSection } from "./accounts-section";

beforeAll(() => {
  // Sprache deterministisch festnageln — detectAppLang() fiele sonst auf den
  // jsdom-Browser-Locale (en-US) zurück und die Text-Assertions wären zufällig.
  localStorage.setItem(LANG_STORAGE_KEY, "de");
});

beforeEach(() => {
  stored.scopes = undefined;
  stored.source = undefined;
  stored.clientId = "twitch-oauth-client";
  beginDeviceFlow.mockImplementation(async (): Promise<DeviceFlowSession> => ({
    userCode: "GFRTZ4BQ",
    verificationUri: "https://www.twitch.tv/activate",
    expiresInSec: 900,
    // poll() hängt ABSICHTLICH: ein sofortiges "pending" ließe die
    // UI-Schleife heiss laufen (services/twitch/types.ts) — der Wartezustand
    // bleibt so stabil sichtbar.
    poll: (): Promise<DeviceFlowPollResult> => new Promise<DeviceFlowPollResult>(() => undefined),
  }));
});

afterEach(() => {
  cleanup();
  useConnectionStore.getState().resetAll();
  vi.clearAllMocks();
});

function renderSection(onRender?: ProfilerOnRenderCallback): void {
  const section = <AccountsSection />;
  render(
    <LanguageProvider>
      <TooltipProvider delayDuration={0}>
        {onRender ? <Profiler id="accounts" onRender={onRender}>{section}</Profiler> : section}
      </TooltipProvider>
    </LanguageProvider>,
  );
}

function cardOf(platform: "Twitch" | "YouTube"): HTMLElement {
  return screen.getByRole("region", { name: platform });
}

async function openEditor(user: ReturnType<typeof userEvent.setup>, platform: "Twitch" | "YouTube"): Promise<HTMLElement> {
  const row = cardOf(platform);
  await user.click(within(row).getByRole("button", { name: (name) => name === platform + " einrichten" || name === platform + " verwalten" }));
  return row;
}

async function startDeviceFlow(user: ReturnType<typeof userEvent.setup>, card: HTMLElement): Promise<void> {
  const button = within(card).getByRole("button", { name: "Device-Code-Flow starten" });
  // Ohne geladene (gemockte) Client-ID bleibt der Knopf disabled.
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
}

describe("AccountsSection — plattformrichtige Kopie (§11)", () => {
  it("zeigt den echten Verbindungszustand, bevor der Kontodialog aufgeklappt wird", async () => {
    useConnectionStore.getState().setTwitch("chat", "connected");
    const user = userEvent.setup();
    renderSection();

    const twitch = cardOf("Twitch");
    expect(within(twitch).getByText(de.states.connected, { exact: true })).toBeVisible();
    const configure = within(twitch).getByRole("button", { name: "Twitch verwalten" });
    expect(configure).toHaveAttribute("aria-expanded", "false");
    expect(within(twitch).queryByRole("textbox", { name: "Client-ID" })).not.toBeInTheDocument();
    await user.click(configure);
    expect(await within(twitch).findByRole("textbox", { name: "Client-ID" })).toHaveValue("twitch-oauth-client");
  });

  it("YouTube-Karte: Client-ID-Hinweis nennt die Google Cloud Console", async () => {
    renderSection();
    const youtube = await openEditor(userEvent.setup(), "YouTube");
    expect(within(youtube).getByText(/Google Cloud Console/)).toBeVisible();
    expect(within(youtube).queryByText(/Twitch Developer Dashboard/)).toBeNull();
  });

  it("Twitch-Karte: eigener Hinweis bleibt unverändert (keine Rückwärts-Verwechslung)", async () => {
    renderSection();
    const twitch = await openEditor(userEvent.setup(), "Twitch");
    expect(within(twitch).getByText("Aus dem Twitch Developer Dashboard (eigene OAuth-App).")).toBeVisible();
    expect(within(twitch).queryByText(/Google Cloud Console/)).toBeNull();
  });

  it("beide Karten beschriften ihr eigenes Feld (Label/htmlFor pro Plattform)", async () => {
    const user = userEvent.setup();
    renderSection();
    for (const [platform, prefix] of [
      ["Twitch", "twitch"],
      ["YouTube", "youtube"],
    ] as const) {
      const card = await openEditor(user, platform);
      const label = within(card).getByText("Client-ID");
      expect(label).toHaveAttribute("for", `${prefix}-clientid`);
      expect(card.querySelector(`#${prefix}-clientid`)).toBeTruthy();
      expect(card.querySelector(`#${prefix}-channel`)).toBeTruthy();
    }
  });

  it("YouTube wartet auf den Systembrowser und bricht die Anmeldung auf Wunsch ab", async () => {
    authorize.mockImplementationOnce((_id, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const user = userEvent.setup();
    renderSection();
    const youtube = await openEditor(user, "YouTube");
    const button = within(youtube).getByRole("button", { name: de.wizard.youtube.authorize });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);

    expect(within(youtube).getByText(de.wizard.youtube.waiting)).toBeVisible();
    expect(authorize).toHaveBeenCalledWith("google-oauth-client", expect.any(AbortSignal), "UC0ffee");
    await user.click(within(youtube).getByRole("button", { name: de.common.cancel }));
    await waitFor(() => expect(button).toBeEnabled());
    expect(authorize.mock.calls[0]?.[1].aborted).toBe(true);
    expect(startYoutubeChat).not.toHaveBeenCalled();
  });

  it("Konten startet YouTube-Chat nach Anmeldung und stoppt ihn beim Abmelden", async () => {
    authorize.mockResolvedValueOnce(undefined);
    const user = userEvent.setup();
    renderSection();
    const youtube = await openEditor(user, "YouTube");
    const button = within(youtube).getByRole("button", { name: de.wizard.youtube.authorize });
    await waitFor(() => expect(button).toBeEnabled());
    const channel = within(youtube).getByRole("textbox", { name: de.settings.accounts.channel });
    await user.clear(channel);
    await user.type(channel, "UCnew");
    await user.click(button);
    await waitFor(() => expect(startYoutubeChat).toHaveBeenCalledTimes(1));
    expect(within(youtube).getByText("Kanal: UCnew")).toBeVisible();
    await user.click(within(youtube).getByRole("button", { name: de.settings.accounts.disconnect }));
    expect(stopYoutubeChat).toHaveBeenCalledTimes(1);
  });

  it("Twitch zeigt den Gerätecode und den Link zur Bestätigungsseite", async () => {
    const user = userEvent.setup();
    renderSection();
    const twitch = await openEditor(user, "Twitch");
    await startDeviceFlow(user, twitch);
    expect(await within(twitch).findByText("GFRTZ4BQ")).toBeVisible();
    expect(within(twitch).getByRole("button", { name: "Twitch-Anmeldeseite öffnen" })).toBeEnabled();
  });

  it("manueller Token-Import erkennt die Client-ID aus dem Token, solange das eigene Feld leer ist", async () => {
    importManual.mockResolvedValue({ channelName: "kanal", channelId: "1", clientId: "gen-id", scopes: [] });
    const user = userEvent.setup();
    renderSection();
    const twitch = await openEditor(user, "Twitch");
    await user.click(within(twitch).getByRole("button", { name: /Manueller Token-Import/ }));
    await user.type(within(twitch).getByLabelText("Access Token"), "tok");
    await user.click(within(twitch).getByRole("radio", { name: de.settings.accounts.manual.sourceGenerator }));
    await user.click(within(twitch).getByRole("button", { name: "Token prüfen & verbinden" }));
    await waitFor(() => expect(importManual).toHaveBeenCalled());
    expect(importManual.mock.calls[0]?.[0]).toMatchObject({ accessToken: "tok", clientId: "", source: "twitchtokengenerator" });
  });

  it("manueller Token-Import verlangt die ausdrückliche Wahl der Herkunft", async () => {
    importManual.mockResolvedValue({ channelName: "kanal", channelId: "1", clientId: "own-id", scopes: [] });
    const user = userEvent.setup();
    renderSection();
    const twitch = await openEditor(user, "Twitch");
    await user.click(within(twitch).getByRole("button", { name: /Manueller Token-Import/ }));
    await user.type(within(twitch).getByLabelText("Access Token"), "tok");
    const submit = within(twitch).getByRole("button", { name: "Token prüfen & verbinden" });
    const choice = within(twitch).getByRole("radiogroup", { name: de.settings.accounts.manual.source });
    for (const radio of within(choice).getAllByRole("radio")) expect(radio).not.toBeChecked();
    expect(submit).toBeDisabled();

    await user.click(within(choice).getByRole("radio", { name: de.settings.accounts.manual.sourceOwnApp }));
    await user.click(submit);
    await waitFor(() => expect(importManual).toHaveBeenCalled());
    expect(importManual.mock.calls[0]?.[0]).toMatchObject({ source: "device" });
  });

  it("erklärt verständlich, wenn der Token nicht vom Generator stammt", async () => {
    importManual.mockRejectedValue(Object.assign(new Error("not issued"), { name: "TwitchTokenOriginError" }));
    const user = userEvent.setup();
    renderSection();
    const twitch = await openEditor(user, "Twitch");
    await user.click(within(twitch).getByRole("button", { name: /Manueller Token-Import/ }));
    await user.type(within(twitch).getByLabelText("Access Token"), "tok");
    await user.click(within(twitch).getByRole("radio", { name: de.settings.accounts.manual.sourceGenerator }));
    await user.click(within(twitch).getByRole("button", { name: "Token prüfen & verbinden" }));
    expect(await screen.findByText(de.settings.accounts.manual.originMismatch)).toBeVisible();
  });

  it("Twitch-Gerätecode lässt sich kopieren, Trennen bleibt nutzbar und Abbrechen beendet den Wartezustand", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderSection();
    const twitch = await openEditor(user, "Twitch");
    await startDeviceFlow(user, twitch);

    const copyBtn = await within(twitch).findByRole("button", { name: de.wizard.twitch.copyCode });
    expect(copyBtn).toBeEnabled();
    await user.click(copyBtn);
    expect(writeText).toHaveBeenCalledWith("GFRTZ4BQ");

    // Während des Wartens auf die Twitch-Bestätigung dürfen andere Aktionen nicht gesperrt werden.
    expect(within(twitch).getByRole("button", { name: de.settings.accounts.disconnect })).toBeEnabled();

    const cancelBtn = within(twitch).getByRole("button", { name: de.common.cancel });
    await user.click(cancelBtn);
    await waitFor(() => expect(within(twitch).queryByText("GFRTZ4BQ")).toBeNull());
    expect(within(twitch).getByRole("button", { name: "Device-Code-Flow starten" })).toBeEnabled();
    writeText.mockRestore();
  });
});

describe("i18n-Keys der YouTube-Karte (beide Sprachen)", () => {
  it("Twitch: ohne gespeicherte Rechte gibt es kein Rechte-Feld, die Anmeldung fordert nur die Basis an", async () => {
    renderSection();
    const user = userEvent.setup();
    const twitch = await openEditor(user, "Twitch");
    expect(within(twitch).queryByTestId("twitch-rights-panel")).not.toBeInTheDocument();
    await startDeviceFlow(user, twitch);
    expect(beginDeviceFlow).toHaveBeenCalledTimes(1);
    expect(beginDeviceFlow.mock.calls[0]?.[3]).toBeUndefined();
  });

  it("Twitch: zeigt je Funktion, ob das Recht freigegeben ist, und fordert nur die gewählten nach", async () => {
    stored.scopes = ["chat:read", "chat:edit", "clips:edit"];
    renderSection();
    const user = userEvent.setup();
    const twitch = await openEditor(user, "Twitch");
    const panel = await within(twitch).findByTestId("twitch-rights-panel");

    // Clips sind schon freigegeben, Raids nicht.
    const clips = within(panel).getByRole("checkbox", { name: "Clips erstellen" });
    expect(clips).toBeChecked();
    expect(clips).toBeDisabled();
    const raids = within(panel).getByRole("checkbox", { name: "Raids starten und abbrechen" });
    expect(raids).not.toBeChecked();

    const request = within(panel).getByRole("button", { name: "Ausgewählte Rechte anfordern" });
    expect(request).toBeDisabled();
    await user.click(raids);
    expect(request).toBeEnabled();
    await user.click(request);

    expect(beginDeviceFlow).toHaveBeenCalledTimes(1);
    expect(beginDeviceFlow.mock.calls[0]?.[3]).toEqual({ features: ["raids"] });
    expect(await within(twitch).findByText("GFRTZ4BQ")).toBeVisible();
  });

  it("Twitch: Zurücksetzen meldet nur mit den Basisrechten neu an und erscheint erst mit freigegebenen Rechten", async () => {
    stored.scopes = ["chat:read", "chat:edit"];
    const user = userEvent.setup();
    const { unmount } = render(
      <LanguageProvider><TooltipProvider delayDuration={0}><AccountsSection /></TooltipProvider></LanguageProvider>,
    );
    let twitch = await openEditor(user, "Twitch");
    await within(twitch).findByTestId("twitch-rights-panel");
    expect(within(twitch).queryByRole("button", { name: "Auf Basisrechte zurücksetzen" })).not.toBeInTheDocument();
    unmount();

    stored.scopes = ["chat:read", "chat:edit", "moderator:manage:chat_messages"];
    renderSection();
    twitch = await openEditor(user, "Twitch");
    await user.click(await within(twitch).findByRole("button", { name: "Auf Basisrechte zurücksetzen" }));
    expect(beginDeviceFlow.mock.calls[0]?.[3]).toEqual({ baseOnly: true });
  });

  it("Twitch: bei einem Generator-Token zeigt das Rechte-Feld nur den Stand und verweist auf den Generator", async () => {
    stored.scopes = ["chat:read", "chat:edit", "clips:edit"];
    stored.source = "twitchtokengenerator";
    renderSection();
    const user = userEvent.setup();
    const twitch = await openEditor(user, "Twitch");
    const panel = await within(twitch).findByTestId("twitch-rights-panel");

    // Stand sichtbar, aber nichts zum Anfordern: ein Gerätecode-Token der Generator-App wäre nicht erneuerbar.
    expect(within(panel).getByText(/Dein Token stammt von twitchtokengenerator\.com/)).toBeVisible();
    expect(within(panel).getByText("Clips erstellen")).toBeVisible();
    expect(within(panel).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Ausgewählte Rechte anfordern" })).not.toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Auf Basisrechte zurücksetzen" })).not.toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Token-Generator öffnen" })).toBeVisible();
    expect(beginDeviceFlow).not.toHaveBeenCalled();
  });

  it("Twitch: mit der Client-ID der Generator-App ist der Gerätecode gesperrt und der Hinweis ehrlich", async () => {
    stored.clientId = "generator-app-id";
    renderSection();
    const user = userEvent.setup();
    const twitch = await openEditor(user, "Twitch");
    await waitFor(() => expect(within(twitch).getByRole("textbox", { name: "Client-ID" })).toHaveValue("generator-app-id"));

    // Kein Verweis auf „eigene OAuth-App“: Die ID gehört der gemeinsamen App des Generators.
    expect(within(twitch).getByText(/gemeinsamen App von twitchtokengenerator\.com/)).toBeVisible();
    expect(within(twitch).queryByText("Aus dem Twitch Developer Dashboard (eigene OAuth-App).")).not.toBeInTheDocument();
    expect(within(twitch).getByRole("button", { name: "Device-Code-Flow starten" })).toBeDisabled();
    expect(within(twitch).getByText(/geht die Anmeldung per Gerätecode nicht/)).toBeVisible();
    expect(beginDeviceFlow).not.toHaveBeenCalled();
  });

  it("wizard.youtube.* existiert in de UND en, nennt Google und kein Twitch", () => {
    for (const dict of [de, en]) {
      const yt = dict.wizard.youtube;
      expect(yt.clientIdHint).toMatch(/Google Cloud Console/);
      expect(yt.clientIdHint).not.toMatch(/Twitch/);
      expect(yt.authorize).toMatch(/Google/);
      expect(yt.waiting).not.toMatch(/Twitch/);
      expect(yt.clientIdHint).toMatch(/Desktop/);
    }
    // Die Twitch-Gegenseite muss ihren eigenen Hinweis behalten.
    expect(de.wizard.twitch.clientIdHint).toMatch(/Twitch Developer Dashboard/);
    expect(en.wizard.twitch.clientIdHint).toMatch(/Twitch Developer Dashboard/);
  });
});

it("OBS-Zustandswechsel verursacht keinen neuen React-Commit in Konten", async () => {
  const profile = vi.fn<ProfilerOnRenderCallback>();
  renderSection(profile);
  expect(await within(cardOf("YouTube")).findByText("Kanal: UC0ffee")).toBeVisible();
  const commits = profile.mock.calls.length;
  expect(commits).toBeGreaterThan(0);

  act(() => useConnectionStore.getState().setObs("connected", "fixture"));
  expect(profile).toHaveBeenCalledTimes(commits);
  act(() => useConnectionStore.getState().setTwitch("api", "connected", "viewer"));
  expect(profile).toHaveBeenCalledTimes(commits + 1);
});

describe("AccountsSection — gesperrte Plattform", () => {
  it("graut YouTube aus und bietet nichts zum Einrichten an", () => {
    isPlatformLocked.mockImplementation((platform: string) => platform === "youtube");
    renderSection();

    const youtube = cardOf("YouTube");
    expect(within(youtube).getByText(de.common.comingLater)).toBeVisible();
    expect(within(youtube).getByRole("button", { name: "YouTube einrichten" })).toBeDisabled();
    expect(within(youtube).queryByRole("textbox")).toBeNull();
    isPlatformLocked.mockImplementation(() => false);
  });
});
