/**
 * Soundboard + Kanalpunkte-Reward-Zuordnungen (§13, §16).
 *
 * Ein ungültiger oder nicht mehr vorhandener Medienpfad darf keine erfolgreiche
 * Wiedergabe anzeigen (§16). Chatrollen und Rewardzugang sind getrennte Wege (§13).
 */

export interface Sound {
  id: string;
  name: string;
  /** Absoluter Pfad im kontrollierten Medienverzeichnis. */
  path: string;
  /** 0..1. */
  volume: number;
  category?: string;
  /** Dauer in Millisekunden; fehlt = unbekannt (wird beim ersten Anzeigen aus der Datei nachgetragen). */
  durationMs?: number;
  enabled: boolean;
  createdAtMs: number;
}

/** Obergrenze gleichzeitiger Soundboard-Wiedergaben gegen Audio-Überlast (§16). */
export const MAX_CONCURRENT_SOUNDS = 8;

export type RewardMappingKind = "sound" | "tts" | "webm" | "song-request";

/**
 * Verknüpfung einer Twitch-Kanalpunkte-Belohnung (§13). TTS und Songrequests
 * benötigen Zuschauereingaben. Für TTS reicht der Satz ohne !speak-Präfix.
 * Eine Moderatorgrenze für den Chatbefehl sperrt die zugeordnete Belohnung nicht.
 */
export interface RewardMapping {
  id: string;
  rewardId: string;
  rewardTitle: string;
  kind: RewardMappingKind;
  soundId?: string;
  /** Nur kind === "tts": optionale Overrides (Stimme/Provider), sonst globale TTS-Freigabe. */
  ttsOverrides?: {
    providerId?: string;
    voiceId?: string;
    announceName?: boolean;
  };
  videoPath?: string;
  /** Standardmäßig wird der Alert angezeigt. */
  showAlert?: boolean;
  alertText?: string;
  /** Tatsächliche Kanalpunkte-Kosten der ausgewählten Twitch-Belohnung. */
  cost?: number;
  enabled: boolean;
  createdAtMs: number;
}
