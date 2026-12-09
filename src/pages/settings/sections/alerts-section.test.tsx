// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, Link, MemoryRouter, RouterProvider } from "react-router";
import { UnsavedChangesGuard } from "@/components/layout/unsaved-changes-guard";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { isAnyUnsavedDirty, resetAllUnsaved, saveAllUnsaved } from "@/stores/useUnsavedStore";
import { toast } from "@/components/ui/toast";

const { settingsRepo, sendTestAlert, controlAlertQueue, soundboard } = vi.hoisted(() => ({
  settingsRepo: { getAll: vi.fn(), set: vi.fn() },
  sendTestAlert: vi.fn(),
  controlAlertQueue: vi.fn(),
  soundboard: {
    pickSoundFile: vi.fn(),
    pickImageFile: vi.fn(),
    importOverlayMedia: vi.fn(),
    pickOverlayVideo: vi.fn(),
    importOverlayVideo: vi.fn(),
  },
}));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo }));
vi.mock("@/hooks/use-overlays", () => ({ sendTestAlert, controlAlertQueue, isAlertQueuePaused: () => false }));
vi.mock("@/services/soundboard", () => ({ soundboardService: soundboard }));

import { AlertsSection } from "./alerts-section";

function renderSection() {
  return render(
    <MemoryRouter>
      <LanguageProvider>
        <AlertsSection />
      </LanguageProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  settingsRepo.getAll.mockResolvedValue({ "alerts.types": { raid: { enabled: false } } });
  settingsRepo.set.mockResolvedValue(undefined);
  sendTestAlert.mockResolvedValue(undefined);
  controlAlertQueue.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("zeigt alle zehn Alert-Arten mit gespeichertem An/Aus-Zustand", async () => {
  renderSection();
  const raid = await screen.findByTestId("alert-kind-raid");
  expect(screen.getAllByTestId(/^alert-kind-/)).toHaveLength(10);
  expect(within(raid).getByRole("switch")).not.toBeChecked();
  expect(within(screen.getByTestId("alert-kind-follow")).getByRole("switch")).toBeChecked();
});

it("Umschalten speichert sofort unter alerts.types", async () => {
  renderSection();
  const raid = await screen.findByTestId("alert-kind-raid");
  await userEvent.click(within(raid).getByRole("switch"));
  await waitFor(() => expect(settingsRepo.set).toHaveBeenCalledTimes(1));
  const [key, value] = settingsRepo.set.mock.calls[0]!;
  expect(key).toBe("alerts.types");
  expect((value as Record<string, { enabled: boolean }>).raid?.enabled).toBe(true);
});

it("Sound wählen importiert die Datei in den Medienordner und speichert den Pfad", async () => {
  soundboard.pickSoundFile.mockResolvedValue("/home/user/sound.mp3");
  soundboard.importOverlayMedia.mockResolvedValue("/data/media/0f8fad5b-d9cb-469f-a165-70867728950e.mp3");
  renderSection();
  const follow = await screen.findByTestId("alert-kind-follow");
  await userEvent.click(within(follow).getByRole("button", { name: /bearbeiten|edit/i }));
  await userEvent.click(within(within(follow).getByTestId("alert-follow-sound")).getByRole("button", { name: /datei wählen|choose file/i }));
  await waitFor(() => expect(settingsRepo.set).toHaveBeenCalled());
  expect(soundboard.importOverlayMedia).toHaveBeenCalledWith("/home/user/sound.mp3");
  const value = settingsRepo.set.mock.calls[0]![1] as Record<string, { soundPath: string }>;
  expect(value.follow?.soundPath).toBe("/data/media/0f8fad5b-d9cb-469f-a165-70867728950e.mp3");
});

it("Testen schickt den Alert der Art an das Overlay", async () => {
  renderSection();
  const sub = await screen.findByTestId("alert-kind-sub");
  await userEvent.click(within(sub).getByRole("button", { name: /testen|test/i }));
  await waitFor(() => expect(sendTestAlert).toHaveBeenCalledTimes(1));
  expect(sendTestAlert.mock.calls[0]![0]).toBe("sub");
});

it("Video wählen importiert es als Overlay-Video und schaltet die Darstellungen frei", async () => {
  soundboard.pickOverlayVideo.mockResolvedValue("/home/user/clip.webm");
  soundboard.importOverlayVideo.mockResolvedValue("/data/media/2f8fad5b-d9cb-469f-a165-70867728950e.webm");
  renderSection();
  const follow = await screen.findByTestId("alert-kind-follow");
  await userEvent.click(within(follow).getByRole("button", { name: /bearbeiten|edit/i }));
  const layout = within(follow).getByRole("radiogroup", { name: /darstellung|^layout$/i });
  expect(within(layout).getByRole("radio", { name: /datei \+ text|file \+ text/i })).toBeDisabled();

  const videoField = within(follow).getByTestId("alert-follow-video");
  await userEvent.click(within(videoField).getByRole("button", { name: /datei wählen|choose file/i }));
  await waitFor(() => expect(settingsRepo.set).toHaveBeenCalledTimes(1));
  expect(soundboard.importOverlayVideo).toHaveBeenCalledWith("/home/user/clip.webm");
  const saved = settingsRepo.set.mock.calls[0]![1] as Record<string, { videoPath: string }>;
  expect(saved.follow?.videoPath).toBe("/data/media/2f8fad5b-d9cb-469f-a165-70867728950e.webm");

  const textMode = within(layout).getByRole("radio", { name: /datei \+ text|file \+ text/i });
  await waitFor(() => expect(textMode).toBeEnabled());
  await userEvent.click(textMode);
  await waitFor(() => expect(settingsRepo.set).toHaveBeenCalledTimes(2));
  const second = settingsRepo.set.mock.calls[1]![1] as Record<string, { layout: string }>;
  expect(second.follow?.layout).toBe("media-text");
});

it("Abo-Stufe: eigene Einstellung anlegen, ändern, testen und wieder auf Standard setzen", async () => {
  const user = userEvent.setup();
  settingsRepo.getAll.mockResolvedValue({ "alerts.types": { sub: { template: "Standard" } } });
  soundboard.pickImageFile.mockResolvedValue("/home/user/gold.gif");
  soundboard.importOverlayMedia.mockResolvedValue("/data/media/1f8fad5b-d9cb-469f-a165-70867728950e.gif");
  renderSection();
  const sub = await screen.findByTestId("alert-kind-sub");
  await user.click(within(sub).getByRole("button", { name: /bearbeiten|edit/i }));
  await user.click(within(sub).getByRole("radio", { name: /stufe 3|tier 3/i }));
  expect(within(sub).queryByRole("textbox")).not.toBeInTheDocument();

  await user.click(within(sub).getByRole("button", { name: /eigene einstellung für stufe 3|own settings for tier 3/i }));
  const template = await within(sub).findByRole("textbox");
  expect(template).toHaveValue("Standard");

  await user.click(within(within(sub).getByTestId("alert-sub-3000-image")).getByRole("button", { name: /datei wählen|choose file/i }));
  await waitFor(() => expect(settingsRepo.set).toHaveBeenCalledTimes(2));
  type Stored = { sub: { imagePath: string; template: string; tiers?: Record<string, { imagePath: string; template: string }> } };
  const withImage = settingsRepo.set.mock.calls[1]![1] as Stored;
  expect(withImage.sub.imagePath).toBe("");
  expect(withImage.sub.tiers?.["3000"]?.imagePath).toBe("/data/media/1f8fad5b-d9cb-469f-a165-70867728950e.gif");

  await user.click(within(sub).getByRole("button", { name: /^testen$|^test$/i }));
  await waitFor(() => expect(sendTestAlert).toHaveBeenCalledTimes(1));
  expect(sendTestAlert.mock.calls[0]![3]).toBe("3000");

  // Der Entwurf der Stufe bleibt beim Reiterwechsel erhalten und landet nur in der Stufe.
  await user.clear(template);
  await user.type(template, "Gold");
  await user.click(within(sub).getByRole("radio", { name: /^standard$|^default$/i }));
  expect(within(sub).getByRole("textbox")).toHaveValue("Standard");
  await act(async () => { await saveAllUnsaved("Speichern fehlgeschlagen", "alerts"); });
  const withText = settingsRepo.set.mock.calls.at(-1)![1] as Stored;
  expect(withText.sub.template).toBe("Standard");
  expect(withText.sub.tiers?.["3000"]?.template).toBe("Gold");

  await user.click(within(sub).getByRole("radio", { name: /stufe 3|tier 3/i }));
  await user.click(within(sub).getByRole("button", { name: /wieder standard|use default/i }));
  await waitFor(() => expect((settingsRepo.set.mock.calls.at(-1)![1] as Stored).sub).not.toHaveProperty("tiers"));
});

it("Stufen gibt es nur bei Abo, Resub und Geschenk-Abos", async () => {
  renderSection();
  const follow = await screen.findByTestId("alert-kind-follow");
  await userEvent.click(within(follow).getByRole("button", { name: /bearbeiten|edit/i }));
  expect(within(follow).queryByRole("radiogroup", { name: /abo-stufe|sub tier/i })).not.toBeInTheDocument();
});

it("eine zu große Datei wird mit verständlicher Meldung abgelehnt", async () => {
  soundboard.pickImageFile.mockResolvedValue("/home/user/riesig.gif");
  soundboard.importOverlayMedia.mockRejectedValue(new Error("file is larger than 32 MiB"));
  const error = vi.spyOn(toast, "error");
  renderSection();
  const follow = await screen.findByTestId("alert-kind-follow");
  await userEvent.click(within(follow).getByRole("button", { name: /bearbeiten|edit/i }));
  await userEvent.click(within(within(follow).getByTestId("alert-follow-image")).getByRole("button", { name: /datei wählen|choose file/i }));
  await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringMatching(/größer als 32 MB|larger than 32 MB/)));
  expect(settingsRepo.set).not.toHaveBeenCalled();
});

