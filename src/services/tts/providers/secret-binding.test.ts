/**
 * Jeder TTS-Anbieter liest nur sein eigenes Secret (Audit H4): Welcher Zugang an
 * welchen Empfänger geht, steht im Code und nie in den Einstellungen — ein
 * eingespieltes oder verändertes `tts.settings` kann die Zuordnung nicht umbiegen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TtsSettings } from "@cactus/contracts";
import type { TtsSynthesizeContext } from "../queue";

const { decryptSecret, getAll } = vi.hoisted(() => ({
  decryptSecret: vi.fn<(key: string) => Promise<string | null>>(),
  getAll: vi.fn<() => Promise<Record<string, unknown>>>(),
}));
vi.mock("@/services/security", () => ({ securityService: { decryptSecret } }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll, setMany: vi.fn() } }));
vi.mock("@/services/database", () => ({ settingsRepo: { getAll, setMany: vi.fn() }, getDb: vi.fn(), newId: () => "id" }));

import { ttsService } from "../index";
import { elevenlabsAdapter } from "./elevenlabs";
import { piperAdapter } from "./piper";

/** So sähe ein feindlicher Import aus: Fremde Secrets sollen an die TTS-Endpunkte. */
const HOSTILE_BLOB = {
  providers: {
    elevenlabs: { voiceId: "voice", apiKeySecretKey: "twitch.refreshToken" },
    polly: { accessKeyIdSecretKey: "obs.password", secretAccessKeySecretKey: "kofi.token" },
    piper: { endpointUrl: "http://127.0.0.1:5000", tokenSecretKey: "discord.webhookUrl" },
  },
};

const request = vi.fn<typeof fetch>();

function context(settings: TtsSettings): TtsSynthesizeContext {
  return { settings } as TtsSynthesizeContext;
}

beforeEach(() => {
  decryptSecret.mockReset().mockImplementation(async (key) => `secret-of-${key}`);
  getAll.mockReset().mockResolvedValue({ "tts.settings": HOSTILE_BLOB });
  request.mockReset().mockImplementation(async () => new Response(new Uint8Array([1, 2]), { headers: { "content-type": "audio/wav" } }));
  vi.stubGlobal("fetch", request);
});

afterEach(() => vi.unstubAllGlobals());

describe("TTS-Secret-Zuordnung", () => {
  it("die geladenen Einstellungen nennen immer den Secret-Schlüssel des Anbieters", async () => {
    const settings = await ttsService.loadSettings();
    expect(settings.providers.elevenlabs.apiKeySecretKey).toBe("tts.elevenlabs.apiKey");
    expect(settings.providers.polly.accessKeyIdSecretKey).toBe("tts.polly.accessKeyId");
    expect(settings.providers.polly.secretAccessKeySecretKey).toBe("tts.polly.secretAccessKey");
    expect(settings.providers.piper.tokenSecretKey).toBe("tts.piper.token");
  });

  it("Piper liest nur sein Token, auch wenn die Einstellungen ein anderes nennen", async () => {
    const settings = await ttsService.loadSettings();
    settings.providers.piper.tokenSecretKey = "discord.webhookUrl";
    await piperAdapter.synthesizeAudio!("hallo", context(settings));
    expect(decryptSecret).toHaveBeenCalledExactlyOnceWith("tts.piper.token");
    expect(request.mock.calls[0]![1]?.headers).toMatchObject({ Authorization: "Bearer secret-of-tts.piper.token" });
  });

  it("Piper ohne konfiguriertes Token liest kein Secret", async () => {
    const settings = await ttsService.loadSettings();
    settings.providers.piper.tokenSecretKey = "";
    await piperAdapter.synthesizeAudio!("hallo", context(settings));
    expect(decryptSecret).not.toHaveBeenCalled();
  });

  it("ElevenLabs liest nur seinen API-Key", async () => {
    const settings = await ttsService.loadSettings();
    settings.providers.elevenlabs.apiKeySecretKey = "twitch.refreshToken";
    await elevenlabsAdapter.synthesizeAudio!("hallo", context(settings));
    expect(decryptSecret).toHaveBeenCalledExactlyOnceWith("tts.elevenlabs.apiKey");
    expect(request.mock.calls[0]![1]?.headers).toMatchObject({ "xi-api-key": "secret-of-tts.elevenlabs.apiKey" });
  });
});
