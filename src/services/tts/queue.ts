/**
 * TTS-Queue (§13): First-Class-Zustände queued → speaking → done|aborted|failed.
 *
 * - KEINE simulierten Sprechzeiten: Terminalzustände entstehen nur aus echten
 *   ended/error/abort-Ereignissen der Ausführung (`StartSpeak`).
 * - Genau EIN aktiver Job (Single-Active-Pump) — die drei Signalwege (§14)
 *   werden pro Job ausgeführt, niemals vermischt.
 * - `reject` erzeugt sofort einen SICHTBAREN failed-Job (z. B. Text zu lang,
 *   TTS deaktiviert): Fehler verschwinden nie still (§06/§13).
 * - `subscribe` liefert sofort einen Snapshot (Zustand-Store-Muster) und gibt
 *   die Unsubscribe-Funktion zurück.
 * - Hooks (onAccept/onTerminal) sind Sekundäreffekte (Persistenz/Recap):
 *   ihr Scheitern darf die Queue nie abbrechen — Warnung statt Wurf.
 *
 * Dieses Modul hält bewusst auch die geteilten Provider-Typen, damit die
 * Adapter ohne Zyklus importieren können (providers → queue(Typen), index → beide).
 */

import type {
  TtsJob,
  TtsJobSource,
  TtsProviderId,
  TtsRoute,
  TtsSettings,
} from "@cactus/contracts";
import { newId } from "@/services/database";

/** Snapshot für Abonnenten — `jobs` ist jedes Mal ein frisches Array. */
export interface TtsQueueSnapshot {
  jobs: TtsJob[];
  activeJobId: string | null;
}

/** Ehrliches Ergebnis einer Ausführung (Terminalzustand + Grund). */
export interface TtsExecutionResult {
  state: "done" | "aborted" | "failed";
  error?: string;
}

/** Laufende Ausführung: `finished` = echtes Ende, `stop()` = Abbruchwunsch. */
export interface TtsExecution {
  finished: Promise<TtsExecutionResult>;
  stop(): void;
}

/** Startet die Ausführung eines Jobs (vom Service per `configure` gesetzt). */
export type StartSpeak = (job: TtsJob) => TtsExecution;

export interface TtsAcceptOptions {
  /**
   * Vom Aufrufer vergebene Job-ID (optional). Nötig, wenn job-bezogene
   * Seitendaten VOR `accept()` registriert werden müssen — `accept()` pumpt
   * synchron, die Ausführungsfabrik läuft also noch im selben Tick und kann
   * einen danach gesetzten Wert nicht mehr sehen.
   */
  jobId?: string;
  text: string;
  source: TtsJobSource;
  route: TtsRoute;
  providerId: TtsProviderId;
  requestedBy?: { userId: string; displayName: string };
}

/** Produzierte Audiodaten: Blob für Webview-Wiedergabe, Base64 für das OBS-Overlay. */
export interface TtsAudioData {
  blob: Blob;
  base64: string;
  mime: string;
  durationMs?: number;
}

export interface TtsSynthesizeContext {
  settings: TtsSettings;
  signal?: AbortSignal;
  /** Job-bezogene Voice-Override (Reward-Mappings), sonst undefined. */
  voiceIdOverride?: string;
}

/** Direkt-Wiedergabe ohne Audiodaten (Web Speech API): nur lokal möglich. */
export interface TtsLocalSpeech {
  finished: Promise<void>;
  stop(): void;
}

/**
 * Provider-Adapter (§13): `synthesizeAudio` = übertragbares Audio (alle drei
 * Signalwege), `speakLocal` = nur Webview-lokale Wiedergabe (webspeech).
 * Adapter ohne `synthesizeAudio` können die OBS-Route NICHT bedienen — der
 * Service weist das ehrlich als Fehler aus, statt Audio vorzutäuschen.
 */
export interface TtsProviderAdapter {
  id: TtsProviderId;
  synthesizeAudio?(text: string, ctx: TtsSynthesizeContext): Promise<TtsAudioData>;
  speakLocal?(text: string, ctx: TtsSynthesizeContext): TtsLocalSpeech;
}

/** Obergrenze der Job-Historie im Speicher (älteste TERMINALE Jobs fallen raus). */
const MAX_JOBS = 100;
export const MAX_PENDING_TTS_JOBS = 25;
const TTS_QUEUE_WAIT_MS = 120_000;
const TTS_EXECUTION_TIMEOUT_MS = 240_000;

