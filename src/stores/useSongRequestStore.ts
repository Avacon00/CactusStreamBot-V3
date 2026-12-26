/**
 * useSongRequestStore (§4.4/§16, BigPrompt §3.5): Song-Queue, Freigabepuffer,
 * Wiedergabe-Policy und persistenter Player-Zustand.
 * - `current` ist die einzige Quelle, aus der der PersistentAudioLayer mountet;
 *   bei null ist kein Player im DOM.
 * - `playerMounted` ist REINE UI-Information und kein Gate für die Queue
 *   (Befund 11.11., Begründung am Feld): der Audio-Layer baut den Player erst,
 *   NACHDEM `current` gesetzt ist — eine „Queue rückt erst vor, wenn der Player
 *   bereit ist"-Garantie wäre ein sicherer Deadlock beim ersten Titel (und bei
 *   dauerhaft blockiertem Autoplay). Ehrlichkeit kommt stattdessen aus dem
 *   Player selbst: echte PLAYING/PAUSED-Events korrigieren `isPlaying`, ein
 *   ausbleibender Start meldet `onError("playback-not-started")` (§16).
 * - Autoplay-Fehler bleiben erklärbar (errorReason, §16): kein stilles Überspringen.
 * - §06: Zustandsübergänge werden persistiert (songrequestsRepo), bevor die UI
 *   sie als erledigt anzeigt.
 * - V2-Parität (rebuild/08-MUSIK-SONGREQUESTS.md): Freigabepuffer
 *   `awaiting_approval` mit approve/reject, `removed` als eigener Endzustand
 *   (≠ `skipped`), `clearQueue()` ohne Hand an der laufenden Wiedergabe,
 *   Grenze über `queued + awaiting_approval` (Current zählt NICHT mit —
 *   Review R04), Play/Pause und Lautstärke (0–100) für den Player.
 */

import { create } from "zustand";
import {
  clampSongRequestQueueLimit,
  clampSongRequestVolume,
  DEFAULT_SONGREQUESTS,
  parseSongRequestPlaybackTarget,
  type SongRequest,
  type SongRequestState,
  type SongRequestsSettings,
} from "@cactus/contracts";
import { recordRecapEventSafely } from "@/services/community/recap";
import { settingsRepo } from "@/services/database/repositories/settings";
import { songrequestsRepo } from "@/services/database/repositories/songrequests";
import { isPlaybackError, keepsSong } from "@/services/songrequests/playback-errors";
import { createGenerationGuard, runAsync, saveDraft } from "@/lib/async-action";
import { createKeyedLock } from "@/services/chat/outgoing";

const loadGuard = createGenerationGuard();
/** Neue Wünsche nacheinander: Grenze prüfen, speichern und eintragen bilden einen Schritt (Audit M3). */
const enqueueLock = createKeyedLock();

/** Ein Wiedergabe-Hinweis bleibt stehen, bis sich an der Wiedergabe selbst etwas ändert. */
function playbackHint(error: string | null): string | null {
  return error !== null && isPlaybackError(error) ? error : null;
}

/** Zielzustand eines frisch eingereihten Wunsches. */
export type SongRequestEntryState = "queued" | "awaiting_approval";

/** Input eines Wunsches (id/Zeitstempel/Zustand entstehen in der Persistenz). */
type SongRequestDraft = Omit<SongRequest, "id" | "state" | "queuedAtMs">;

type SongRequestAddFailure = "duplicate" | "queue-full" | "save-failed";

/**
 * Ergebnis einer Aufnahme — ablehnende Gründe sind explizit, damit Chat UND
 * UI denselben echten Grund zeigen (§06: nie ein stiller Fehlschlag, nie ein
 * Scheinerfolg).
 */
export type SongRequestAddOutcome =
  | { ok: true; request: SongRequest; state: SongRequestEntryState }
  | { ok: false; reason: SongRequestAddFailure; message: string };

/**
 * Grund-Schlüsselwort, wenn der Bediener keinen Grund tippt. Bewusst ein
 * Schema-Wert und kein Sprachtext: die surface übersetzt ihn
 * (song-request-controls.tsx), damit der Bestand sprachunabhängig bleibt.
 */
export const DEFAULT_SONGREQUEST_REJECT_REASON = "rejected";

/** Wie viele abgelehnten Wünsche die UI als „zuletzt abgelehnt" zeigt. */
const REJECTED_HISTORY_SIZE = 5;

