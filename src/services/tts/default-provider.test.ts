// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll: vi.fn(async () => ({})), set: vi.fn(), setMany: vi.fn() } }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const defaultProvider = async (userAgent: string): Promise<string> => {
  vi.resetModules();
  vi.stubGlobal("navigator", { userAgent });
  const { ttsService } = await import("./index");
  return ttsService.getSettings().provider;
};

// Die Systemstimme ist eSpeak: unter Windows nicht vorhanden, dort wäre die Voreinstellung stumm.
it("starts with the WebView voices on Windows and with eSpeak elsewhere", async () => {
  expect(await defaultProvider("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/158")).toBe("webspeech");
  expect(await defaultProvider("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605")).toBe("system");
});

// Aktionen geben keinen Ausgabeweg an. Die OBS-Quelle braucht Audiodaten, die WebSpeech nicht liefert.
it("lets WebSpeech talk locally when no route is asked for", async () => {
  vi.resetModules();
  vi.stubGlobal("navigator", { userAgent: "Windows" });
  vi.stubGlobal("speechSynthesis", { speak: vi.fn(), cancel: vi.fn(), getVoices: () => [] });
  vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(readonly text: string) {} });
  const { ttsService } = await import("./index");
  await ttsService.saveSettings({ ...ttsService.getSettings(), enabled: true });
  expect(ttsService.enqueue({ text: "Hallo", source: "action" })?.route).toBe("local-preview");
});