type TerminalState = "done" | "aborted" | "failed";

export class TtsQueue {
  private jobs: TtsJob[] = [];
  private activeJobId: string | null = null;
  private execution: TtsExecution | null = null;
  private waitingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private executionTimer: ReturnType<typeof setTimeout> | undefined;
  private startSpeak: StartSpeak | null = null;
  private listeners = new Set<(snap: TtsQueueSnapshot) => void>();
  private acceptHooks: Array<(job: TtsJob) => void> = [];
  private terminalHooks: Array<(job: TtsJob) => void> = [];

  /** Ausführungsfabrik setzen (Modul-Verdrahtung im Service, genau einmal). */
  configure(startSpeak: StartSpeak): void {
    this.startSpeak = startSpeak;
  }

  /** Hook für neu angenommene Jobs (inkl. rejects) — z. B. Persistenz. */
  onAccept(hook: (job: TtsJob) => void): void {
    this.acceptHooks.push(hook);
  }

  /** Hook für Terminalzustände (done/aborted/failed) — z. B. Recap/Cooldown. */
  onTerminal(hook: (job: TtsJob) => void): void {
    this.terminalHooks.push(hook);
  }

  /** Abonnement mit SOFORTIGEM Snapshot; Rückgabe = Unsubscribe. */
  subscribe(listener: (snap: TtsQueueSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): TtsQueueSnapshot {
    return { jobs: [...this.jobs], activeJobId: this.activeJobId };
  }

  /** Nimmt einen Job an (queued) und startet die Pumpe. */
  accept(opts: TtsAcceptOptions): TtsJob {
    const pending = this.jobs.filter((job) => job.state === "queued" || job.state === "speaking");
    if (pending.length >= MAX_PENDING_TTS_JOBS) {
      return this.reject(opts, "TTS queue is full");
    }
    const userId = opts.requestedBy?.userId;
    if (userId !== undefined && pending.some((job) => job.requestedBy?.userId === userId)) {
      return this.reject(opts, "a TTS job for this user is already pending");
    }
    const job: TtsJob = {
      jobId: opts.jobId ?? newId(),
      text: opts.text,
      state: "queued",
      source: opts.source,
      route: opts.route,
      providerId: opts.providerId,
      ...(opts.requestedBy ? { requestedBy: opts.requestedBy } : {}),
      queuedAtMs: Date.now(),
    };
    this.jobs.push(job);
    this.waitingTimers.set(job.jobId, setTimeout(() => this.expireWaiting(job.jobId), TTS_QUEUE_WAIT_MS));
    this.trim();
    this.notify();
    this.emitAccept(job);
    this.pump();
    return job;
  }

  /**
   * Lehnt Eingaben ab, die nie gesprochen werden (deaktiviert, Filter, Limit):
   * Der Job landet SOFORT als failed mit Grund in der Queue — sichtbar (§13).
   */
  reject(opts: TtsAcceptOptions, error: string): TtsJob {
    const now = Date.now();
    const job: TtsJob = {
      jobId: opts.jobId ?? newId(),
      text: opts.text,
      state: "failed",
      source: opts.source,
      route: opts.route,
      providerId: opts.providerId,
      ...(opts.requestedBy ? { requestedBy: opts.requestedBy } : {}),
      error,
      queuedAtMs: now,
      startedAtMs: now,
      endedAtMs: now,
    };
    this.jobs.push(job);
    this.trim();
    this.notify();
    this.emitAccept(job);
    this.emitTerminal(job);
    return job;
  }

  /**
   * Abbruch: queued → sofort aborted; sprechender Aktiv-Job → stop() der
   * Ausführung (Terminalzustand kommt über deren `finished`); terminale
   * Jobs werden ignoriert (idempotent).
   */
  cancel(jobId: string): void {
    const job = this.jobs.find((j) => j.jobId === jobId);
    if (!job) return;
    if (job.state === "queued") {
      this.clearWaitingTimer(jobId);
      this.transition(jobId, { state: "aborted", endedAtMs: Date.now() });
      const after = this.jobs.find((j) => j.jobId === jobId);
      if (after) this.emitTerminal(after);
      this.pump();
      return;
    }
    if (job.state === "speaking" && this.activeJobId === jobId) {
      this.execution?.stop();
    }
  }

  /** Wirft die ältesten TERMINALEN Jobs raus — aktive/wartende bleiben (§13: nichts verschwindet still). */
  private trim(): void {
    while (this.jobs.length > MAX_JOBS) {
      const idx = this.jobs.findIndex(
        (j) => j.state !== "queued" && j.state !== "speaking" && j.jobId !== this.activeJobId,
      );
      if (idx === -1) break;
      this.jobs.splice(idx, 1);
    }
  }

  /** Immutable Ersetzung + Snapshot-Benachrichtigung. */
  private transition(jobId: string, patch: Partial<TtsJob>): void {
    const idx = this.jobs.findIndex((j) => j.jobId === jobId);
    if (idx === -1) return;
    const old = this.jobs[idx];
    if (!old) return;
    this.jobs[idx] = { ...old, ...patch };
    this.notify();
  }

  private clearWaitingTimer(jobId: string): void {
    clearTimeout(this.waitingTimers.get(jobId));
    this.waitingTimers.delete(jobId);
  }

  private expireWaiting(jobId: string): void {
    this.clearWaitingTimer(jobId);
    if (!this.jobs.some((job) => job.jobId === jobId && job.state === "queued")) return;
    this.transition(jobId, { state: "failed", endedAtMs: Date.now(), error: "TTS job expired while waiting" });
    const job = this.jobs.find((item) => item.jobId === jobId);
    if (job) this.emitTerminal(job);
    this.pump();
  }

  /** Startet den nächsten queued-Job, falls keiner aktiv ist. */
  private pump(): void {
    if (this.activeJobId !== null) return;
    const next = this.jobs.find((j) => j.state === "queued");
    if (!next) return;
    if (Date.now() - next.queuedAtMs >= TTS_QUEUE_WAIT_MS) {
      this.expireWaiting(next.jobId);
      return;
    }
    this.clearWaitingTimer(next.jobId);
    const speak = this.startSpeak;
    this.activeJobId = next.jobId;
    if (!speak) {
      // Ohne Ausführungsfabrik: ehrlicher Fehler statt ewig „queued".
      this.settle(next.jobId, "failed", "TTS execution is not configured");
      return;
    }
    this.transition(next.jobId, { state: "speaking", startedAtMs: Date.now() });
    let execution: TtsExecution;
    try {
      execution = speak(next);
    } catch (error) {
      this.settle(next.jobId, "failed", error instanceof Error ? error.message : String(error));
      return;
    }
    this.execution = execution;
    this.executionTimer = setTimeout(() => {
      try {
        execution.stop();
      } catch (err) {
        console.warn("[tts] timeout stop failed", err);
      }
      this.settle(next.jobId, "failed", "TTS execution timed out");
    }, TTS_EXECUTION_TIMEOUT_MS);
    execution.finished.then(
      (result) => this.settle(next.jobId, result.state, result.error),
      (err: unknown) =>
        this.settle(next.jobId, "failed", err instanceof Error ? err.message : String(err)),
    );
  }

  private settle(jobId: string, state: TerminalState, error?: string): void {
    if (this.activeJobId !== jobId) return; // z. B. nach Cancel bereits abgeräumt
    clearTimeout(this.executionTimer);
    this.executionTimer = undefined;
    this.activeJobId = null;
    this.execution = null;
    this.transition(jobId, {
      state,
      endedAtMs: Date.now(),
      ...(error !== undefined && error !== "" ? { error } : {}),
    });
    const job = this.jobs.find((j) => j.jobId === jobId);
    if (job) this.emitTerminal(job);
    this.pump();
  }

  private notify(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch (err) {
        console.warn("[tts] queue listener failed:", err);
      }
    }
  }

  private emitAccept(job: TtsJob): void {
    for (const hook of this.acceptHooks) {
      try {
        hook(job);
      } catch (err) {
        console.warn("[tts] accept hook failed:", err);
      }
    }
  }

  private emitTerminal(job: TtsJob): void {
    for (const hook of this.terminalHooks) {
      try {
        hook(job);
      } catch (err) {
        console.warn("[tts] terminal hook failed:", err);
      }
    }
  }
}

/** Prozess-Singleton — die Queue ist First-Class-Zustand der App (§13). */
export const ttsQueue = new TtsQueue();