export interface SongRequestStateShape {
  queue: SongRequest[];
  /** Freigabepuffer vor der Queue (state = awaiting_approval), je Plattform getrennt. */
  awaiting: SongRequest[];
  /** Zuletzt abgelehnte Wünsche (Grund bleibt sichtbar, §3.5 Akzeptanz 2). */
  rejected: SongRequest[];
  history: SongRequest[];
  playbackStarted: boolean;
  playbackAttempt: number;
  current: SongRequest | null;
  /**
   * Vom Audio-Layer bei `onReady` gemeldet (true) bzw. beim Abbau (false).
   * REINE UI-Information (z. B. „Player bereit"-Hinweis) — bewusst KEIN Gate
   * für advance()/play() (Befund 11.11.): der Player entsteht erst, nachdem
   * `current` gesetzt wurde; ein Gate würde den ersten Titel nie starten und
   * bei dauerhaft blockiertem Autoplay dauerhaft hängen. Lieber kein Schein-Gate
   * als ein Hänger.
   */
  playerMounted: boolean;
  /**
   * Player gibt gerade wieder (UI-Zustand für Pause/Play). `advance()` setzt ihn
   * als SOLL-Wert, echte PLAYING/PAUSED-Events des Players korrigieren ihn —
   * `false` heißt also „soll nicht laufen", nicht „Wiedergabe nachgewiesen".
   */
  isPlaying: boolean;
  /** SOLL-Lautstärke des Song-Players (0–100, YouTube-IFrame-Skala), persistiert. */
  volume: number;
  /** Vom Player mit `getVolume()` zurückgelesene IST-Lautstärke (null = noch nicht bestätigt). */
  playerVolume: number | null;
  /**
   * Abspielposition des laufenden Titels (reine Anzeige, 16.11.2026): vom
   * Player-Poll gemeldet; die UI interpoliert zwischen den Meldungen und
   * wertet sie nur aus, wenn requestId zum aktuellen Titel passt.
   */
  progress: { requestId: string; positionSec: number; atMs: number } | null;
  /** Einstellungen aus der settings-Tabelle (Gate für Auto-Start, Limit, Freigabepflicht). */
  policy: SongRequestsSettings;
  loading: boolean;
  error: string | null;

  load: () => Promise<void>;
  /** Settings frisch lesen (enabled/Limit/Freigabe/Lautstärke); Fehler ⇒ konservative Defaults. */
  loadPolicy: () => Promise<SongRequestsSettings>;

  play: () => Promise<void>;
  pause: () => void;
  /** Aktuellen Titel beenden (ehrlich: erst persistieren, dann vorrücken). */
  onEnded: () => Promise<void>;
  /** Player-Fehler mit erklärbarem Grund (§16). */
  onError: (reason: string) => Promise<void>;
  /** Aktuellen Titel manuell überspringen (V2: Wiedergabe-Entscheidung ⇒ `skipped`). */
  skip: () => Promise<void>;
  /** Startet den nächsten Titel, wenn nichts spielt (Auto-Weiter der Queue). */
  advanceIfIdle: () => Promise<boolean>;

  /** Wunsch aufnehmen; Zielzustand folgt aus policy.approvalRequired. */
  enqueue: (request: SongRequestDraft) => Promise<SongRequestAddOutcome>;
  approve: (id: string) => Promise<boolean>;
  reject: (id: string, reason: string) => Promise<boolean>;
  /** Manuelles Entfernen (Queue, Freigabepuffer ODER laufender Titel) ⇒ `removed`. */
  remove: (id: string) => Promise<boolean>;
  /** Wartende Einträge (Queue + Freigabepuffer) als `removed` leeren; Current bleibt unangetastet. */
  clearQueue: () => Promise<number>;
  /** Echt gemessene Videolänge nachtragen (Quelle: Player getDuration()). */
  reportDuration: (id: string, durationSec: number) => Promise<boolean>;

  /** Vom Audio-Layer gemeldet: Player ist mountet/demountet (UI-Information). */
  setPlayerMounted: (mounted: boolean) => void;
  /** Lautstärke setzen (persistiert VOR UI-Update, §06); clamp 0–100. */
  setVolume: (volume: number) => Promise<boolean>;
  /** Player-Rückmeldung aus getVolume() — nur Anzeige, keine Persistenz. */
  confirmPlayerVolume: (volume: number) => void;
  /** Player-Rückmeldung der Abspielposition — nur Anzeige, keine Persistenz. */
  reportProgress: (requestId: string, positionSec: number) => void;
}