it("Warteschlange: Pausieren, Überspringen und Leeren rufen die Steuerung auf", async () => {
  renderSection();
  await screen.findByTestId("alert-kind-follow");
  await userEvent.click(screen.getByRole("button", { name: /anhalten|pause/i }));
  await waitFor(() => expect(controlAlertQueue).toHaveBeenCalledWith("pause"));
  // Nach dem Anhalten steht dort „Fortsetzen“ und ein Hinweis.
  await userEvent.click(await screen.findByRole("button", { name: /fortsetzen|resume/i }));
  await waitFor(() => expect(controlAlertQueue).toHaveBeenCalledWith("resume"));
  await userEvent.click(screen.getByRole("button", { name: /überspringen|skip/i }));
  await waitFor(() => expect(controlAlertQueue).toHaveBeenCalledWith("skip"));
  await userEvent.click(screen.getByRole("button", { name: /leeren|clear/i }));
  await waitFor(() => expect(controlAlertQueue).toHaveBeenCalledWith("clear"));
});

it("Warteschlange: ein Gateway-Fehler zeigt sich und der Zustand bleibt", async () => {
  controlAlertQueue.mockRejectedValueOnce(new Error("gateway down"));
  renderSection();
  await screen.findByTestId("alert-kind-follow");
  await userEvent.click(screen.getByRole("button", { name: /anhalten|pause/i }));
  await waitFor(() => expect(controlAlertQueue).toHaveBeenCalledTimes(1));
  // Weiterhin „Anhalten“, nicht „Fortsetzen“.
  expect(screen.getByRole("button", { name: /anhalten|pause/i })).toBeInTheDocument();
});

