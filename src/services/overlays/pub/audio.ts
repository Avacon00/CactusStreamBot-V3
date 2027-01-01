/**
 * Audio-Publisher (§14/§15): audio-visualizer.
 *
 * Ehrliche Quelle: die Audiodaten, die die Webview-Route GERADE abspielt
 * (onWebviewPlayback aus services/tts/routing.ts), gemessen an der aktuellen
 * Abspielposition des Elements. KEIN erfundenes Spektrum, keine
 * Mikrofon-Aufnahme. Gemessen wird RMS im Zeitbereich; für die Anzeige wird der
 * Messwert linear normalisiert (×2.5, geklemmt auf 0..1) — sonst wäre der
 * Ausschlag bei Sprache kaum sichtbar. Ohne Wiedergabe wird einmal level 0
 * publiziert (ehrlicher Ruhezustand), danach nichts mehr.
 *
 * Wichtige Randbedingungen:
 * - Die Messung fasst das Wiedergabe-Element NIE an. createMediaElementSource
 *   würde dessen Ausgang übernehmen; WebKitGTK spielt das Element dann in rund
 *   100 ms ohne Ton „zu Ende“ (Befund 27.11.2026: lokale Sprachausgabe stumm,
 *   sobald die Route gekoppelt war). Deshalb wird eine Kopie der Daten mit
 *   einem OfflineAudioContext dekodiert, der selbst nichts ausgibt.
 * - Lassen sich die Daten nicht dekodieren, bleibt der Visualizer dunkel; er
 *   ist Deko und nie ein Risiko für TTS/Monitoring (§06).
 * - Web-Speech-Direktwiedergabe (speakLocal) hat kein Audio-Element →
 *   dokumentierte Messgrenze (routing.ts).
 * - Soundboard-Wiedergabe läuft derzeit NICHT über routing.playInWebview →
 *   ebenfalls Messgrenze (offener Punkt: Soundboard anbinden).
 */

import { onWebviewPlayback } from "@/services/tts/routing";

import type { OverlayPublisher, PublisherContext } from "../types";

const ROUTE = "audio-visualizer" as const;
const LEVEL_INTERVAL_MS = 150; // ≈ 6–7 Hz — flüssig, aber kein Publish-Sturm
const WINDOW_SAMPLES = 2048;
const DECODE_SAMPLE_RATE = 44100;
const DISPLAY_GAIN = 2.5; // Anzeige-Normalisierung des gemessenen RMS-Werts

/** RMS des Fensters ab der Abspielposition, für die Anzeige normalisiert. */
function levelAt(samples: Float32Array, sampleRate: number, seconds: number): number {
  const start = Math.min(samples.length, Math.max(0, Math.floor(seconds * sampleRate)));
  const end = Math.min(samples.length, start + WINDOW_SAMPLES);
  let sum = 0;
  for (let i = start; i < end; i += 1) {
    const v = samples[i] ?? 0;
    sum += v * v;
  }
  const rms = end > start ? Math.sqrt(sum / (end - start)) : 0;
  return Math.min(1, rms * DISPLAY_GAIN);
}

function createVisualizerPublisher(): OverlayPublisher {
  let ctx: PublisherContext | null = null;
  let unsubscribe: (() => void) | null = null;

  let levelTimer: ReturnType<typeof setInterval> | null = null;
  let warned = false;
  let playback: HTMLAudioElement | null = null;

  function publishLevel(level: number): void {
    if (ctx !== null && ctx.isPaired(ROUTE)) {
      ctx.publish(ROUTE, { label: "", level });
    }
  }

  function stopMeasuring(): boolean {
    if (levelTimer === null) return false;
    clearInterval(levelTimer);
    levelTimer = null;
    return true;
  }

  async function measure(el: HTMLAudioElement, audio: Blob): Promise<void> {
    if (ctx === null || !ctx.isPaired(ROUTE)) return; // niemand schaut zu → kein Overhead
    try {
      const decoder = new OfflineAudioContext(1, 1, DECODE_SAMPLE_RATE);
      const decoded = await decoder.decodeAudioData(await audio.arrayBuffer());
      if (el !== playback) return; // inzwischen beendet oder abgelöst
      const samples = decoded.getChannelData(0);
      warned = false;
      stopMeasuring();
      levelTimer = setInterval(() => publishLevel(levelAt(samples, decoded.sampleRate, el.currentTime)), LEVEL_INTERVAL_MS);
    } catch (err) {
      if (el !== playback || warned) return;
      warned = true;
      console.warn("%s", `[overlays] pub:${ROUTE}: audio level unavailable:`, err instanceof Error ? err.message : String(err));
    }
  }

  return {
    id: `pub:${ROUTE}`,
    start(c) {
      ctx = c;
      if (unsubscribe !== null) return;
      unsubscribe = onWebviewPlayback((el, audio) => {
        playback = el;
        const wasMeasuring = stopMeasuring();
        if (el !== null && audio !== undefined) void measure(el, audio);
        else if (wasMeasuring) publishLevel(0); // ehrlicher Ruhezustand, einmal
      });
    },
    stop() {
      playback = null;
      if (unsubscribe !== null) unsubscribe();
      unsubscribe = null;
      stopMeasuring();
      ctx = null;
      warned = false;
    },
  };
}

export const publishers: OverlayPublisher[] = [createVisualizerPublisher()];
