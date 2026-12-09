// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_APPEARANCE, DEFAULT_AUDIO, type TtsJob } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useSettingsStore } from "@/stores/useSettingsStore";

const { obsClient, ttsService } = vi.hoisted(() => ({
  obsClient: { isConnected: vi.fn(), request: vi.fn() },
  ttsService: {
    enqueue: vi.fn(),
    getSettings: vi.fn(),
    listEngines: vi.fn(),
    subscribe: vi.fn(),
    cancel: vi.fn(),
  },
}));

vi.mock("@/services/obs/client", () => ({ obsClient }));
vi.mock("@/services/tts", () => ({ ttsService }));

import { AudioSection } from "./audio-section";
import { obsMonitoringService } from "@/services/obs/monitoring";

const job: TtsJob = {
  jobId: "sound-test",
  text: "Cactus",
  state: "queued",
  source: "preview",
  providerId: "system",
  route: "obs-source",
  queuedAtMs: 0,
};
type Listener = (snapshot: { jobs: TtsJob[]; activeJobId: string | null }) => void;
let listener: Listener | undefined;

function show() {
  render(<LanguageProvider><AudioSection /></LanguageProvider>);
}

beforeEach(() => {
  vi.resetAllMocks();
  listener = undefined;
  obsMonitoringService.forget();
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  const settings = { appearance: DEFAULT_APPEARANCE, audio: DEFAULT_AUDIO, dashboard: { layout: [] } };
  useSettingsStore.setState({ settings, draft: settings, error: null, isDirty: false, loading: false });
  obsClient.isConnected.mockReturnValue(true);
  obsClient.request.mockResolvedValue({ inputs: [{ inputName: "Cactus", inputKind: "browser_source" }] });
  ttsService.getSettings.mockReturnValue({ enabled: true, provider: "system" });
  ttsService.listEngines.mockResolvedValue([{ id: "espeak-ng", available: true }]);
  ttsService.enqueue.mockImplementation(({ route }) => ({ ...job, route }));
  ttsService.subscribe.mockImplementation((accept: Listener) => {
    listener = accept;
    return () => { listener = undefined; };
  });
});

afterEach(cleanup);

it("proves OBS playback only after the source completes the job and leaves the saved route off", async () => {
  const save = vi.spyOn(useSettingsStore.getState(), "save");
  try {
    show();
    await userEvent.click(screen.getByRole("button", { name: "OBS-Ausgabe prüfen" }));
    expect(obsClient.request).toHaveBeenCalledWith("GetInputList");
    expect(ttsService.enqueue).toHaveBeenCalledWith(expect.objectContaining({ route: "obs-source", source: "preview" }));
    expect(screen.queryByText(/Browserquelle hat die Wiedergabe bestätigt/)).not.toBeInTheDocument();

    act(() => listener?.({ jobs: [{ ...job, jobId: "another-job", state: "done" }], activeJobId: job.jobId }));
    expect(screen.queryByText(/Browserquelle hat die Wiedergabe bestätigt/)).not.toBeInTheDocument();
    act(() => listener?.({ jobs: [{ ...job, state: "done" }], activeJobId: null }));

    expect(screen.getByText(/Browserquelle hat die Wiedergabe bestätigt/)).toBeVisible();
    expect(save).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().settings?.audio.obsRoutingEnabled).toBe(false);
  } finally {
    save.mockRestore();
  }
});

it("keeps the local speech check local with OBS routing enabled", async () => {
  const settings = useSettingsStore.getState().settings!;
  const routed = { ...settings, audio: { ...settings.audio, obsRoutingEnabled: true } };
  useSettingsStore.setState({ settings: routed, draft: routed });
  show();
  await userEvent.click(screen.getByRole("button", { name: "Lokal vorlesen" }));
  expect(ttsService.enqueue).toHaveBeenCalledWith(expect.objectContaining({ route: "local-preview", source: "preview" }));
  expect(obsClient.request).not.toHaveBeenCalled();
});

it("reports disconnected OBS before publishing audio", async () => {
  obsClient.isConnected.mockReturnValue(false);
  show();
  await userEvent.click(screen.getByRole("button", { name: "OBS-Ausgabe prüfen" }));
  expect(screen.getByRole("alert")).toHaveTextContent(/OBS ist nicht verbunden/);
  expect(ttsService.enqueue).not.toHaveBeenCalled();
});

it("reports a missing Cactus browser source before publishing audio", async () => {
  obsClient.request.mockResolvedValue({ inputs: [{ inputName: "Cactus", inputKind: "image_source" }] });
  show();
  await userEvent.click(screen.getByRole("button", { name: "OBS-Ausgabe prüfen" }));
  expect(screen.getByRole("alert")).toHaveTextContent(/Browserquelle „Cactus“ fehlt/);
  expect(ttsService.enqueue).not.toHaveBeenCalled();
});

it("reports a missing system voice engine before queueing the local speech check", async () => {
  ttsService.listEngines.mockResolvedValue([{ id: "espeak-ng", available: false }]);
  show();
  await userEvent.click(screen.getByRole("button", { name: "Lokal vorlesen" }));
  expect(screen.getByRole("alert")).toHaveTextContent(/Keine Sprach-Engine gefunden/);
  expect(ttsService.enqueue).not.toHaveBeenCalled();
});

it("reads OBS monitoring without modifying the source", async () => {
  obsClient.request.mockResolvedValueOnce({ monitorType: "OBS_MONITORING_TYPE_NONE" });
  show();
  await userEvent.click(screen.getByRole("button", { name: "OBS-Monitoring abfragen" }));
  expect(obsClient.request).toHaveBeenCalledExactlyOnceWith("GetInputAudioMonitorType", { inputName: "Cactus" });
  expect(await screen.findByText("OBS-Monitoring: aus — von OBS gelesen")).toBeVisible();
});

it("shows a failed gateway playback as unconfirmed and lets the user retry", async () => {
  show();
  await userEvent.click(screen.getByRole("button", { name: "OBS-Ausgabe prüfen" }));

  act(() => listener?.({ jobs: [{ ...job, state: "failed" }], activeJobId: null }));

  expect(screen.getByRole("alert")).toHaveTextContent("Der OBS-Test wurde nicht bestätigt.");
  expect(screen.getByRole("button", { name: "OBS-Ausgabe prüfen" })).toBeEnabled();
});