it("Akzentfarbe wählen speichert die Voreinstellung der Art", async () => {
  renderSection();
  const follow = await screen.findByTestId("alert-kind-follow");
  await userEvent.click(within(follow).getByRole("button", { name: /bearbeiten|edit/i }));
  const group = within(follow).getByRole("radiogroup", { name: /akzentfarbe|accent colour/i });
  expect(within(group).getByRole("radio", { name: /wie theme|like theme/i })).toHaveAttribute("aria-checked", "true");
  await userEvent.click(within(group).getByRole("radio", { name: /lila|purple/i }));
  await waitFor(() => expect(settingsRepo.set).toHaveBeenCalledTimes(1));
  const value = settingsRepo.set.mock.calls[0]![1] as Record<string, { accent: string }>;
  expect(value.follow?.accent).toBe("lila");
  expect(within(group).getByRole("radio", { name: /lila|purple/i })).toHaveAttribute("aria-checked", "true");
});

it("eine zu dunkle freie Farbe wird abgelehnt und nicht gespeichert", async () => {
  renderSection();
  const follow = await screen.findByTestId("alert-kind-follow");
  await userEvent.click(within(follow).getByRole("button", { name: /bearbeiten|edit/i }));
  const picker = within(follow).getByLabelText(/eigene farbe|custom colour/i);
  fireEvent.change(picker, { target: { value: "#101010" } });
  expect(await within(follow).findByRole("alert")).toHaveTextContent(/zu dunkel|too dark/i);
  expect(within(follow).getByRole("button", { name: /übernehmen|apply/i })).toBeDisabled();
  expect(settingsRepo.set).not.toHaveBeenCalled();
});

