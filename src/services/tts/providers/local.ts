/**
 * Lokaler espeak-Pfad (§14): IPC-Bridge zu den Rust-Commands tts_synthesize /
 * tts_cancel / tts_list_engines + Audio-Konvertierungshelfer.
 *
 * - Rust liefert WAV als Base64 mit korrigierten RIFF/data-Längen, damit
 *   HTMLAudio endliche Dauer + ended-Events liefert (Vertrag LocalTtsResult).
 * - Abbruch-Marke "job-cancelled" (Rust CANCEL_MESSAGE) bleibt als Marker
 *   erhalten — der Service mappt sie auf "aborted" statt "failed" (§13).
 * - openPoint: die Rust-JobId ist erst IM Synthese-Ergebnis bekannt; ein
 *   laufender espeak-Prozess kann daher nicht mittendrin per tts_cancel
 *   gestoppt werden (Cancel verwirft das Ergebnis, sobald es eintrifft).
 * - CSP media-src erlaubt blob: (keine data:-URLs) — Konsum über Blob+ObjectURL.
 */

import type { LocalTtsRequest, LocalTtsResult, LocalTtsVoiceInfo, TtsEngineInfo } from "@cactus/contracts";
import { ipc } from "@/services/ipc";
import type { TtsAudioData } from "../queue";

/** Fehlermarke aus Rust (tts_synthesize/tts_cancel) → Zustand "aborted". */
export const TTS_CANCELLED_MARKER = "job-cancelled";

/** Synthese über espeak/espeak-ng (Rust-Prozess, WAV-Base64 zurück). */
export async function synthesizeLocal(req: LocalTtsRequest): Promise<LocalTtsResult> {
  const raw = await ipc<unknown>("tts_synthesize", {
    text: req.text,
    // Optionale Felder nur senden, wenn gesetzt — Rust validiert Grenzen
    // (rate 80–450, pitch ≤ 99, volume ≤ 200) und lehnt ehrlich ab.
    ...(req.voice !== undefined ? { voice: req.voice } : {}),
    ...(req.rate !== undefined ? { rate: req.rate } : {}),
    ...(req.pitch !== undefined ? { pitch: req.pitch } : {}),
    ...(req.volume !== undefined ? { volume: req.volume } : {}),
  });
  if (typeof raw !== "object" || raw === null) {
    throw new Error("tts_synthesize returned no result object");
  }
  const value = raw as Record<string, unknown>;
  if (typeof value.jobId !== "string" || value.jobId === "") {
    throw new Error('tts_synthesize result: "jobId" is missing');
  }
  if (typeof value.wavBase64 !== "string" || value.wavBase64 === "") {
    throw new Error("local TTS returned no audio data");
  }
  return {
    jobId: value.jobId,
    wavBase64: value.wavBase64,
    ...(typeof value.durationMs === "number" && Number.isFinite(value.durationMs)
      ? { durationMs: value.durationMs }
      : {}),
  };
}

/** Verfügbare lokale Engines (espeak-ng/espeak) — DTO-geprüft. */
export async function listLocalEngines(): Promise<TtsEngineInfo[]> {
  const raw = await ipc<unknown>("tts_list_engines");
  if (!Array.isArray(raw)) {
    throw new Error("tts_list_engines returned no list");
  }
  return raw.map((entry) => {
    if (typeof entry !== "object" || entry === null) {
      throw new Error("tts_list_engines: entry is not an object");
    }
    const v = entry as Record<string, unknown>;
    if (v.id !== "espeak-ng" && v.id !== "espeak") {
      throw new Error(`tts_list_engines: unknown engine id "${String(v.id)}"`);
    }
    return {
      id: v.id,
      available: v.available === true,
      ...(typeof v.path === "string" ? { path: v.path } : {}),
      ...(typeof v.version === "string" ? { version: v.version } : {}),
    } satisfies TtsEngineInfo;
  });
}

/** Erkannte System-Stimmen der lokalen eSpeak-Engine — DTO-geprüft. */
export async function listLocalVoices(): Promise<LocalTtsVoiceInfo[]> {
  const raw = await ipc<unknown>("tts_list_voices");
  if (!Array.isArray(raw)) {
    throw new Error("tts_list_voices returned no list");
  }
  const out: LocalTtsVoiceInfo[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) {
      throw new Error("tts_list_voices: entry is not an object");
    }
    const v = entry as Record<string, unknown>;
    if (v.engine !== "espeak-ng" && v.engine !== "espeak") {
      throw new Error(`tts_list_voices: unknown engine "${String(v.engine)}"`);
    }
    if (typeof v.id !== "string" || v.id === "" || typeof v.name !== "string" || typeof v.language !== "string") {
      throw new Error("tts_list_voices: voice entry missing required fields");
    }
    out.push({
      id: v.id,
      name: v.name,
      language: v.language,
      ...(typeof v.gender === "string" && v.gender !== "" ? { gender: v.gender } : {}),
      engine: v.engine,
    });
  }
  return out;
}

// --------------------------------------------------------------- Konvertierung

/** Base64 → Bytes (für Blob-Erzeugung aus Rust-WAV). */
export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Bytes → Base64 in Chunks (String.fromCharCode hat Argument-Limits). */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return btoa(binary);
}

/**
 * PCM (16-bit mono, little-endian) → WAV mit 44-Byte-RIFF-Header.
 * Längen in den Headern stimmen exakt — damit HTMLAudio endliche Dauer
 * und echte ended-Events liefert (§14, gleiche Garantie wie Rust).
 */
export function encodeWavMono16(pcm: Uint8Array, sampleRate: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44 + pcm.length);
  const view = new DataView(out.buffer);
  const writeTag = (offset: number, tag: string): void => {
    for (let i = 0; i < tag.length; i += 1) {
      out[offset + i] = tag.charCodeAt(i);
    }
  };
  writeTag(0, "RIFF");
  view.setUint32(4, 36 + pcm.length, true);
  writeTag(8, "WAVE");
  writeTag(12, "fmt ");
  view.setUint32(16, 16, true); // fmt-Chunk-Größe
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte-Rate (SampleRate × Channels × BitsPerSample/8)
  view.setUint16(32, 2, true); // Block-Align (Channels × BitsPerSample/8)
  view.setUint16(34, 16, true); // Bits pro Sample
  writeTag(36, "data");
  view.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

/** WAV-Bytes → TtsAudioData (Blob für Webview, Base64 für OBS-Overlay). */
export function wavAudioData(wavBytes: Uint8Array<ArrayBuffer>, durationMs?: number): TtsAudioData {
  return {
    blob: new Blob([wavBytes], { type: "audio/wav" }),
    base64: bytesToBase64(wavBytes),
    mime: "audio/wav",
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}
