// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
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
import { MemoryRouter } from "react-router";
import type { SettingsValue } from "@cactus/contracts";
import { ThemeProvider } from "@/components/theme-provider";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { readWizardCheckpoint, WizardNavigationContext } from "@/lib/wizard-progress";
import { useConnectionStore } from "@/stores/useConnectionStore";

const services = vi.hoisted(() => ({
  getAll: vi.fn(),
  setMany: vi.fn(),
  securityStatus: vi.fn(),
  listStoredKeys: vi.fn(),
  enableSecurity: vi.fn(),
  encryptSecret: vi.fn(),
  beginDeviceFlow: vi.fn(),
  startTwitch: vi.fn(),
  importTokens: vi.fn(),
  checkTwitch: vi.fn(),
  authorizeYouTube: vi.fn(),
  startYouTube: vi.fn(),
  checkYouTube: vi.fn(),
  connectObs: vi.fn(),
  checkObs: vi.fn(),
  checkDiscord: vi.fn(),
  openExternalUrl: vi.fn(),
  unlockSecurity: vi.fn(),
  isPlatformLocked: vi.fn(),
}));

// Sperrliste im Test aus (reset → undefined), damit die OBS-Schritte weiter geprüft werden.
vi.mock("@/lib/platform-locks", () => ({ isPlatformLocked: services.isPlatformLocked }));

vi.mock("@/services/database/repositories/settings", () => ({
  settingsRepo: { getAll: services.getAll, setMany: services.setMany },
}));
vi.mock("@/services/security", () => ({
  securityService: {
    status: services.securityStatus,
    listStoredKeys: services.listStoredKeys,
    enable: services.enableSecurity,
    encryptSecret: services.encryptSecret,
    unlock: services.unlockSecurity,
  },
}));
vi.mock("@/services/twitch/auth", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/twitch/auth")>();
  return {
    ...actual,
    twitchAuth: {
      beginDeviceFlow: services.beginDeviceFlow,
      importManualTokens: services.importTokens,
    },
  };
});
vi.mock("@/services/twitch/api", () => ({
  twitchApi: { checkSetup: services.checkTwitch },
}));
vi.mock("@/services/twitch/connection", () => ({
  twitchConnection: { start: services.startTwitch },
}));
vi.mock("@/services/youtube/auth", () => ({
  youtubeAuth: { authorize: services.authorizeYouTube },
}));
vi.mock("@/services/youtube/chat", () => ({
  youtubeChat: {
    start: services.startYouTube,
    checkChannel: services.checkYouTube,
  },
}));
vi.mock("@/services/obs/client", () => ({
  obsClient: {
    connect: services.connectObs,
    testConnection: services.checkObs,
  },
}));
vi.mock("@/services/discord", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/discord")>();
  return { ...actual, discordService: { checkWebhook: services.checkDiscord } };
});
vi.mock("@/services/app", () => ({
  appService: { openExternalUrl: services.openExternalUrl },
}));

import SetupWizard from "@/pages/SetupWizard";

let persisted: Record<string, SettingsValue>;

function renderWizard() {
  const onExit = vi.fn();
  const view = render(
    <LanguageProvider>
      <ThemeProvider>
        <WizardNavigationContext.Provider
          value={{ status: "required", onExit }}
        >
          <MemoryRouter initialEntries={["/wizard"]}>
            <SetupWizard />
          </MemoryRouter>
        </WizardNavigationContext.Provider>
      </ThemeProvider>
    </LanguageProvider>,
  );
  return { ...view, onExit };
}

/** Frischer Lauf beginnt mit dem Willkommen-Bildschirm (Prototyp) — erst „Jetzt starten!". */
async function step(heading: string) {
  await waitFor(() => {
    expect(
      screen.queryByRole("button", { name: "Jetzt starten!" }) ??
        screen.queryByRole("heading", { name: heading }),
    ).toBeTruthy();
  });
  const start = screen.queryByRole("button", { name: "Jetzt starten!" });
  if (start) fireEvent.click(start);
  return screen.findByRole("heading", { name: heading });
}

function control(name: string) {
  return screen.getByRole("button", { name });
}

