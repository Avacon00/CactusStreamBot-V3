/**
 * Signalwege (§14): Webview-Wiedergabe (local-preview/monitoring) und
 * OBS-Route über das Audio-Overlay (Route "audio" des Overlay-Gateways).
 *
 * - Webview: Blob + ObjectURL — die CSP erlaubt `media-src blob:`, aber KEINE
 *   data:-URLs für Medien. Autoplay-Blockaden werden ehrlich als error-Outcome
 *   surfaced (kein Vortäuschen von Wiedergabe, §06).
 * - OBS audio is claimed once per job. The overlay reports playback completion
 *   before the next queued job is dispatched.
 * - Monitoring-Flag frisch aus den Settings lesen (audio.monitoringEnabled):
 *   der Monitoring-Weg soll unabhängig von Stream/Recording funktionieren.
 */

import { DEFAULT_AUDIO, type TtsJob } from "@cactus/contracts";
import { settingsRepo } from "@/services/database";
import { gatewayService } from "@/services/gateway";
import { applyLocalAudioOutput } from "@/services/audio-output";
import type { TtsAudioData } from "./queue";

/** Maximale Base64-Länge laut Overlay-Payload-Vertrag (audio.html). */
const OBS_AUDIO_MAX_BASE64 = 16_000_000;

export interface AudioFlags {
  monitoringEnabled: boolean;
  /** Vorschau-Lautstärke 0..1 (audio.previewVolume). */
  previewVolume: number;
  outputDeviceId?: string;
}

/** Liest die Audio-Flags FRISCH (kein Cache — Einstellungen können sich jederzeit ändern). */
export async function readAudioFlags(): Promise<AudioFlags> {
  const all = await settingsRepo.getAll();
  const rawVolume = all["audio.previewVolume"];
  const previewVolume =
    typeof rawVolume === "number" && Number.isFinite(rawVolume) && rawVolume >= 0 && rawVolume <= 1
      ? rawVolume
      : DEFAULT_AUDIO.previewVolume;
  const device = all["audio.outputDeviceId"];
  return {
    monitoringEnabled: all["audio.monitoringEnabled"] === true,
    previewVolume,
    ...(typeof device === "string" && device ? { outputDeviceId: device } : {}),
  };
}

interface WebPlaybackOutcome {
  kind: "ended" | "stopped" | "error";
  error?: string;
}

export interface WebPlayback {
  finished: Promise<WebPlaybackOutcome>;
  stop(): void;
}

/**
 * Abonnement auf das AKTUELLE Webview-Wiedergabe-Element (§14/§15) samt den
 * Audiodaten, die es spielt: null = keine Wiedergabe. Einziger ehrlicher
 * Messpunkt für den audio-visualizer — Pegel stammen aus den real gespielten
 * Daten, nie simuliert. Abonnenten dürfen das Element nur lesen: In WebAudio
 * umgeleitet bleibt es unter WebKitGTK stumm (pub/audio.ts).
 * Hinweis: Web-Speech-Direktwiedergabe (speakLocal) hat KEIN Audio-Element
 * und wird daher nicht gemeldet (dokumentierte Grenze).
 */
export type PlaybackElementListener = (el: HTMLAudioElement | null, audio?: Blob) => void;

const playbackListeners = new Set<PlaybackElementListener>();

export function onWebviewPlayback(cb: PlaybackElementListener): () => void {
  playbackListeners.add(cb);
  return () => {
    playbackListeners.delete(cb);
  };
}

function notifyPlayback(el: HTMLAudioElement | null, audio?: Blob): void {
  for (const cb of playbackListeners) {
    try {
      cb(el, audio);
    } catch (err) {
      console.warn("[tts-routing] playback listener failed", err);
    }
  }
}

/**
 * Spielt Audiodaten im Webview ab. Echte ended/error-Ereignisse — keine
 * simulierte Dauer (§13). `stop()` bricht ab und settled mit "stopped".
 */
export function playInWebview(audio: TtsAudioData, volume: number, outputDeviceId?: string): WebPlayback {
  const url = URL.createObjectURL(audio.blob);
  const el = new Audio(url);
  el.volume = Math.min(1, Math.max(0, volume));

  let settled = false;
  let resolveFn: ((outcome: WebPlaybackOutcome) => void) | null = null;
  const finished = new Promise<WebPlaybackOutcome>((resolve) => {
    resolveFn = resolve;
  });

  const cleanup = (): void => {
    el.removeEventListener("ended", onEnded);
    el.removeEventListener("error", onError);
    URL.revokeObjectURL(url);
    notifyPlayback(null); // Wiedergabe vorbei — Visualizer-Tap ehrlich beenden.
  };
  const settle = (outcome: WebPlaybackOutcome): void => {
    if (settled) return;
    settled = true;
    cleanup();
    resolveFn?.(outcome);
  };
  function onEnded(): void {
    settle({ kind: "ended" });
  }
  function onError(): void {
    settle({ kind: "error", error: "audio playback failed (decode or device error)" });
  }

  el.addEventListener("ended", onEnded);
  el.addEventListener("error", onError);
  void applyLocalAudioOutput(el, outputDeviceId).then(() => {
    if (settled) return;
    notifyPlayback(el, audio.blob);
    return el.play();
  }).catch((err: unknown) => {
    settle({
      kind: "error",
      error: err instanceof Error ? `play() failed: ${err.message}` : "play() failed",
    });
  });

  return {
    finished,
    stop() {
      el.pause();
      settle({ kind: "stopped" });
    },
  };
}

/** Overlay-Label: wer es angefordert hat (sonst die Quelle). textContent-safe im Overlay. */
function obsLabel(job: TtsJob): string {
  return job.requestedBy?.displayName ?? job.source;
}

/**
 * Veröffentlicht Audio auf der OBS-Route (Gateway-Route "audio").
 * Wirft bei oversized/leeren Daten VOR dem Publish — das Overlay würde sie
 * ohnehin verwerfen, und ein stiller Drop wäre kein ehrlicher Zustand (§06).
 */
export async function playObsAudio(job: TtsJob, audio: TtsAudioData, signal: AbortSignal): Promise<void> {
  if (audio.base64 === "") {
    throw new Error("no audio data to publish");
  }
  if (audio.base64.length > OBS_AUDIO_MAX_BASE64) {
    throw new Error(
      `audio too large for the OBS overlay (${audio.base64.length} > ${OBS_AUDIO_MAX_BASE64} base64 chars)`,
    );
  }
  signal.throwIfAborted();
  let finished = false;
  try {
    await gatewayService.publish("audio", {
      action: "play",
      jobId: job.jobId,
      label: obsLabel(job),
      mime: audio.mime,
      wavBase64: audio.base64,
    });
    while (!signal.aborted) {
      const status = await gatewayService.audioStatus();
      if (status.jobId !== job.jobId) throw new Error("OBS audio job is no longer current");
      if (status.state === "done") {
        finished = true;
        return;
      }
      if (status.state === "failed" || status.state === "stopped") {
        throw new Error(status.reason ?? "OBS audio stopped");
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 350));
    }
    signal.throwIfAborted();
  } finally {
    if (!finished) {
      await gatewayService.publish("audio", { action: "stop", jobId: job.jobId }).catch(() => undefined);
    }
  }
}
