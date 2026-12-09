/**
 * recapService (§16): Sitzungszusammenfassung.
 * - `getCurrent` liefert die NEUESTE Sitzung (laufend oder beendet) — die UI
 *   zeigt nach dem Finalisieren weiterhin den beendeten Recap; null ist ein
 *   gültiger Wert (noch keine Sitzung), KEIN Lesefehler.
 * - Lesefehler werden geworfen und dürfen nie als leerer Recap erscheinen
 *   (CommunityPage zeigt den Fehler mit Retry).
 * - Andere Services (Giveaways, Polls, später TTS/Songs/Moderation) hängen
 *   Ereignisse über `record`/`recordRecapEventSafely` an. Ohne laufende
 *   Sitzung passiert ehrlich nichts (keine Phantomsitzungen).
 * - Sitzungen starten/enden explizit (später: Twitch-Verbindung live/offline).
 */

import type { SessionRecap, SessionRecapEvent } from "@cactus/contracts";
import { eventsRepo } from "@/services/database";
import { reportStorageFailure } from "@/services/database/storage-health";

let pendingReconciliation: Promise<unknown> = Promise.resolve();

export const recapService = {
  async getCurrent(): Promise<SessionRecap | null> {
    return eventsRepo.getLatest();
  },

  reconcileStream(live: boolean, startedAtMs?: number, observedAtMs = Date.now()): Promise<void> {
    const operation = pendingReconciliation.then(async () => {
      const open = await eventsRepo.getOpenSession();
      if (open && live && (startedAtMs === undefined || open.started_at_ms >= startedAtMs)) return;
      if (open) await eventsRepo.endSession(open.session_id, live ? (startedAtMs ?? observedAtMs) : observedAtMs);
      if (live) await eventsRepo.startSession(undefined, startedAtMs ?? observedAtMs);
    });
    pendingReconciliation = operation.catch(() => undefined);
    return operation;
  },

  /** Neue Sitzung eröffnen (z. B. wenn der Stream live geht). */
  async startSession(sessionId?: string): Promise<SessionRecap> {
    return eventsRepo.startSession(sessionId);
  },

  /**
   * Laufende Sitzung beenden. Ohne laufende Sitzung: erklärbarer Fehler —
   * die UI toastet ihn, statt stille "Erfolge" zu zeigen (§06).
   */
  async finalize(): Promise<void> {
    const sessionId = await eventsRepo.getCurrentSessionId();
    if (sessionId === null) {
      throw new Error("no running session to finalize");
    }
    await eventsRepo.endSession(sessionId);
  },

  /**
   * Ereignis an die laufende Sitzung anhängen.
   * @returns true wenn geschrieben, false wenn keine Sitzung läuft.
   */
  async record(event: SessionRecapEvent): Promise<boolean> {
    return eventsRepo.append(event);
  },
};

/**
 * Sekundäreffekt-Recorder: Die Primäraktion (z. B. Ziehung) ist zu diesem
 * Zeitpunkt bereits persistiert. Ein Scheitern des Recap-Eintrags darf sie
 * nicht als fehlgeschlagen ausweisen (§06) — Warnung statt Wurf.
 */
export async function recordRecapEventSafely(event: SessionRecapEvent): Promise<void> {
  try {
    await eventsRepo.append(event);
  } catch (err) {
    reportStorageFailure("session_recap.append", err);
  }
}
