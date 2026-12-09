/**
 * Provider "polly" (§13): EHRLICHE GRENZE der Desktop-Edition.
 *
 * AWS-SigV4-Signierung ist im Browser/Webview nicht sicher umsetzbar
 * (Secret Access Key wäre im Frontend-Rechenweg exponiert; Signing gehört
 * in die Server-Edition). Die UI weist die Grenze aus (Settings → TTS →
 * Polly-Boundary-Warnung); dieser Adapter wirft denselben klaren Hinweis,
 * falls die Route trotzdem gewählt wird — kein Scheinerfolg, kein stiller
 * fallback auf einen anderen Provider (§06/§13).
 *
 * Die Secret-Keys (tts.polly.accessKeyId/secretAccessKey) bleiben in der
 * Registry, damit die Server-Edition (§23) dieselben Pfade nutzt.
 */

import type { TtsProviderAdapter } from "../queue";

export const pollyAdapter: TtsProviderAdapter = {
  id: "polly",

  async synthesizeAudio() {
    throw new Error(
      "Amazon Polly is not available in the desktop app: AWS-SigV4 signing requires the server edition (§13 boundary). Choose espeak (system), ElevenLabs or Piper.",
    );
  },
};
