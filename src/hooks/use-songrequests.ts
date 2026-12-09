/**
 * !sr-Chat-Trigger + manuelle Aufnahme (§16, BigPrompt §3.5, Hooks-Schicht):
 * 1. Chat: `!sr <YouTube-Link oder Video-ID>` → Parser → oEmbed-Metadaten →
 *    enqueue über den Store-Pfad (songrequestsRepo persistiert vor UI-Update, §06).
 * 2. UI: dasselbe für eine per Hand eingetragene URL/ID — gleiche Validierung,
 *    aber die Ablehnung landet erklärbar in der Oberfläche (nie still).
 * 3. Auto-Start/Weiterlaufen (`startSongRequestAutoStart`): überwacht den Store
 *    und startet den nächsten Wunsch, sobald nichts mehr spielt.
 *
 * Ehrliche Grenzen:
 * - Die Settings-Keys (enabled/maxQueueLength/approvalRequired/volume) sind
 *   registriert, aber kein AppSettings-Feld — sie leben im Store-Policy-Feld
 *   (settingsRepo-Rohlesung, Keys laut SETTINGS-Registry; Lesefehler ⇒
 *   deaktiviert, nichts wird erfunden).
 * - allowExplicit gibt es nicht mehr: ein Alters-Gate braucht ein
 *   Altersmerkmal, und das liefert keine hier erreichbare Quelle (Entscheidung
 *   13.11., Begründung in packages/contracts/src/settings.ts).
 * - durationSec liefert der oEmbed-Lookup nicht (nur Titel + Kanal); gefüllt
 *   wird die echte Länge aus dem Player (`getDuration()`, persistent-audio-layer).
 * - Chat-Antworten laufen über twitchChat.send; ohne Socket wirft send() —
 *   die Antwort entfällt still (der Versand ist an den Betrachter gerichtet,
 *   kein Zustand).
 * - deaktivierte Funktion ⇒ komplett still (kein Befehls-Spam, §12-Muster).
 */

import type { NormalizedChatMessage, RedemptionEvent, SongRequest } from "@cactus/contracts";
import de from "@/languages/de.json";
import en from "@/languages/en.json";
import { lookupKey, interpolate } from "@/i18n/use-i18n";
import { lookupSongMetadata, type SongMetadata } from "@/services/songrequests/lookup";
import { parseYouTubeVideoId } from "@/services/songrequests/parse";
import { discordService } from "@/services/discord";
import { twitchChat } from "@/services/twitch/chat";
import {
  hasVideoRequest,
  openRequestCount,
  useSongRequestStore,
  type SongRequestAddOutcome,
  type SongRequestEntryState,
} from "@/stores/useSongRequestStore";
import { currentRuntimeLang, runtimeStrings } from "./runtime-strings";

const SR_PREFIX = "!sr";

/**
 * Laufende Prüfungen, Video-ID → Zuschauer. Jede belegt schon vor dem Lookup einen Platz in der Queue (Audit M3);
 * dieselbe Video-ID läuft nie doppelt (Befund 11.11.).
 */
const lookingUp = new Map<string, string>();
/** So viele Zuschauerwünsche werden höchstens gleichzeitig bei YouTube nachgeschlagen. */
const MAX_PARALLEL_LOOKUPS = 5;

/** Absender manueller Wünsche (Dashboard): fester, lokalisierbarer Identifier. */
const MANUAL_REQUESTER: SongRequest["requestedBy"] = { userId: "manual", displayName: "Manuell" };

/** Manuelle Aufnahme? (UI zeigt dafür einen eigenen, übersetzten Absender.) */
export function isManualRequest(sr: SongRequest): boolean {
  return sr.requestedBy.userId === MANUAL_REQUESTER.userId;
}

/** `repeatKey` kennzeichnet Absagen: Dieselbe Art geht nur selten raus (Audit M13). */
function reply(text: string, repeatKey?: string): void {
  try {
    if (repeatKey === undefined) twitchChat.send(text);
    else twitchChat.send(text, { repeatKey });
  } catch {
    // Chat nicht verbunden oder Sendebudget erschöpft: Antwort entfällt — der Queue-Zustand ist unabhängig.
  }
}

/**
 * Chat-Antworten, die es nur für diesen Pfad gibt: laufen über die regulären
 * Sprachdateien (runtime-strings.ts hat keinen eigenen Schlüssel dafür und ist
 * bewusst nicht umgebaut — dorthin gehört der Rest der !sr-Texte).
 */
