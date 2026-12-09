/**
 * TTS-Vertrag (§13, §14).
 *
 * Referenz-Standardwerte: 200 Zeichen, mindestens 50 Bits, aktivierte Namensansage,
 * !tts aktiviert, Mindestrolle VIP, Cooldown 15 Sekunden pro Nutzer.
 * Wegen der dokumentierten Rollenprüfung (§12) umfasst "VIP" hier auch Abonnenten.
 */

import type { ChatRole } from "./chat";

export type TtsProviderId = "system" | "webspeech" | "elevenlabs" | "polly" | "piper";

/** Drei getrennte Signalwege (§14) — niemals vermischen: */
export type TtsRoute =
  /** "Vorlesen testen" in den Einstellungen: lokale Vorschau, auch bei aktivem OBS-Routing. */
  | "local-preview"
  /** Normale Chat-/Reward-TTS über die OBS-Browser-Audioquelle "Cactus". */
  | "obs-source"
  /** Eigenes Mithören = OBS-Monitoring, unabhängig von Stream/Recording. */
  | "monitoring";

export interface TtsProviderSettings {
  system: { voiceName?: string; rate?: number; pitch?: number; volume?: number };
  elevenlabs: { voiceId?: string; model?: string; apiKeySecretKey: string };
  polly: { region?: string; voiceId?: string; engine?: "standard" | "neural"; accessKeyIdSecretKey: string; secretAccessKeySecretKey: string };
  /** Piper wird als separat betriebener Endpunkt angesprochen (§23: keine gebündelte Engine). */
  piper: { endpointUrl?: string; model?: string; tokenSecretKey: string };
}

export interface TtsSettings {
  enabled: boolean;
  /** Maximale Textlänge in Zeichen. Default: TTS_DEFAULTS.maxChars (200). */
  maxChars: number;
  /** Mindest-Bits für Bits-Trigger. Default: 50. */
  minBits: number;
  /** Namensansage vor dem Text. Default: true. */
  announceName: boolean;
  /** Mindestrolle für Chat-Befehle (Achtung: VIP ≡ Subscriber, §12). */
  minRole: ChatRole;
  /** Cooldown Sekunden pro Nutzer. Default: 15. */
  cooldownSeconds: number;
  /** Standardmäßig ["!tts", "!speak", "!say"] — alle teilen dieselbe Befehlspolitik (§13). */
  commandNames: string[];
  /** Kanalpunkte-Belohnungen vorlesen (globaler Schalter neben der Reward-Zuordnung). */
  readChannelPointRedemptions: boolean;
  /** Resub-Nachrichten vorlesen. */
  readResubs: boolean;
  provider: TtsProviderId;
  providers: TtsProviderSettings;
}

/**
 * Feste Zuordnung Anbieter → Secret (§10). Die `*SecretKey`-Felder in den Einstellungen wählen nie ein anderes
 * Secret: Ein importiertes oder verändertes `tts.settings` kann keinen fremden Zugang an einen TTS-Endpunkt lenken.
 */
export const TTS_PROVIDER_SECRETS = {
  elevenlabsApiKey: "tts.elevenlabs.apiKey",
  pollyAccessKeyId: "tts.polly.accessKeyId",
  pollySecretAccessKey: "tts.polly.secretAccessKey",
  piperToken: "tts.piper.token",
} as const;

export const TTS_DEFAULTS = {
  maxChars: 200,
  minBits: 50,
  announceName: true,
  minRole: "vip" as ChatRole,
  cooldownSeconds: 15,
  commandNames: ["tts", "speak", "say"],
  enabled: true,
} as const;

export type TtsJobState = "queued" | "speaking" | "done" | "aborted" | "failed";

export type TtsJobSource = "command" | "bits" | "resub" | "reward" | "preview" | "soundboard" | "action";

/**
 * Queue-Zustände sind First-Class (§13): warten, sprechen, beendet, abgebrochen,
 * fehlgeschlagen. Keine simulierte Sprechdauer — echte ended/error/abort-Ereignisse.
 */
export interface TtsJob {
  jobId: string;
  text: string;
  state: TtsJobState;
  source: TtsJobSource;
  route: TtsRoute;
  providerId: TtsProviderId;
  requestedBy?: { userId: string; displayName: string };
  /** Nutzerverständlicher Fehler bei state === "failed" — kein Erfolgsbadge kaschiert fehlende Provider (§13). */
  error?: string;
  queuedAtMs: number;
  startedAtMs?: number;
  endedAtMs?: number;
}

/** IPC-Payloads für den nativen Linux-eSpeak-Pfad (§14, CONVENTIONS §4.6). */
export interface LocalTtsRequest {
  text: string;
  voice?: string;
  /** Worte pro Minute (espeak -s). */
  rate?: number;
  /** 0..99 (espeak -p). */
  pitch?: number;
  /** 0..200 (espeak -a). */
  volume?: number;
}

export interface LocalTtsResult {
  jobId: string;
  /** WAV als Base64 — RIFF/data-Längen sind korrigiert, damit HTMLAudio endliche Dauer + ended-Events liefert (§14). */
  wavBase64: string;
  durationMs?: number;
}

export interface TtsEngineInfo {
  id: "espeak-ng" | "espeak";
  available: boolean;
  path?: string;
  version?: string;
}

export interface LocalTtsVoiceInfo {
  /** Stimme/Sprache als Wert für `voice` in `LocalTtsRequest` (z. B. `"de"`, `"en-us"`). */
  id: string;
  name: string;
  language: string;
  gender?: string;
  engine: "espeak-ng" | "espeak";
}
