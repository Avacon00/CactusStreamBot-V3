/**
 * Provider "system" (§13): natives espeak/espeak-ng über die Rust-IPC.
 * Produziert echtes WAV → alle drei Signalwege verfügbar (Webview UND OBS).
 * Stimme/Rate/Pitch/Volume kommen aus settings.providers.system; die
 * Rust-Seite validiert die Grenzen (rate 80–450, pitch ≤ 99, volume ≤ 200)
 * und lehnt Ausreißer ehrlich ab — hier wird nichts still zurechtgebogen.
 */

import type { TtsProviderAdapter } from "../queue";
import { base64ToBytes, synthesizeLocal } from "./local";

export const systemAdapter: TtsProviderAdapter = {
  id: "system",

  async synthesizeAudio(text, ctx) {
    const s = ctx.settings.providers.system;
    const res = await synthesizeLocal({
      text,
      ...(s.voiceName !== undefined && s.voiceName !== "" ? { voice: s.voiceName } : {}),
      ...(s.rate !== undefined ? { rate: s.rate } : {}),
      ...(s.pitch !== undefined ? { pitch: s.pitch } : {}),
      ...(s.volume !== undefined ? { volume: s.volume } : {}),
    });
    // DTO ist in synthesizeLocal geprüft (wavBase64 nicht-leer garantiert).
    return {
      blob: new Blob([base64ToBytes(res.wavBase64)], { type: "audio/wav" }),
      base64: res.wavBase64,
      mime: "audio/wav",
      ...(res.durationMs !== undefined ? { durationMs: res.durationMs } : {}),
    };
  },
};