/** Ohne App-Passwort geht es nur nach der ausdrücklichen Bestätigung weiter (Audit 04). */
async function skipSecurity(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("checkbox", { name: /unverschlüsselt auf diesem Rechner gespeichert/ }));
  await user.click(control("Ohne App-Sicherheit fortfahren"));
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  localStorage.setItem("cactus.theme.v3", "light");
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  useConnectionStore.getState().resetAll();
  persisted = {};
  services.getAll.mockImplementation(async () => ({ ...persisted }));
  services.setMany.mockImplementation(
    async (entries: ReadonlyArray<readonly [string, SettingsValue]>) => {
      Object.assign(persisted, Object.fromEntries(entries));
    },
  );
  services.securityStatus.mockResolvedValue({ enabled: false });
  services.listStoredKeys.mockResolvedValue([]);
  services.startYouTube.mockResolvedValue(undefined);
  services.startTwitch.mockResolvedValue(undefined);
  services.openExternalUrl.mockResolvedValue(undefined);
  services.encryptSecret.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Einrichtungsassistent", () => {
  it("zählt im Passwort-Check dieselben Zeichen wie beim Aktivieren des Tresors", async () => {
    renderWizard();
    await step("App-Sicherheit aktivieren?");
    const password = screen.getByLabelText("Passwort", { exact: true });
    const repeat = screen.getByLabelText("Passwort wiederholen", { exact: true });
    const shortPassword = "🌵🌵🌵🌵🌵🌵🌵";
    fireEvent.change(password, { target: { value: shortPassword } });
    fireEvent.change(repeat, { target: { value: shortPassword } });
    expect(screen.getByRole("meter", { name: "Passwortstärke" })).toHaveAttribute("aria-valuenow", "1");
    expect(control("Passwort festlegen")).toBeDisabled();

    const longEnough = shortPassword + "🌵";
    fireEvent.change(password, { target: { value: longEnough } });
    expect(control("Passwort festlegen")).toBeDisabled();
    fireEvent.change(repeat, { target: { value: longEnough } });
    expect(screen.getByRole("meter", { name: "Passwortstärke" })).toHaveAttribute("aria-valuenow", "2");
    expect(screen.getByText("AES-256-GCM-Tresor bereit")).toBeVisible();
    expect(control("Passwort festlegen")).toBeEnabled();

    fireEvent.click(control("Passwort anzeigen"));
    expect(password).toHaveAttribute("type", "text");
    expect(repeat).toHaveAttribute("type", "password");
    fireEvent.click(control("Passwort verbergen"));
    expect(password).toHaveAttribute("type", "password");
  });

  it("lässt den Sicherheits-Schritt ohne Passwort nur nach ausdrücklicher Bestätigung aus und merkt sich diese", async () => {
    const user = userEvent.setup();
    renderWizard();
    await step("App-Sicherheit aktivieren?");
    expect(control("Ohne App-Sicherheit fortfahren")).toBeDisabled();
    await user.click(control("Ohne App-Sicherheit fortfahren"));
    expect(screen.getByRole("heading", { name: "App-Sicherheit aktivieren?" })).toBeVisible();
    expect(persisted["security.plaintextAcknowledged"]).toBeUndefined();

    await user.click(screen.getByRole("checkbox", { name: /unverschlüsselt auf diesem Rechner gespeichert/ }));
    expect(control("Ohne App-Sicherheit fortfahren")).toBeEnabled();
    await user.click(control("Ohne App-Sicherheit fortfahren"));
    await step("Welche Plattformen nutzt du?");
    expect(persisted["security.plaintextAcknowledged"]).toBe(true);
  });

  it("fragt nicht erneut nach, wenn der Klartext-Modus schon bestätigt wurde", async () => {
    persisted["security.plaintextAcknowledged"] = true;
    renderWizard();
    await step("App-Sicherheit aktivieren?");
    expect(screen.getByRole("checkbox", { name: /unverschlüsselt auf diesem Rechner gespeichert/ })).toBeChecked();
    expect(control("Ohne App-Sicherheit fortfahren")).toBeEnabled();
  });

  it("braucht bei aktiver App-Sicherheit keine Bestätigung", async () => {
    services.securityStatus.mockResolvedValue({ enabled: true, locked: false });
    renderWizard();
    await step("App-Sicherheit aktivieren?");
    expect(screen.queryByRole("checkbox", { name: /unverschlüsselt/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ohne App-Sicherheit fortfahren" })).not.toBeInTheDocument();
  });

  it("bietet nach einer lokalen Einrichtung die Schnellstarts ohne Verbindungsabzeichen an", async () => {
    const user = userEvent.setup();
    const { onExit } = renderWizard();
    await step("App-Sicherheit aktivieren?");
    await skipSecurity(user);
    await step("Welche Plattformen nutzt du?");
    await user.click(control("Weiter"));
    await step("Deine Einrichtung im Überblick");
    await user.click(control("Einrichtung abschließen"));
    await step("Einrichtung abgeschlossen");
    expect(screen.queryByRole("list", { name: "Aktivierte Integrationen" })).not.toBeInTheDocument();
    expect(control("Chat-Befehle öffnen")).toBeEnabled();
    await user.click(control("Overlays einrichten"));
    expect(onExit).toHaveBeenCalledWith("completed", "/overlays");
    expect(persisted["wizard.completed"]).toBe(true);
  });

  it("zeigt bei frischem Start zuerst den Willkommen-Bildschirm mit Sprache und Darstellung", async () => {
    renderWizard();
    expect(
      await screen.findByRole("heading", {
        name: "Willkommen beim CactusStreamBot!",
      }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Deutsch" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Hell" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Jetzt starten!" }));
    expect(
      await screen.findByRole("heading", {
        name: "App-Sicherheit aktivieren?",
      }),
    ).toBeVisible();
  });

  it("beginnt mit der Sicherheit, führt zur Plattformwahl und setzt nach Tastaturnavigation den Fokus auf den neuen Schritt", async () => {
    const user = userEvent.setup();
    renderWizard();
    await step("App-Sicherheit aktivieren?");
    await skipSecurity(user);
    await step("Welche Plattformen nutzt du?");
    const navigation = within(
      screen.getByRole("navigation", { name: "Einrichtungsschritte" }),
    );
    const youtube = screen.getByRole("checkbox", { name: "YouTube" });
    expect(youtube).not.toBeChecked();
    expect(navigation.queryByRole("button", { name: "YouTube" })).toBeNull();

    await user.click(screen.getByText("Szenen steuern und Audio ausgeben"));
    youtube.focus();
    await user.keyboard("[Space]");
    expect(youtube).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "OBS Studio" })).toBeChecked();
    expect(
      navigation
        .getAllByRole("button")
        .map((button) => button.textContent?.replace(/^\d+/, "")),
    ).toEqual([
      "Willkommen",
      "SicherheitSpäter",
      "Plattformen",
      "YouTube",
      "OBSoptional",
      "Fertig",
    ]);
    expect(screen.getAllByText("Schritt 3 von 6").length).toBeGreaterThan(0);

    control("Weiter").focus();
    await user.keyboard("[Enter]");
    const next = await step("YouTube verbinden");
    expect(next).toHaveFocus();
    expect(next.closest(".wizard-panel")).not.toHaveAttribute("data-direction");
    expect(persisted["wizard.lastStep"]).toBe("youtube");
  });

  it("setzt nach dem Unterbrechen mit Auswahl, Schritt und übersprungenen Stationen fort", async () => {
    const user = userEvent.setup();
    const first = renderWizard();
    const security = await step("App-Sicherheit aktivieren?");
    expect(security.closest(".wizard-panel")).not.toHaveAttribute(
      "data-direction",
      "back",
    );
    await skipSecurity(user);
    await step("Welche Plattformen nutzt du?");
    await user.click(screen.getByText("Szenen steuern und Audio ausgeben"));
    await user.click(control("Weiter"));
    await step("OBS verbinden");
    await user.click(control("Einrichtung später fortsetzen"));
    await waitFor(() => expect(first.onExit).toHaveBeenCalledWith("deferred"));
    expect(persisted).toMatchObject({
      "wizard.lastStep": "obs",
      "wizard.progress": {
        selectedPlatforms: ["obs"],
        reachedSteps: ["security", "platforms", "obs"],
        skippedSteps: ["security"],
        deferred: true,
      },
    });
    expect(persisted).not.toHaveProperty(["wizard.completed"]);

    first.unmount();
    const resumed = renderWizard();
    await step("OBS verbinden");
    await user.click(control("OBS überspringen"));
    await step("Deine Einrichtung im Überblick");
    expect(screen.getAllByText("Übersprungen")).toHaveLength(2);
    expect(persisted["wizard.completed"]).toBeUndefined();
    await user.click(control("Einrichtung abschließen"));
    const completed = await step("Einrichtung abgeschlossen");
    expect(completed).toHaveFocus();
    expect(resumed.onExit).not.toHaveBeenCalled();
    expect(persisted["wizard.completed"]).toBe(true);
    expect(persisted["wizard.lastStep"]).toBe("finish");
    expect(persisted["wizard.progress"]).toMatchObject({ deferred: false });
    await user.click(control("Zum Dashboard"));
    expect(resumed.onExit).toHaveBeenCalledWith("completed");
  });

  it("markiert übersprungene Schritte in der Leiste mit „Später“ und färbt jede Station (Redesign v3)", async () => {
    const user = userEvent.setup();
    renderWizard();
    await step("App-Sicherheit aktivieren?");
    expect(document.querySelector(".wizard-panel")).toHaveClass("tint-gelb");
    expect(screen.queryByTestId("wizard-tag-security")).toBeNull();
    await skipSecurity(user);
    await step("Welche Plattformen nutzt du?");
    expect(document.querySelector(".wizard-panel")).toHaveClass("tint-lila");
    await user.click(screen.getByText("Szenen steuern und Audio ausgeben"));
    await user.click(control("Weiter"));
    await step("OBS verbinden");
    expect(document.querySelector(".wizard-panel")).toHaveClass("tint-mint");
    // Übersprungen ⇒ Marke „Später" an der Station; Haken-Text wird nicht doppelt vergeben.
    expect(screen.getByTestId("wizard-tag-security")).toHaveTextContent(
      "Später",
    );
    expect(screen.getByTestId("wizard-tag-obs")).toHaveTextContent("optional");
  });

  it("übernimmt konfigurierte Plattformen und lädt eine ältere gespeicherte Schritt-ID", async () => {
    persisted = {
      "wizard.lastStep": "youtube",
      "youtube.clientId": "existing-client",
      "youtube.channelId": "existing-channel",
      "obs.host": "127.0.0.1",
      "obs.port": 4455,
    };
    services.listStoredKeys.mockResolvedValue(["youtube.accessToken"]);
    const user = userEvent.setup();
    renderWizard();
    await step("YouTube verbinden");
    expect(screen.getByLabelText("Client-ID")).toHaveValue("existing-client");
    expect(screen.getByLabelText("Kanal-ID")).toHaveValue("existing-channel");
    expect(screen.getByText("YouTube-Konto gespeichert")).toBeVisible();
    await user.click(
      within(screen.getByRole("navigation")).getByRole("button", {
        name: "Plattformen",
      }),
    );
    const heading = await step("Welche Plattformen nutzt du?");
    expect(heading.closest(".wizard-panel")).toHaveAttribute(
      "data-direction",
      "back",
    );
    expect(screen.getByRole("checkbox", { name: "YouTube" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "OBS Studio" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Twitch" })).not.toBeChecked();
  });

  it("ordnet die alte Willkommen-ID dem ersten Schritt zu", async () => {
    persisted["wizard.lastStep"] = "welcome";
    renderWizard();
    expect(await step("App-Sicherheit aktivieren?")).toBeVisible();
  });

  it("behält Schritt und Eingaben bei einem fehlgeschlagenen Speichern und ermöglicht einen neuen Versuch", async () => {
    persisted["wizard.lastStep"] = "obs";
    const user = userEvent.setup();
    renderWizard();
    await step("OBS verbinden");
    const host = screen.getByLabelText("Host");
    const password = screen.getByLabelText("Passwort");
    await user.clear(host);
    await user.type(host, "127.0.0.2");
    await user.type(password, "obs-testpasswort");
    services.setMany.mockRejectedValueOnce(new Error("Speicher ist voll"));

    await user.click(control("Speichern und weiter"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Speicher ist voll",
    );
    expect(host).toHaveValue("127.0.0.2");
    expect(password).toHaveValue("obs-testpasswort");
    expect(persisted["wizard.lastStep"]).toBe("obs");
    expect(persisted["obs.host"]).toBeUndefined();
    expect(services.encryptSecret).toHaveBeenCalledWith(
      "obs.password",
      "obs-testpasswort",
    );
    expect(JSON.stringify(services.setMany.mock.calls)).not.toContain(
      "obs-testpasswort",
    );

    await user.click(control("Speichern und weiter"));
    await step("Deine Einrichtung im Überblick");
    expect(screen.getByText("Gespeichert")).toBeVisible();
    expect(persisted["obs.host"]).toBe("127.0.0.2");
  });

  it("zeigt einen fehlgeschlagenen OBS-Verbindungsversuch am Formular an", async () => {
    persisted["wizard.lastStep"] = "obs";
    services.connectObs.mockRejectedValueOnce(new Error("OBS antwortet nicht"));
    const user = userEvent.setup();
    renderWizard();
    await step("OBS verbinden");
    await user.click(control("Verbinden"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "OBS antwortet nicht",
    );
    expect(services.connectObs).toHaveBeenCalledWith("localhost", 4455);
    expect(persisted["obs.enabled"]).toBeUndefined();
    expect(persisted["wizard.lastStep"]).toBe("obs");
    expect(control("Verbinden")).toBeEnabled();
  });

  it("behält einen fehlgeschlagenen OBS-Test in der Zusammenfassung und bietet den Rückweg", async () => {
    persisted["wizard.lastStep"] = "obs";
    services.checkObs.mockRejectedValueOnce(new Error("OBS fehlt"));
    const user = userEvent.setup();
    renderWizard();
    await step("OBS verbinden");
    await user.click(control("Testen"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Der OBS-Test ist fehlgeschlagen");
    await user.click(control("Speichern und weiter"));
    const summary = within(screen.getByRole("main"));
    await step("Deine Einrichtung im Überblick");
    expect(summary.getByText("Gespeichert")).toBeVisible();
    expect(summary.getByText("Test fehlgeschlagen")).toBeVisible();
    expect(screen.getByRole("navigation").querySelector('[data-rail-status="configured"]')).not.toHaveTextContent("Verbunden");
    await user.click(summary.getByRole("button", { name: "OBS prüfen" }));
    await step("OBS verbinden");
    expect(await screen.findByRole("alert")).toHaveTextContent("Der OBS-Test ist fehlgeschlagen");
  });

  it("trennt einen erfolgreichen OBS-Test von der aktiven Verbindung", async () => {
    persisted["wizard.lastStep"] = "obs";
    services.checkObs.mockResolvedValueOnce(undefined);
    const user = userEvent.setup();
    renderWizard();
    await step("OBS verbinden");
    await user.click(control("Testen"));
    expect(await screen.findByText(/OBS hat/)).toBeVisible();
    await user.click(control("Speichern und weiter"));
    await step("Deine Einrichtung im Überblick");
    const summary = within(screen.getByRole("main"));
    expect(summary.getByText("Gespeichert")).toBeVisible();
    expect(summary.getByText("Getestet")).toBeVisible();
    expect(summary.queryByText("Verbunden")).not.toBeInTheDocument();
    act(() => useConnectionStore.getState().setObs("connected", "localhost:4455"));
    expect(summary.getByText("Verbunden")).toBeVisible();
  });

  it("testet OBS erneut direkt in der Abschlusskarte", async () => {
    persisted["wizard.lastStep"] = "finish";
    persisted["obs.host"] = "localhost";
    persisted["obs.port"] = 4455;
    services.checkObs.mockResolvedValueOnce(undefined);
    const user = userEvent.setup();
    renderWizard();
    await step("Deine Einrichtung im Überblick");
    await user.click(control("OBS erneut testen"));
    expect(await screen.findByText("Getestet")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Deine Einrichtung im Überblick" })).toBeVisible();
    expect(within(screen.getByRole("main")).queryByText("Verbunden")).not.toBeInTheDocument();
  });

  it("benennt die fehlenden Rechte für offizielle Twitch-Umfragen nach dem Import", async () => {
    persisted["wizard.lastStep"] = "twitch";
    services.importTokens.mockResolvedValue({
      channelName: "streamer", channelId: "42", clientId: "client",
      scopes: ["chat:read", "chat:edit", "channel:read:polls"],
    });
    const user = userEvent.setup();
    renderWizard();
    await step("Twitch Integration");
    await user.click(screen.getByText("Token manuell eingeben"));
    await user.type(screen.getByLabelText("Access Token"), "test-token");
    await user.click(screen.getByRole("radio", { name: "twitchtokengenerator.com" }));
    await user.click(control("Prüfen & verbinden"));
    const notice = await screen.findByText(/Diesem Token fehlen Rechte/);
    expect(notice.closest('[role="status"]')).toHaveTextContent("Offizielle Umfragen und Vorhersagen");
    expect(notice.closest('[role="status"]')).toHaveTextContent("channel:manage:polls");
    expect(notice.closest('[role="status"]')).not.toHaveTextContent("channel:read:polls");
  });

  it("nennt nach der Anmeldung mit Basisrechten die optionalen Funktionen als später freischaltbar", async () => {
    persisted["wizard.lastStep"] = "twitch";
    services.importTokens.mockResolvedValue({
      channelName: "streamer", channelId: "42", clientId: "client",
      scopes: [
        "chat:read", "chat:edit", "channel:read:redemptions", "channel:read:subscriptions", "bits:read",
        "moderator:read:followers", "channel:read:hype_train", "channel:read:ads",
      ],
    });
    const user = userEvent.setup();
    renderWizard();
    await step("Twitch Integration");
    await user.click(screen.getByText("Token manuell eingeben"));
    await user.type(screen.getByLabelText("Access Token"), "test-token");
    await user.click(screen.getByRole("radio", { name: "twitchtokengenerator.com" }));
    await user.click(control("Prüfen & verbinden"));
    const notice = (await screen.findByText(/Diesem Token fehlen Rechte/)).closest('[role="status"]');
    expect(notice).toHaveTextContent("Einstellungen → Konten");
    // Alle sechs optionalen Funktionen stehen drin, Chat und Kanalpunkte (Basis) nicht.
    for (const name of [
      "Moderation und AutoMod", "Offizielle Umfragen und Vorhersagen", "Clips erstellen",
      "Titel und Kategorie bearbeiten", "Weitere Chat-Befehle", "Raids starten und abbrechen",
    ]) expect(notice).toHaveTextContent(name);
    expect(notice).not.toHaveTextContent("Chat lesen und schreiben");
    expect(notice).not.toHaveTextContent("Kanalpunkte und Sprachausgabe");
  });

  it("macht den Twitch-Code kopierbar, öffnet den Browser und verwirft eine Antwort nach Abbruch", async () => {
    persisted["wizard.lastStep"] = "twitch";
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    let resolvePoll!: (result: {
      status: "success";
      channelName: string;
    }) => void;
    const poll = vi.fn(
      () =>
        new Promise<{ status: "success"; channelName: string }>((resolve) => {
          resolvePoll = resolve;
        }),
    );
    const uri = "https://www.twitch.tv/activate";
    services.beginDeviceFlow.mockResolvedValue({
      userCode: "WXYZ-1234",
      verificationUri: uri,
      poll,
    });
    renderWizard();
    await step("Twitch Integration");
    await user.type(screen.getByLabelText("Client-ID"), "sample-client");
    await user.click(control("Anmeldecode anfordern"));
    expect(await screen.findByText("WXYZ-1234")).toBeVisible();
    await user.click(control("Code kopieren"));
    expect(writeText).toHaveBeenCalledWith("WXYZ-1234");
    await user.click(control("Twitch-Anmeldeseite öffnen"));
    expect(services.openExternalUrl).toHaveBeenCalledWith(uri);

    const signal: AbortSignal = services.beginDeviceFlow.mock.calls[0]?.[2];
    await user.click(control("Abbrechen"));
    expect(signal.aborted).toBe(true);
    await act(async () =>
      resolvePoll({ status: "success", channelName: "late" }),
    );
    expect(screen.queryByText("WXYZ-1234")).toBeNull();
    expect(screen.getByText(/Anmeldung abgebrochen/)).toBeVisible();
    expect(screen.getByLabelText("Client-ID")).toHaveValue("sample-client");
    expect(control("Anmeldecode anfordern")).toBeEnabled();
    expect(services.startTwitch).not.toHaveBeenCalled();
    writeText.mockRestore();
  });

  it("unterscheidet ein gespeichertes YouTube-Konto von einem laufenden Live-Chat", async () => {
    persisted["wizard.lastStep"] = "youtube";
    services.authorizeYouTube.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderWizard();
    await step("YouTube verbinden");
    await user.type(screen.getByLabelText("Client-ID"), "google-client");
    await user.click(control("Mit Google anmelden"));
    expect(await screen.findByText("YouTube-Konto gespeichert")).toBeVisible();
    expect(
      screen.getByText("Aktuell ist kein Live-Chat verbunden."),
    ).toBeVisible();
    expect(services.startYouTube).toHaveBeenCalledTimes(1);

    act(() => useConnectionStore.getState().setYoutube("chat", "connected"));
    expect(screen.getByText("Live-Chat ist verbunden.")).toBeVisible();
    await user.click(control("Weiter"));
    await step("Deine Einrichtung im Überblick");
    expect(screen.getByText("Verbunden")).toBeVisible();
  });

  it("wechselt auf dem Willkommen-Bildschirm zwischen Hell und Dunkel sowie Deutsch und Englisch", async () => {
    const user = userEvent.setup();
    renderWizard();
    await screen.findByRole("heading", { name: "Willkommen beim CactusStreamBot!" });
    await user.click(control("Dunkel"));
    expect(document.documentElement).toHaveClass("dark");
    await user.click(control("English"));
    expect(await screen.findByRole("heading", { name: "Welcome to CactusStreamBot!" })).toBeVisible();
    expect(document.documentElement).toHaveAttribute("lang", "en");
    await user.click(control("Light"));
    await user.click(control("Deutsch"));
    expect(await screen.findByRole("heading", { name: "Willkommen beim CactusStreamBot!" })).toBeVisible();
    expect(document.documentElement).not.toHaveClass("dark");
    expect(services.setMany).not.toHaveBeenCalled();
  });

  it("prüft OBS vor dem Speichern und entfernt das Testergebnis nach einer Änderung", async () => {
    persisted["wizard.lastStep"] = "obs";
    services.checkObs
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("authentication failed"));
    const user = userEvent.setup();
    renderWizard();
    await step("OBS verbinden");
    await user.type(screen.getByLabelText("Passwort"), "obs-fixture");
    await user.click(control("Testen"));
    expect(
      await screen.findByText("OBS hat die WebSocket-Anmeldung bestätigt."),
    ).toBeVisible();
    expect(services.checkObs).toHaveBeenCalledWith(
      "localhost",
      4455,
      "obs-fixture",
      expect.any(AbortSignal),
    );
    expect(services.encryptSecret).not.toHaveBeenCalled();
    expect(services.setMany).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText("Passwort"), "x");
    expect(
      screen.queryByText("OBS hat die WebSocket-Anmeldung bestätigt."),
    ).toBeNull();
    await user.click(control("Testen"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Der OBS-Test ist fehlgeschlagen.",
    );
    expect(screen.getByLabelText("Passwort")).toHaveValue("obs-fixturex");
  });

  it("meldet bei Twitch vor der Anmeldung nur die bestätigte Client-ID", async () => {
    persisted["wizard.lastStep"] = "twitch";
    services.checkTwitch.mockResolvedValue("client");
    const user = userEvent.setup();
    renderWizard();
    await step("Twitch Integration");
    await user.type(screen.getByLabelText("Client-ID"), "qa-client");
    await user.type(screen.getByLabelText("Kanalname"), "qa_channel");
    await user.click(control("Testen"));
    expect(
      await screen.findByText(/Twitch hat die Client-ID akzeptiert/),
    ).toBeVisible();
    expect(services.checkTwitch).toHaveBeenCalledWith(
      "qa-client",
      "qa_channel",
      false,
      expect.any(AbortSignal),
    );
    expect(services.startTwitch).not.toHaveBeenCalled();
    expect(services.setMany).not.toHaveBeenCalled();
  });

  it("speichert einen geänderten Twitch-Kanal kanonisch und verbindet das bestehende Konto neu", async () => {
    Object.assign(persisted, {
      "wizard.lastStep": "twitch",
      "twitch.clientId": "client",
      "twitch.channelName": "old_channel",
      "twitch.channelId": "123",
    });
    services.listStoredKeys.mockResolvedValue(["twitch.accessToken"]);
    useConnectionStore.getState().setTwitchIdentity("bot_account", "old_channel");
    services.startTwitch.mockImplementation(async () => {
      expect(persisted["twitch.channelName"]).toBe("new_channel");
      expect(persisted["twitch.channelId"]).toBe("");
      useConnectionStore.getState().setTwitch("api", "checking");
    });

    const user = userEvent.setup();
    renderWizard();
    await step("Twitch Integration");
    const channel = screen.getByLabelText("Kanalname");
    await user.clear(channel);
    await user.type(channel, "  #New_Channel  ");

    await user.click(control("Speichern und weiter"));
    await step("Deine Einrichtung im Überblick");
    expect(services.startTwitch).toHaveBeenCalledTimes(1);
    expect(services.importTokens).not.toHaveBeenCalled();
    expect(services.beginDeviceFlow).not.toHaveBeenCalled();
    expect(useConnectionStore.getState().twitch.activeChannel).toBeUndefined();
  });

  it("verbindet einen unveränderten Twitch-Kanal nach äquivalenter Eingabe nicht erneut", async () => {
    Object.assign(persisted, {
      "wizard.lastStep": "twitch",
      "twitch.clientId": "client",
      "twitch.channelName": "same_channel",
      "twitch.channelId": "123",
    });
    services.listStoredKeys.mockResolvedValue(["twitch.accessToken"]);
    const user = userEvent.setup();
    renderWizard();
    await step("Twitch Integration");
    const channel = screen.getByLabelText("Kanalname");
    await user.clear(channel);
    await user.type(channel, "  #SAME_CHANNEL  ");

    await user.click(control("Weiter"));
    await step("Deine Einrichtung im Überblick");
    expect(services.startTwitch).not.toHaveBeenCalled();
    expect(persisted["twitch.channelName"]).toBe("same_channel");
    expect(persisted["twitch.channelId"]).toBe("123");
  });

  it("behält die laufende Twitch-Verbindung, wenn der neue Kanal nicht gespeichert werden konnte", async () => {
    Object.assign(persisted, {
      "wizard.lastStep": "twitch",
      "twitch.clientId": "client",
      "twitch.channelName": "old_channel",
    });
    services.listStoredKeys.mockResolvedValue(["twitch.accessToken"]);
    services.setMany.mockRejectedValueOnce(new Error("Speicher ist voll"));
    useConnectionStore.getState().setTwitchIdentity("bot_account", "old_channel");
    const user = userEvent.setup();
    renderWizard();
    await step("Twitch Integration");
    const channel = screen.getByLabelText("Kanalname");
    await user.clear(channel);
    await user.type(channel, "new_channel");

    await user.click(control("Speichern und weiter"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Speicher ist voll");
    expect(channel).toHaveValue("new_channel");
    expect(services.startTwitch).not.toHaveBeenCalled();
    expect(useConnectionStore.getState().twitch.activeChannel).toBe("old_channel");
  });

  it("verbindet Twitch über das Token-Formular und übernimmt erkannte Werte", async () => {
    persisted["wizard.lastStep"] = "twitch";
    services.importTokens.mockResolvedValue({
      channelName: "detected",
      channelId: "1",
      clientId: "detected-client",
      scopes: [],
    });
    const user = userEvent.setup();
    renderWizard();
    await step("Twitch Integration");
    expect(screen.getByLabelText("Client-ID")).toBeVisible();
    expect(screen.getByLabelText("Access Token")).not.toBeVisible();
    await user.click(screen.getByText("Token manuell eingeben"));
    expect(screen.getByLabelText("Access Token")).toBeVisible();
    await user.type(screen.getByLabelText("Access Token"), "tok-access");
    // Ohne ausdrückliche Herkunft kein Import (Refresh-Token ginge sonst an den falschen Empfänger).
    expect(control("Prüfen & verbinden")).toBeDisabled();
    await user.click(screen.getByRole("radio", { name: "Eigene Twitch-App" }));
    await user.click(control("Prüfen & verbinden"));
    await waitFor(() =>
      expect(services.importTokens).toHaveBeenCalledWith(
        expect.objectContaining({ accessToken: "tok-access", source: "device" }),
      ),
    );
    await waitFor(() => expect(services.startTwitch).toHaveBeenCalled());
    expect(screen.getByLabelText("Client-ID")).toHaveValue("detected-client");
    expect(screen.getByLabelText("Access Token")).toHaveValue("");
  });

  it("prüft YouTube nach der Anmeldung über die Data API und zeigt fehlende Kanäle an", async () => {
    persisted["wizard.lastStep"] = "youtube";
    services.authorizeYouTube.mockResolvedValue(undefined);
    services.checkYouTube
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const user = userEvent.setup();
    renderWizard();
    await step("YouTube verbinden");
    await user.click(control("Testen"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Gib eine Google-OAuth-Client-ID ein",
    );
    await user.type(
      screen.getByLabelText("Client-ID"),
      "123-client.apps.googleusercontent.com",
    );
    await user.click(control("Testen"));
    expect(await screen.findByText(/Das Format stimmt/)).toBeVisible();
    expect(services.checkYouTube).not.toHaveBeenCalled();
    await user.click(control("Mit Google anmelden"));
    await screen.findByText("YouTube-Konto gespeichert");
    await user.click(control("Testen"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "YouTube hat keinen passenden Kanal gefunden.",
    );
    await user.click(control("Testen"));
    expect(
      await screen.findByText(
        "YouTube hat die Anmeldung und den Kanal bestätigt.",
      ),
    ).toBeVisible();
    expect(services.checkYouTube).toHaveBeenLastCalledWith(
      "",
      expect.any(AbortSignal),
    );
  });

  it("prüft einen Discord-Webhook ohne den Entwurf zu speichern", async () => {
    persisted["wizard.lastStep"] = "discord";
    services.checkDiscord.mockResolvedValue(true);
    const user = userEvent.setup();
    renderWizard();
    await step("Discord-Benachrichtigungen");
    await user.click(control("Testen"));
    expect(
      await screen.findByText(/Aktiviere Discord-Benachrichtigungen/),
    ).toBeVisible();
    await user.click(
      screen.getByRole("switch", {
        name: "Discord-Benachrichtigungen aktivieren",
      }),
    );
    const url = "https://discord.com/api/webhooks/123/qa-token";
    await user.type(screen.getByLabelText("Webhook-URL"), url);
    await user.click(control("Testen"));
    expect(
      await screen.findByText("Webhook ist gültig. Es wurde keine Nachricht gesendet."),
    ).toBeVisible();
    expect(services.checkDiscord).toHaveBeenCalledWith(
      url,
      expect.any(AbortSignal),
    );
    expect(services.encryptSecret).not.toHaveBeenCalled();
    expect(services.setMany).not.toHaveBeenCalled();
  });
});

describe("SetupWizard — gesperrter Tresor und gesperrte Plattformen", () => {
  it("bietet bei gesperrtem Tresor das Entsperren direkt im Assistenten an", async () => {
    persisted["wizard.lastStep"] = "twitch";
    persisted["wizard.progress"] = {
      selectedPlatforms: ["twitch"],
      reachedSteps: ["security", "platforms", "twitch"],
      skippedSteps: [],
      deferred: false,
    };
    services.securityStatus.mockResolvedValue({ enabled: true, locked: true });
    services.unlockSecurity.mockResolvedValue({ enabled: true, locked: false });
    renderWizard();

    const field = await screen.findByLabelText("Passwort", { selector: "#wiz-unlock-password" });
    fireEvent.change(field, { target: { value: "geheim-123" } });
    fireEvent.click(control("Entsperren"));

    await waitFor(() => expect(services.unlockSecurity).toHaveBeenCalledWith("geheim-123"));
    await waitFor(() => expect(document.getElementById("wiz-unlock-password")).toBeNull());
  });

  it("zeigt OBS als „Kommt später“ und lässt es nicht auswählen", async () => {
    services.isPlatformLocked.mockImplementation((platform: string) => platform === "obs");
    persisted["wizard.lastStep"] = "platforms";
    persisted["wizard.progress"] = {
      selectedPlatforms: ["obs"],
      reachedSteps: ["security", "platforms"],
      skippedSteps: [],
      deferred: false,
    };
    renderWizard();

    await step("Welche Plattformen nutzt du?");
    expect(screen.getByRole("checkbox", { name: "OBS Studio" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "OBS Studio" })).not.toBeChecked();
    expect(screen.getByText("Kommt später")).toBeInTheDocument();
    expect(screen.getByText("0 von 3 Plattformen ausgewählt")).toBeInTheDocument();
  });

  it("setzt einen auf dem OBS-Schritt stehenden Lauf dahinter fort", async () => {
    services.isPlatformLocked.mockImplementation((platform: string) => platform === "obs");
    const checkpoint = readWizardCheckpoint({
      "wizard.lastStep": "obs",
      "wizard.progress": {
        selectedPlatforms: ["twitch", "obs", "discord"],
        reachedSteps: ["security", "platforms", "twitch", "obs"],
        skippedSteps: [],
        deferred: false,
      },
    });
    expect(checkpoint.step).toBe("discord");
    expect(checkpoint.progress.selectedPlatforms).toEqual(["twitch", "discord"]);
  });
});