function chatString(key: string, vars?: Record<string, string | number>): string {
  const dict = currentRuntimeLang() === "en" ? en : de;
  const template = lookupKey(dict, `songRequests.chat.${key}`);
  return template === null ? key : interpolate(template, vars);
}

/** Ergebnis einer manuellen Aufnahme (UI-Texte deckt song-request-controls ab). */
export type ManualAddOutcome =
  | { ok: true; title: string; state: SongRequestEntryState }
  | {
      ok: false;
      reason: "empty" | "invalid-link" | "lookup-failed" | "duplicate" | "queue-full" | "save-failed" | "still-checking" | "busy";
      message: string;
    };

/**
 * Gemeinsamer Aufnahme-Pfad für Chat und UI: rohe Eingabe → Video-ID →
 * Metadaten-Lookup → Store-enqueue. Gibt IMMER einen erklärbaren Grund zurück;
 * eine ungültige Eingabe wird abgelehnt, nie still verworfen (§06).
 */
async function requestSong(
  raw: string,
  requestedBy: SongRequest["requestedBy"],
): Promise<ManualAddOutcome> {
  const rawArg = raw.trim();
  if (rawArg === "") {
    return { ok: false, reason: "empty", message: "no input" };
  }
  const videoId = parseYouTubeVideoId(rawArg);
  if (videoId === null) {
    return { ok: false, reason: "invalid-link", message: rawArg };
  }

  const key = videoId.toLowerCase();
  const state = useSongRequestStore.getState();
  // Schnelle Ablehnung VOR dem Netzwerk — spart den oEmbed-Aufruf.
  if (hasVideoRequest(state, videoId) || lookingUp.has(key)) {
    return { ok: false, reason: "duplicate", message: videoId };
  }
  // Laufende Prüfungen belegen ihren Platz mit: Der Lookup dauert bis zu 8 s.
  if (openRequestCount(state, "youtube") + lookingUp.size >= state.policy.maxQueueLength) {
    return { ok: false, reason: "queue-full", message: String(state.policy.maxQueueLength) };
  }
  // Je Zuschauer eine Prüfung und insgesamt wenige; Wünsche aus dem Dashboard bremst das nicht.
  if (requestedBy.userId !== MANUAL_REQUESTER.userId) {
    if ([...lookingUp.values()].includes(requestedBy.userId)) {
      return { ok: false, reason: "still-checking", message: requestedBy.userId };
    }
    if (lookingUp.size >= MAX_PARALLEL_LOOKUPS) return { ok: false, reason: "busy", message: videoId };
  }

  lookingUp.set(key, requestedBy.userId);
  try {
    let meta: SongMetadata;
    try {
      meta = await lookupSongMetadata(videoId);
    } catch (err) {
      return {
        ok: false,
        reason: "lookup-failed",
        message: err instanceof Error ? err.message : String(err),
      };
    }

    // enqueue prüft gegen den FRISCHEN Store-Stand noch einmal (Duplikat und
    // Limit können während des Lookups entstanden sein) und entscheidet den
    // Zielzustand anhand von songrequests.approvalRequired.
    const outcome: SongRequestAddOutcome = await useSongRequestStore.getState().enqueue({
      provider: "youtube",
      videoId,
      title: meta.title,
      channelTitle: meta.channelTitle,
      requestedBy,
    });
    if (!outcome.ok) {
      return { ok: false, reason: outcome.reason, message: outcome.message };
    }
    void discordService.notify(
      "song-request",
      runtimeStrings().discordSongRequest(outcome.request.title, requestedBy.displayName),
    );
    return { ok: true, title: outcome.request.title, state: outcome.state };
  } finally {
    lookingUp.delete(key);
  }
}

/** Manuelles Hinzufügen aus dem Dashboard (URL, youtu.be/shorts-Link oder rohe Video-ID). */
export function addSongRequestManually(
  raw: string,
  requestedBy: SongRequest["requestedBy"] = MANUAL_REQUESTER,
): Promise<ManualAddOutcome> {
  return requestSong(raw, requestedBy);
}

export async function runSongRequestForChatMessage(msg: NormalizedChatMessage): Promise<void> {
  const trimmed = msg.text.trim();
  if (!trimmed.toLowerCase().startsWith(SR_PREFIX)) return;
  const rest = trimmed.slice(SR_PREFIX.length);
  // "!srgame" ist nicht !sr — Trennzeichen Pflicht (Leer lassen = Nutzungs-Hinweis).
  if (rest !== "" && !/^\s/.test(rest)) return;

  await runViewerSongRequest(rest, { userId: msg.userId, displayName: msg.displayName }, "chat");
}