it("eine lesbare freie Farbe wird als Hex gespeichert", async () => {
  renderSection();
  const follow = await screen.findByTestId("alert-kind-follow");
  await userEvent.click(within(follow).getByRole("button", { name: /bearbeiten|edit/i }));
  fireEvent.change(within(follow).getByLabelText(/eigene farbe|custom colour/i), { target: { value: "#ff9966" } });
  await userEvent.click(within(follow).getByRole("button", { name: /übernehmen|apply/i }));
  await waitFor(() => expect(settingsRepo.set).toHaveBeenCalledTimes(1));
  const value = settingsRepo.set.mock.calls[0]![1] as Record<string, { accent: string }>;
  expect(value.follow?.accent).toBe("#ff9966");
});

async function showTemplate(kind: "follow" | "raid", user: ReturnType<typeof userEvent.setup>) {
  const row = await screen.findByTestId(`alert-kind-${kind}`);
  await user.click(within(row).getByRole("button", { name: /bearbeiten|edit/i }));
  return within(row).getByRole("textbox", { name: /text unter dem titel|text below the title/i });
}

it("speichert die Entwürfe mehrerer Alert-Arten beim Verlassen in einem Schreibvorgang", async () => {
  const user = userEvent.setup();
  renderSection();
  const follow = await showTemplate("follow", user);
  await user.clear(follow);
  await user.type(follow, "Neuer Follow");
  const raid = await showTemplate("raid", user);
  await user.clear(raid);
  await user.type(raid, "Neuer Raid");

  expect(isAnyUnsavedDirty("alerts")).toBe(true);
  expect(isAnyUnsavedDirty()).toBe(true);
  await act(async () => { await saveAllUnsaved("Speichern fehlgeschlagen", "alerts"); });
  expect(settingsRepo.set).toHaveBeenCalledExactlyOnceWith("alerts.types", expect.objectContaining({
    follow: expect.objectContaining({ template: "Neuer Follow" }),
    raid: expect.objectContaining({ template: "Neuer Raid", enabled: false }),
  }));
  expect(isAnyUnsavedDirty("alerts")).toBe(false);
});

it("hält Alert-Entwürfe bei einem Speicherfehler und verwirft sie erst auf Wunsch", async () => {
  const user = userEvent.setup();
  renderSection();
  const template = await showTemplate("follow", user);
  const original = (template as HTMLInputElement).value;
  await user.clear(template);
  await user.type(template, "Ein Follow");
  settingsRepo.set.mockRejectedValueOnce(new Error("DB offline"));

  await act(async () => {
    await expect(saveAllUnsaved("Speichern fehlgeschlagen", "alerts")).rejects.toThrow();
  });
  expect(template).toHaveValue("Ein Follow");
  expect(isAnyUnsavedDirty("alerts")).toBe(true);
  act(() => resetAllUnsaved("alerts"));
  expect(template).toHaveValue(original);
  expect(isAnyUnsavedDirty("alerts")).toBe(false);
});

