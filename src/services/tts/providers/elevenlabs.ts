/**
 * Provider "elevenlabs" (§13/§23): Cloud-Synthese per REST-API.
 *
 * - API-Key liegt als registriertes Secret (§10): entschlüsselt wird pro
 *   Anfrage über securityService — der Key erscheint NIE in URLs, Logs oder
 *   Fehlermeldungen (Fehler tragen nur HTTP-Status + abgeschnittenen Body).
 * - Antwortformat pcm_24000 (24 kHz, 16-bit mono) → lokal in WAV gekapselt,
 *   damit Blob-Wiedergabe UND OBS-Overlay dieselben Daten nutzen können.
 * - Fehlende VoiceId/fehlender Key = ehrlicher Fehler, keine eingebauten
 *   Fremd-Standards (keine hartkodierte Stimme).
 * - CSP: connect-src https: erlaubt den Aufruf ✓.
 */

import { TTS_PROVIDER_SECRETS } from "@cactus/contracts";
import { securityService } from "@/services/security";
import type { TtsProviderAdapter } from "../queue";
import { encodeWavMono16, wavAudioData } from "./local";

/** API-Antwortformat: PCM 24 kHz mono, 16-bit — WAV-Kapselung unten. */
const PCM_SAMPLE_RATE = 24000;
const DEFAULT_MODEL = "eleven_multilingual_v2";

export const elevenlabsAdapter: TtsProviderAdapter = {
  id: "elevenlabs",

  async synthesizeAudio(text, ctx) {
    const s = ctx.settings.providers.elevenlabs;
    const voiceId = (ctx.voiceIdOverride ?? s.voiceId ?? "").trim();
    if (voiceId === "") {
      throw new Error("ElevenLabs: no voice ID configured");
    }
    const apiKey = await securityService.decryptSecret(TTS_PROVIDER_SECRETS.elevenlabsApiKey);
    if (apiKey === null || apiKey === "") {
      throw new Error("ElevenLabs: no API key stored (Settings → TTS)");
    }
    const model = (s.model ?? "").trim() || DEFAULT_MODEL;

    const res = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=pcm_24000`,
      {
        method: "POST",
        signal: ctx.signal,
        headers: { "xi-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ text, model_id: model }),
      },
    );
    if (!res.ok) {
      // Body-Auszug ohne Geheimnisse; der Key steht nur im Header.
      const detail = (await res.text().catch(() => "")).slice(0, 200);
      throw new Error(`ElevenLabs HTTP ${res.status}: ${detail}`);
    }
    const pcm = new Uint8Array(await res.arrayBuffer());
    if (pcm.length === 0) {
      throw new Error("ElevenLabs returned no audio data");
    }
    return wavAudioData(encodeWavMono16(pcm, PCM_SAMPLE_RATE));
  },
};