export async function runSongRequestForRedemption(event: RedemptionEvent): Promise<void> {
  await runViewerSongRequest(
    event.userInput ?? "",
    { userId: event.userId, displayName: event.userName },
    "reward",
  );
}

async function runViewerSongRequest(
  raw: string,
  requestedBy: SongRequest["requestedBy"],
  source: "chat" | "reward",
): Promise<void> {
  // Frischer Policy-Read: Der Schalter kann seit dem letzten Laden umgelegt
  // worden sein, und die Settings-Section schreibt direkt (kein Store-Event).
  const policy = await useSongRequestStore.getState().loadPolicy();
  if (!policy.enabled) return;

  const strings = runtimeStrings();
  const result = await requestSong(raw, requestedBy);
  if (!result.ok) {
    const texts: Record<typeof result.reason, () => string> = {
      duplicate: strings.srDuplicate,
      "queue-full": strings.srQueueFull,
      "invalid-link": strings.srBadLink,
      empty: source === "chat" ? strings.srUsage : strings.srBadLink,
      "lookup-failed": strings.srLookupFailed,
      "save-failed": strings.srSaveFailed,
      "still-checking": () => chatString("stillChecking"),
      busy: () => chatString("busy"),
    };
    reply(texts[result.reason](), `sr-${result.reason}`);
    return;
  }
  // Freigabepuffer aktiv ⇒ eigene Antwort: Der Wunsch ist NICHT einfach
  // eingereiht, sondern wartet. Ihn als „eingereiht" zu melden, wäre ein
  // Versprechen, das der Bot gerade nicht hält (§06).
  if (result.state === "awaiting_approval") {
    reply(chatString("awaitingApproval", { title: result.title }));
    return;
  }
  reply(strings.srAdded(result.title));
}

/**
 * Auto-Start/Weiterlaufen (V2: „Wenn keine aktuelle Wiedergabe: automatisch
 * playNext()", rebuild/08-MUSIK-SONGREQUESTS.md).
 *
 * Warum hier (Hooks-Schicht) und nicht als Gate im Store: der Player mountet
 * erst, NACHDEM `current` gesetzt ist — ein Gate auf `playerMounted` wäre ein
 * Deadlock (Befund 11.11., Feld-Doku im Store). Der Beobachter hängt deshalb am
 * Store und wird vom Audio-Layer betrieben, solange dieser montiert ist:
 * „Player montiert + nichts spielt + Queue voll" ⇒ nächster Start.
 *
 * Regeln:
 * - Kein Start, wenn `songrequests.enabled` false ist (frisch gelesen).
 * - Kein Doppelstart: ein Durchlauf gleichzeitig, und `advanceIfIdle()` räumt
 *   die Sperre im Store zusätzlich serializationstechnisch ab.
 * - Rückgabe = Abbestellung (Idempotenz bei StrictMode-Doppelaufruf).
 */
export function startSongRequestAutoStart(): () => void {
  let cancelled = false;
  let running = false;
  let lastSignature: string | null = null;

  const attempt = async (): Promise<void> => {
    try {
      const policy = await useSongRequestStore.getState().loadPolicy();
      if (cancelled) return;
      if (!policy.enabled) return;
      await useSongRequestStore.getState().advanceIfIdle();
    } catch {
      // Lesefehler der Settings ⇒ kein Start (konservativ, §06); der nächste
      // Queue-Wechsel versucht es erneut.
    } finally {
      running = false;
    }
  };

  const evaluate = (): void => {
    if (running || cancelled) return;
    const s = useSongRequestStore.getState();
    const idle = s.current === null && s.queue.length > 0;
    const signature = `${s.current?.id ?? "-"}|${s.queue.length}`;
    if (!idle) {
      lastSignature = signature;
      return;
    }
    // Gleichbleibender Leerlauf ⇒ bereits geprüft, nicht jedes Event neu lesen.
    if (signature === lastSignature) return;
    lastSignature = signature;
    running = true;
    void attempt().then(() => {
      // War die Funktion aus, gilt die Prüfung für den nächsten beliebigen
      // Store-Wechsel nicht mehr — sonst startet nichts, wenn der Schalter
      // später angefasst wird, ohne dass sich die Queue dabei ändert.
      if (!cancelled && useSongRequestStore.getState().current === null) lastSignature = null;
    });
  };

  const unsubscribe = useSongRequestStore.subscribe(evaluate);
  evaluate();
  return () => {
    cancelled = true;
    unsubscribe();
  };
}