/** Offene Wünsche einer Plattform (zählt gegen das Limit; Current zählt nicht mit, R04). */
export function openRequestCount(
  state: Pick<SongRequestStateShape, "queue" | "awaiting">,
  provider: SongRequest["provider"],
): number {
  let n = 0;
  for (const sr of state.queue) if (sr.provider === provider) n += 1;
  for (const sr of state.awaiting) if (sr.provider === provider) n += 1;
  return n;
}

/**
 * Duplikatprüfung über BEIDE Warteschlangen und den laufenden Titel
 * (V2-Regel, rebuild/08-MUSIK-SONGREQUESTS.md „Exakte Regeln").
 */
export function hasVideoRequest(
  state: Pick<SongRequestStateShape, "queue" | "awaiting" | "current">,
  videoId: string,
): boolean {
  const key = videoId.toLowerCase();
  return (
    state.queue.some((sr) => sr.videoId.toLowerCase() === key) ||
    state.awaiting.some((sr) => sr.videoId.toLowerCase() === key) ||
    // current=null → optional chaining liefert undefined, der Vergleich ist false.
    state.current?.videoId.toLowerCase() === key
  );
}

export const useSongRequestStore = create<SongRequestStateShape>((set, get) => {
  /**
   * Serienisierungsmutex für alle Vorrück-Aktionen: ohne sie konnten zwei
   * schnelle Anlässe (Auto-Start + Player-Event + Klick) beide `queue[0]`
   * lesen, bevor der erste Vorrückvorgang fertig war — der zweite überschrieb
   * `current` und der erste Titel verschwand markiert als „playing" aus der UI.
   */
  let advanceChain: Promise<unknown> = Promise.resolve();
  function withAdvanceLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = advanceChain.then(fn, fn);
    // Die Kette darf bei Fehlern nicht reißen (sonst wartet alles auf ein abgelehntes Promise).
    advanceChain = run.catch(() => undefined);
    return run;
  }

  /** Zählt lokale volume-Setzungen: später einlaufende Policy-Reads dürfen sie nicht überschreiben. */
  let volumeWrites = 0;


  /**
   * Vorrücken. `markId` ist der beendete Titel (mit Endzustand), bei fehlendem
   * markId ist es ein Start ins Leere. Läuft NUR innerhalb des Locks.
   * Rückgabe true = der beendete Titel ist tatsächlich überführt worden.
   */
  async function advanceLocked(markId?: string, endState?: SongRequestState, errorReason?: string): Promise<boolean> {
    const now = get();
    if (markId === undefined) {
      // Es läuft bereits etwas → kein Doppelstart.
      if (now.current !== null) return false;
    } else if (now.current?.id !== markId) {
      // Meldungen über einen Titel, der gar nicht (mehr) läuft, ignorieren
      // (Befund 11.11.: derselbe videoId kann mehrfach in der Queue stehen).
      return false;
    }
    if (markId !== undefined) {
      const state = endState ?? "played";
      await songrequestsRepo.updateState(markId, state, errorReason);
      if (now.current) {
        const finished = { ...now.current, state, errorReason };
        set((s) => ({
          progress: null,
          queue: s.queue.filter((song) => song.id !== markId),
          history: [finished, ...s.history.filter((song) => song.id !== markId)].slice(0, 50),
        }));
      }
    }
    // Queue NACH den awaits frisch lesen (Befund 11.11.): ein alter Snapshot
    // überschrieb sonst ein inzwischen erfolgtes enqueue/remove.
    const next = get().queue[0];
    if (next === undefined) {
      set((s) => ({ current: null, isPlaying: false, error: playbackHint(s.error) === null ? s.error : null }));
      return true;
    }
    const promoted: SongRequest = { ...next, state: "playing" };
    await songrequestsRepo.updateState(promoted.id, "playing");
    // `isPlaying: true` ist der SOLL-Wert für den gleich mountenden Player,
    // keine Behauptung laufender Wiedergabe: playerMounted wird bewusst nicht
    // abgewartet (Deadlock, siehe Feld-Doku), und der Player korrigiert den
    // Wert über seine echten State-Events bzw. onError("playback-not-started").
    set((s) => ({
      current: promoted,
      queue: s.queue.filter((sr) => sr.id !== promoted.id),
      isPlaying: true,
      error: playbackHint(s.error) === null ? s.error : null,
    }));
    return true;
  }

  async function readPolicy(): Promise<SongRequestsSettings> {
    try {
      const all = await settingsRepo.getAll();
      return {
        enabled: all["songrequests.enabled"] === true,
        maxQueueLength: clampSongRequestQueueLimit(all["songrequests.maxQueueLength"]),
        approvalRequired: all["songrequests.approvalRequired"] === true,
        volume: clampSongRequestVolume(all["songrequests.volume"]),
        playbackTarget: parseSongRequestPlaybackTarget(all["songrequests.playbackTarget"]),
      };
    } catch {
      // Lesefehler ⇒ eher deaktiviert als mit erfundenem Zustand handeln (§06).
      return { ...DEFAULT_SONGREQUESTS };
    }
  }

  /** Liste + ein Eintrag, sortiert nach Wunschzeit (id als stabiler Notbehelf). */
  function insertByRequestTime(list: readonly SongRequest[], item: SongRequest): SongRequest[] {
    return [...list, item].sort((a, b) => a.queuedAtMs - b.queuedAtMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  return {
    queue: [],
    awaiting: [],
    rejected: [],
    history: [],
    playbackStarted: false,
    playbackAttempt: 0,
    current: null,
    playerMounted: false,
    isPlaying: false,
    volume: DEFAULT_SONGREQUESTS.volume,
    playerVolume: null,
    progress: null,
    policy: { ...DEFAULT_SONGREQUESTS },
    loading: false,
    error: null,

    load: async () => {
      const [pending, awaiting, rejected] = await Promise.all([
        runAsync(() => songrequestsRepo.listPending(), {
          guard: loadGuard,
          set: (p) => {
            if (p.loading !== undefined) set({ loading: p.loading });
            if (p.error !== undefined) set((s) => ({ error: p.error ?? playbackHint(s.error) }));
            const pending = p.data;
            if (pending) {
              set((s) => ({
                queue: pending.filter((song) => song.id !== s.current?.id && !s.history.some((finished) => finished.id === song.id)),
              }));
            }
          },
        }),
        songrequestsRepo.listAwaitingApproval().catch((err: unknown) => {
          // Freigabepuffer ist eine Teilliste: Lesefehler darf die Queue nicht
          // als leer erscheinen lassen, wird aber gezeigt (§06).
          set({ error: err instanceof Error ? err.message : String(err) });
          return null;
        }),
        songrequestsRepo.listByState("rejected", REJECTED_HISTORY_SIZE).catch(() => null),
      ]);
      if (awaiting !== null) set({ awaiting });
      if (rejected !== null) set({ rejected });
      // Läuft bereits ein Titel (z. B. App-Neustart), Zustand ehrlich wiederherstellen:
      // current bleibt null, das erste Queue-Element wird beim nächsten play/skip geholt.
      void pending;
      const history = await Promise.all(
        (["played", "skipped", "failed", "removed"] as const).map((state) =>
          Promise.resolve().then(() => songrequestsRepo.listByState(state, 50)).catch(() => []),
        ),
      );
      set((s) => ({
        history: [...new Map([...history.flat(), ...s.history].map((song) => [song.id, song])).values()]
          .sort((a, b) => b.queuedAtMs - a.queuedAtMs).slice(0, 50),
      }));
    },

    loadPolicy: async () => {
      const before = volumeWrites;
      const policy = await readPolicy();
      if (volumeWrites !== before) {
        // Zwischenzeitlich hat der Nutzer die Lautstärke geändert — der Wert aus
        // dem (älteren) Read darf den frischen Entwurf nicht überschreiben.
        set({ policy });
      } else {
        set({ policy, volume: policy.volume });
      }
      return get().policy;
    },

    play: async () => {
      set({ playbackStarted: true });
      const { current } = get();
      if (current) {
        set((s) => {
          // Nach einem Player-Fehler (z. B. 153) hilft nur ein neu aufgebauter Player.
          const rebuild = !s.playerMounted || (s.error !== null && keepsSong(s.error))
            || (s.policy.playbackTarget === "obs" && s.error === "playback-autoplay-blocked");
          return { isPlaying: true, error: null, playbackAttempt: rebuild ? s.playbackAttempt + 1 : s.playbackAttempt };
        });
        return;
      }
      await withAdvanceLock(() => advanceLocked());
    },

    pause: () => set({ isPlaying: false }),

    onEnded: async () => {
      const finished = get().current;
      if (!finished) return;
      const transitioned = await withAdvanceLock(() => advanceLocked(finished.id, "played"));
      if (!transitioned) return;
      // Recap ist SEKUNDÄR (recordRecapEventSafely wirft nie) und schreibt nur
      // beim echten Abspielende — skip/failed/remove sind keine „gespielten" Songs.
      await recordRecapEventSafely({
        kind: "song-played",
        videoId: finished.videoId,
        title: finished.title,
        atMs: Date.now(),
      });
    },

    onError: async (reason) => {
      const { current } = get();
      if (!current) return;
      // Fehlergrund bleibt am Datensatz sichtbar (§16), dann vorrücken.
      await withAdvanceLock(() => advanceLocked(current.id, "failed", reason));
    },

    skip: async () => {
      const { current } = get();
      if (!current) {
        await withAdvanceLock(() => advanceLocked());
        return;
      }
      await withAdvanceLock(() => advanceLocked(current.id, "skipped"));
    },

    advanceIfIdle: async () => {
      const { current, queue } = get();
      if (!get().playbackStarted || current !== null || queue.length === 0) return false;
      return withAdvanceLock(() => advanceLocked());
    },

    enqueue: (request) =>
      enqueueLock("enqueue", async (): Promise<SongRequestAddOutcome> => {
        const s = get();
        if (hasVideoRequest(s, request.videoId)) {
          return { ok: false, reason: "duplicate", message: `video ${request.videoId} already requested` };
        }
        // Grenze über queued + awaiting_approval, Current zählt nicht mit (Review R04).
        if (openRequestCount(s, request.provider) >= s.policy.maxQueueLength) {
          return { ok: false, reason: "queue-full", message: `queue limit ${s.policy.maxQueueLength} reached` };
        }
        const state: SongRequestEntryState = s.policy.approvalRequired ? "awaiting_approval" : "queued";
        const result = await saveDraft(() => songrequestsRepo.insert(request, state));
        if (!result.ok) {
          set({ error: result.error });
          return { ok: false, reason: "save-failed", message: result.error };
        }
        // Gegen den FRISCHEN Stand anhängen (ein Laufzeit-enqueue während des
        // Persistierens darf nicht verschwinden).
        set((prev) =>
          state === "queued"
            ? { queue: [...prev.queue, result.value], error: playbackHint(prev.error) }
            : { awaiting: [...prev.awaiting, result.value], error: playbackHint(prev.error) },
        );
        return { ok: true, request: result.value, state };
      }),

    approve: async (id) => {
      const item = get().awaiting.find((sr) => sr.id === id);
      if (!item) return false;
      const result = await saveDraft(() => songrequestsRepo.updateState(id, "queued"));
      if (!result.ok) {
        set({ error: result.error });
        return false;
      }
      set((s) => ({
        awaiting: s.awaiting.filter((sr) => sr.id !== id),
        // Eingereiht nach ursprünglicher Wunschzeit: „first come, first served"
        // bleibt auch nach einer Freigabe erhalten (die DB sortiert beim
        // Neuladen ebenfalls nach queued_at_ms — UI und Bestand dürfen hier
        // nicht auseinanderlaufen).
        queue: insertByRequestTime(s.queue, result.value),
        error: playbackHint(s.error),
      }));
      return true;
    },

    reject: async (id, reason) => {
      const item = get().awaiting.find((sr) => sr.id === id);
      if (!item) return false;
      // Ablehnung ist ein Endzustand mit Grund — der Wunsch verschwindet nicht
      // nur, sondern bleibt nachvollziehbar (`error_reason` trägt den Grund).
      const trimmed = reason.trim();
      const result = await saveDraft(() =>
        songrequestsRepo.updateState(id, "rejected", trimmed === "" ? DEFAULT_SONGREQUEST_REJECT_REASON : trimmed),
      );
      if (!result.ok) {
        set({ error: result.error });
        return false;
      }
      set((s) => ({
        awaiting: s.awaiting.filter((sr) => sr.id !== id),
        rejected: [result.value, ...s.rejected].slice(0, REJECTED_HISTORY_SIZE),
        error: playbackHint(s.error),
      }));
      return true;
    },

    remove: async (id) => {
      const s = get();
      if (s.current?.id === id) {
        // Laufender Titel: V2 führte dafür eigenen Status `removed`
        // („Playing --> Removed: explizites Remove", rebuild/08). Vorher lief
        // das über skip() ⇒ `skipped`, das den gelöschten Wunsch als geskippt
        // falschwies und die Historie vermischte.
        await withAdvanceLock(() => advanceLocked(id, "removed"));
        return true;
      }
      const target = s.queue.find((sr) => sr.id === id) ?? s.awaiting.find((sr) => sr.id === id);
      if (!target) return false;
      const result = await saveDraft(() => songrequestsRepo.updateState(id, "removed"));
      if (!result.ok) {
        set({ error: result.error });
        return false;
      }
      set((prev) => ({
        queue: prev.queue.filter((sr) => sr.id !== id),
        awaiting: prev.awaiting.filter((sr) => sr.id !== id),
        history: [result.value, ...prev.history.filter((song) => song.id !== id)].slice(0, 50),
        error: playbackHint(prev.error),
      }));
      return true;
    },

    clearQueue: async () => {
      const s = get();
      // Nur die SNAPSHOT-ids gehen als `removed` weg: ein während des Reads
      // frisch eingereihter Wunsch steht nicht drin und bleibt erhalten.
      const ids = [...s.queue, ...s.awaiting].map((sr) => sr.id);
      if (ids.length === 0) return 0;
      const result = await saveDraft(() => songrequestsRepo.markStates(ids, "removed"));
      if (!result.ok) {
        set({ error: result.error });
        return 0;
      }
      set((prev) => ({
        queue: prev.queue.filter((sr) => !ids.includes(sr.id)),
        awaiting: prev.awaiting.filter((sr) => !ids.includes(sr.id)),
        history: [
          ...[...s.queue, ...s.awaiting].map((song): SongRequest => ({ ...song, state: "removed" })),
          ...prev.history.filter((song) => !ids.includes(song.id)),
        ].slice(0, 50),
        error: playbackHint(prev.error),
      }));
      // Der laufende Titel bleibt, wie er ist (Review R04: V2 markierte ihn
      // beim Leeren als `played`, obwohl er weiterlief).
      return result.value;
    },

    reportDuration: async (id, durationSec) => {
      const rounded = Math.round(durationSec);
      if (!Number.isFinite(durationSec) || rounded <= 0) return false;
      const s = get();
      const entry =
        s.current?.id === id ? s.current : s.queue.find((sr) => sr.id === id) ?? s.awaiting.find((sr) => sr.id === id);
      // Nur ein bekannter Eintrag bekommt eine Länge — sonst würde für eine
      // längst entfernte Request geschrieben (rowsAffected 0, irreführender Fehler).
      if (entry === undefined) return false;
      if (entry.durationSec === rounded) return true;
      const result = await saveDraft(() => songrequestsRepo.setDuration(id, rounded));
      // Sekundäreffekt: schlägt die Dauer fehl, bleibt sie schlicht unbekannt
      // (kein falscher Wert, kein error-Feld — die Wiedergabe selbst ist davon unabhängig).
      if (!result.ok) return false;
      const withDuration = (sr: SongRequest): SongRequest => (sr.id === id ? { ...sr, durationSec: rounded } : sr);
      set((prev) => ({
        current: prev.current ? withDuration(prev.current) : prev.current,
        queue: prev.queue.map(withDuration),
        awaiting: prev.awaiting.map(withDuration),
      }));
      return true;
    },

    setPlayerMounted: (mounted) => set({ playerMounted: mounted }),

    setVolume: async (volume) => {
      const next = clampSongRequestVolume(volume);
      const result = await saveDraft(() => settingsRepo.set("songrequests.volume", next));
      if (!result.ok) {
        set({ error: result.error });
        return false;
      }
      volumeWrites += 1;
      set((s) => ({ volume: next, error: playbackHint(s.error) }));
      return true;
    },

    confirmPlayerVolume: (volume) => {
      const next = clampSongRequestVolume(volume);
      // Idempotent halten: der Audio-Layer meldet das Ergebnis aus seiner
      // Store-Subscription — ein setState pro Meldung würde die nächste
      // Subscription auslösen (Endlosschleife, im Test am 13.11. aufgetreten).
      if (get().playerVolume === next) return;
      set({ playerVolume: next });
    },

    reportProgress: (requestId, positionSec) => {
      if (!Number.isFinite(positionSec) || positionSec < 0) return;
      if (get().current?.id !== requestId) return; // verspätete Meldung eines alten Titels
      set({ progress: { requestId, positionSec, atMs: Date.now() } });
    },
  };
});
