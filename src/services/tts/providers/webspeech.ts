/**
 * Provider "webspeech" (§13): Web Speech API des Webviews.
 *
 * - EHRLICHE GRENZE: speechSynthesis produziert keine übertragbaren Audiodaten.
 *   Die OBS-Route ist damit nicht bedienbar — der Adapter wirft eine klare
 *   Meldung, statt Stille/Standbilder als Erfolg auszugeben (§06/§14).
 *   Alternative für OBS: espeak (system), ElevenLabs oder Piper.
 * - speakLocal liefert echte onend/onerror-Ereignisse (keine simulierte
 *   Dauer). "interrupted"/"canceled" nach eigenem stop() sind ERWARTET und
 *   resolven — der Abbruchwunsch kommt über die Queue als "aborted" an.
 * - Hinweis: dieser Adapter ist eine Ergänzung zur §4.9-Service-Map
 *   (Vertrags-Provider ohne Audio-Pfad) und im Standbericht dokumentiert.
 */

import type { TtsLocalSpeech, TtsProviderAdapter } from "../queue";

export const webspeechAdapter: TtsProviderAdapter = {
  id: "webspeech",

  async synthesizeAudio() {
    throw new Error(
      "webspeech cannot produce transferable audio — use the OBS route with espeak, ElevenLabs or Piper (§14)",
    );
  },

  speakLocal(text): TtsLocalSpeech {
    if (typeof window === "undefined" || !window.speechSynthesis) {
      throw new Error("speechSynthesis is not available in this webview");
    }
    const synth = window.speechSynthesis;
    const utterance = new SpeechSynthesisUtterance(text);

    let settled = false;
    let resolveFn: (() => void) | null = null;
    let rejectFn: ((err: Error) => void) | null = null;
    const finished = new Promise<void>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    const settleOk = (): void => {
      if (settled) return;
      settled = true;
      resolveFn?.();
    };
    const settleErr = (err: Error): void => {
      if (settled) return;
      settled = true;
      rejectFn?.(err);
    };

    utterance.onend = () => settleOk();
    utterance.onerror = (event) => {
      // Eigener stop() äußert sich als interrupted/canceled — erwarteter Abbruch.
      if (event.error === "interrupted" || event.error === "canceled") {
        settleOk();
        return;
      }
      settleErr(new Error(`speechSynthesis error: ${event.error}`));
    };
    synth.speak(utterance);

    return {
      finished,
      stop() {
        synth.cancel();
        settleOk();
      },
    };
  },
};