it("wechselt nach dem Speichern im Navigationsdialog auf die gewünschte Seite", async () => {
  const user = userEvent.setup();
  const router = createMemoryRouter([
    {
      path: "/alerts",
      element: (
        <>
          <UnsavedChangesGuard />
          <Link to="/dashboard">Dashboard öffnen</Link>
          <AlertsSection />
        </>
      ),
    },
    { path: "/dashboard", element: <h1>Dashboard</h1> },
  ], { initialEntries: ["/alerts"] });
  render(<LanguageProvider><RouterProvider router={router} /></LanguageProvider>);
  const template = await showTemplate("follow", user);
  await user.clear(template);
  await user.type(template, "Ein Follow");
  await user.click(screen.getByRole("link", { name: "Dashboard öffnen" }));
  const dialog = await screen.findByRole("dialog", { name: /ungespeicherte änderungen|unsaved changes/i });
  await user.click(within(dialog).getByRole("button", { name: /speichern|save/i }));
  expect(await screen.findByRole("heading", { name: "Dashboard" })).toBeVisible();
  expect(settingsRepo.set).toHaveBeenCalledTimes(1);
});

it("behält eine parallel gespeicherte Alert-Einstellung beim Speichern eines Vorlagenentwurfs", async () => {
  const user = userEvent.setup();
  renderSection();
  const template = await showTemplate("follow", user);
  await user.clear(template);
  await user.type(template, "Ein Follow");

  let release!: () => void;
  settingsRepo.set.mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve; }));
  await user.click(within(screen.getByTestId("alert-kind-raid")).getByRole("switch"));
  await waitFor(() => expect(settingsRepo.set).toHaveBeenCalledTimes(1));

  await act(async () => {
    const guardSave = saveAllUnsaved("Speichern fehlgeschlagen", "alerts");
    await Promise.resolve();
    expect(settingsRepo.set).toHaveBeenCalledTimes(1);
    release();
    await guardSave;
  });
  expect(settingsRepo.set).toHaveBeenLastCalledWith("alerts.types", expect.objectContaining({
    follow: expect.objectContaining({ template: "Ein Follow" }),
    raid: expect.objectContaining({ enabled: true }),
  }));
});

it("Testen speichert den getippten Text zuerst und sendet dann", async () => {
  const user = userEvent.setup();
  renderSection();
  const template = await showTemplate("follow", user);
  await user.type(template, "Vielen Dank");
  const follow = screen.getByTestId("alert-kind-follow");
  await user.click(within(follow).getByRole("button", { name: /^testen$|^test$/i }));
  await waitFor(() => expect(sendTestAlert).toHaveBeenCalledTimes(1));
  expect(settingsRepo.set).toHaveBeenCalledExactlyOnceWith("alerts.types", expect.objectContaining({
    follow: expect.objectContaining({ template: "Vielen Dank" }),
  }));
  expect(settingsRepo.set.mock.invocationCallOrder[0]!).toBeLessThan(sendTestAlert.mock.invocationCallOrder[0]!);
  expect(isAnyUnsavedDirty("alerts")).toBe(false);
});

it("Testen sendet nicht, wenn der Text nicht gespeichert werden konnte", async () => {
  const user = userEvent.setup();
  renderSection();
  const template = await showTemplate("follow", user);
  await user.type(template, "Vielen Dank");
  settingsRepo.set.mockRejectedValueOnce(new Error("DB offline"));
  const follow = screen.getByTestId("alert-kind-follow");
  await user.click(within(follow).getByRole("button", { name: /^testen$|^test$/i }));
  await waitFor(() => expect(settingsRepo.set).toHaveBeenCalledTimes(1));
  expect(sendTestAlert).not.toHaveBeenCalled();
  expect(template).toHaveValue("Vielen Dank");
});

it("hat den Abschnitt „Alert-Arten“ als sofort vorhandenes, fokussierbares Sprungziel", async () => {
  settingsRepo.getAll.mockReturnValue(new Promise(() => undefined));
  renderSection();
  const target = document.getElementById("alert-types")!;
  expect(target).toHaveAccessibleName(/alert-arten|alert types/i);
  target.focus();
  expect(target).toHaveFocus();
});
