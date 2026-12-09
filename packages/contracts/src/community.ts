/**
 * Community-Fachverträge (§16): Giveaways, Polls, Predictions, Loyalität,
 * Sitzungszusammenfassung (Recap) und Songrequests.
 *
 * Ein Lesefehler darf keinen leeren Recap veröffentlichen (§16).
 */

export type GiveawayStatus = "draft" | "running" | "drawing" | "ended" | "cancelled";

export interface GiveawayEntry {
  userId: string;
  displayName: string;
  enteredAtMs: number;
}

export interface GiveawayEvidenceInput {
  prizeReceived: boolean;
  reason: string;
  moderatorNote: string;
}

export interface GiveawayEvidence extends GiveawayEvidenceInput {
  savedAtMs: number;
}

export interface Giveaway {
  id: string;
  title: string;
  status: GiveawayStatus;
  /** Teilnahmebefehl, z. B. "!join". */
  keyword: string;
  /** Omitted for giveaways that accept entries until a manual draw or close. */
  entryClosesAtMs?: number;
  subscribersOnly?: boolean;
  responseWindowMinutes?: number;
  entries: GiveawayEntry[];
  winnerId?: string;
  winnerDisplayName?: string;
  createdAtMs: number;
  endedAtMs?: number;
  responseDeadlineAtMs?: number;
  winnerRespondedAtMs?: number;
  evidence?: GiveawayEvidence;
}

export type PollStatus = "draft" | "running" | "closed" | "cancelled";

export interface PollOption {
  index: number;
  label: string;
  votes: number;
}

export interface Poll {
  id: string;
  question: string;
  options: PollOption[];
  status: PollStatus;
  createdAtMs: number;
  endsAtMs?: number;
  /** Set for an official Twitch poll: Twitch counts the votes, not the local chat. */
  twitchId?: string;
}

export type PredictionStatus = "open" | "locked" | "resolved" | "cancelled";

export interface PredictionOutcome {
  id: string;
  title: string;
  points: number;
  backers: number;
}

export interface Prediction {
  id: string;
  title: string;
  outcomes: PredictionOutcome[];
  status: PredictionStatus;
  winnerOutcomeId?: string;
  createdAtMs: number;
  /** Set for an official Twitch prediction; outcome ids are then Twitch's own ids. */
  twitchId?: string;
}

export interface GoalItem {
  id: string;
  label: string;
  current: number;
  target: number;
}

export interface SubathonState {
  label: string;
  endsAtMs: number | null;
  current?: number;
  goal?: number;
}

export interface LoyaltyShopItem {
  id: string;
  code: string;
  title: string;
  cost: number;
  enabled: boolean;
  soundId?: string;
}

export interface LoyaltyAccount {
  userId: string;
  displayName: string;
  points: number;
  earnedTotal: number;
  redeemedTotal: number;
  updatedAtMs: number;
}

export interface LoyaltyLedgerEntry {
  id: string;
  userId: string;
  delta: number;
  reason: string;
  createdAtMs: number;
}

/** Typisierte Recap-Ereignisse — konsistente Schreibreihenfolge (§16). */
export type SessionRecapEvent =
  | { kind: "follow"; userId: string; displayName: string; atMs: number }
  | { kind: "sub"; userId: string; displayName: string; tier?: string; atMs: number }
  | { kind: "resub"; userId: string; displayName: string; months?: number; atMs: number }
  | { kind: "giftsub"; userId: string; displayName: string; count: number; atMs: number }
  | { kind: "raid"; userId: string; displayName: string; viewers: number; atMs: number }
  | { kind: "bits"; userId: string; displayName: string; amount: number; atMs: number }
  | { kind: "reward-redemption"; rewardId: string; rewardTitle: string; userId: string; atMs: number }
  | { kind: "command-run"; commandId: string; commandName: string; atMs: number }
  | { kind: "tts-spoken"; textLength: number; providerId: string; atMs: number }
  | { kind: "song-played"; videoId: string; title: string; atMs: number }
  | { kind: "poll-created"; pollId: string; atMs: number }
  | { kind: "giveaway-drawn"; giveawayId: string; winnerId: string; atMs: number }
  | { kind: "mod-action"; action: string; targetUserId: string; success: boolean; atMs: number };

export interface SessionRecap {
  sessionId: string;
  startedAtMs: number;
  endedAtMs?: number;
  events: SessionRecapEvent[];
}

/**
 * Zustände eines Song-Wunsches (§16, BigPrompt §3.5).
 * - `awaiting_approval` ist der Freigabepuffer VOR der Queue (kein Boolesch-Trick,
 *   der `queued` doppelt belegt), `rejected`/`removed` sind Endzustände.
 * - `removed` ≠ `skipped`: überspringen ist eine Wiedergabe-Entscheidung,
 *   entfernen eine Lösch-Entscheidung (V2 nutzte beides getrennt,
 *   rebuild/08-MUSIK-SONGREQUESTS.md; V3 schrieb bisher `skipped` für beides).
 * - Die SQLite-Spalte `songrequests.state` hat kein CHECK-Constraint
 *   (src-tauri/migrations/001_initial.sql:87), deshalb keine Migration nötig.
 */
export type SongRequestState =
  | "queued"
  | "awaiting_approval"
  | "playing"
  | "played"
  | "skipped"
  | "failed"
  | "removed"
  | "rejected";

export interface SongRequest {
  id: string;
  provider: "youtube";
  videoId: string;
  title: string;
  channelTitle: string;
  requestedBy: { userId: string; displayName: string };
  durationSec?: number;
  state: SongRequestState;
  /** Erklärbarer Fehler, z. B. "autoplay-blocked" (§16: Autoplayfehler muss erklärbar bleiben). */
  errorReason?: string;
  queuedAtMs: number;
}
