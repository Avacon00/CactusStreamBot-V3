// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { DEFAULT_ALERT_TYPE_CONFIG, type AlertVariantConfig } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { readObsSourceSize } from "@/services/obs/overlay-status";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useOverlayStore } from "@/stores/useOverlayStore";
import { AlertLayoutPicker } from "./alert-layout-picker";

vi.mock("@/services/obs/overlay-status", () => ({ readObsSourceSize: vi.fn() }));

const IMAGE = "/data/media/1f8fad5b-d9cb-469f-a165-70867728950e.gif";
const URL_ALERTS = "http://127.0.0.1:18455/overlay/alerts?token=tok&theme=cactus-glass&duration=5000";

function seed(paired: boolean): void {
  useOverlayStore.setState({
    gateway: { running: true, baseUrl: "http://127.0.0.1:18455", instanceId: "inst" },
    pairings: paired
      ? [{ instanceId: "inst", overlayId: "ov", route: "alerts", token: "tok", url: URL_ALERTS, storedAtMs: 1 }]
      : [],
  });
}

function show(value: Partial<AlertVariantConfig>, hasMedia: boolean, onChange = vi.fn()) {
  render(
    <MemoryRouter>
      <LanguageProvider>
        <AlertLayoutPicker
          kind="sub" tier="2000" hasMedia={hasMedia} busy={false} onChange={onChange}
          value={{ ...DEFAULT_ALERT_TYPE_CONFIG, ...value }}
        />
      </LanguageProvider>
    </MemoryRouter>,
  );
  return onChange;
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  useConnectionStore.setState((s) => ({ obs: { ...s.obs, state: "disconnected" } }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const frames = (): HTMLIFrameElement[] => [...document.querySelectorAll("iframe")];

it("zeigt jede Darstellung mit der echten Vorschauseite, stumm und im Aussehen der OBS-Quelle", () => {
  seed(true);
  show({ imagePath: IMAGE, layout: "media-text", template: "Danke {user} (Stufe {tier})" }, true);
  expect(frames()).toHaveLength(3);
  const url = new URL(frames()[0]!.src);
  expect(url.pathname).toBe("/preview/alerts");
  expect(url.hash).toBe("#rehearsal");
  expect(Object.fromEntries(url.searchParams)).toEqual({ theme: "cactus-glass", sound: "off", token: "tok" });

  const sent = frames().map((frame) => {
    const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => undefined);
    fireEvent.load(frame);
    expect(post.mock.calls[0]![1]).toBe("http://127.0.0.1:18455");
    return (post.mock.calls[0]![0] as { type: string; payload: { preview: Record<string, unknown> } }).payload.preview;
  });
  expect(sent.map((entry) => entry.layout)).toEqual([undefined, "media-text", "media-only"]);
  expect(sent[0]).toMatchObject({ title: "Neues Abo", message: "Danke CactusViewer (Stufe 2)", imageFile: "1f8fad5b-d9cb-469f-a165-70867728950e.gif" });
  expect(sent[2]).toMatchObject({ title: "", message: "" });
  expect(screen.getByRole("radio", { name: "Datei + Text" })).toBeChecked();
});

it("ein Klick auf die Vorschau wählt die Darstellung", async () => {
  seed(true);
  const onChange = show({ imagePath: IMAGE }, true);
  await userEvent.click(screen.getByRole("radio", { name: "Nur Datei" }));
  expect(onChange).toHaveBeenCalledWith("media-only");
});

it("ohne eigene Datei zeigt nur die Karte eine Vorschau", () => {
  seed(true);
  show({}, false);
  expect(frames()).toHaveLength(1);
  expect(screen.getByRole("radio", { name: "Datei + Text" })).toBeDisabled();
  expect(screen.getAllByText("Braucht Bild, GIF oder Video")).toHaveLength(2);
});

it("nennt die Größe der OBS-Quelle und nutzt sie für die Vorschau", async () => {
  seed(true);
  useConnectionStore.setState((s) => ({ obs: { ...s.obs, state: "connected" } }));
  vi.mocked(readObsSourceSize).mockResolvedValue({ width: 800, height: 600 });
  show({ imagePath: IMAGE }, true);
  await screen.findByText("Vorschau in der Größe deiner OBS-Quelle: 800 × 600 px.");
  await waitFor(() => expect(frames()[0]!.style.height).toBe("600px"));
  expect(readObsSourceSize).toHaveBeenCalledWith("alerts", URL_ALERTS);
});

it("ohne Kopplung erklärt sie, was fehlt, und die Auswahl bleibt nutzbar", async () => {
  seed(false);
  const onChange = show({ imagePath: IMAGE }, true);
  expect(frames()).toHaveLength(0);
  expect(screen.getByRole("link", { name: "Zur Alerts-Quelle" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("radio", { name: "Datei + Text" }));
  expect(onChange).toHaveBeenCalledWith("media-text");
});
