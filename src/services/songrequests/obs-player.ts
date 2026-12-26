/**
 * OBS-Musikquelle als YouTube-Player-Ersatz (16.11.2026).
 *
 * Der PersistentAudioLayer steuert einen YouTube-IFrame-Player
 * (loadVideoById/playVideo/pauseVideo/setVolume …) und reagiert auf dessen
 * Events (onReady/onStateChange/onError). Dieses Modul bietet GENAU diese
 * Schnittstelle, spielt aber nicht selbst: Befehle gehen an die Gateway-Route
 * `music`, die OBS-Browserquelle spielt, und ihr gemeldeter IST-Zustand kommt
 * per Polling als dieselben Events zurück. Die Warteschlangen-Logik des Layers
 * (Start-Timeout, Songende ⇒ nächster Titel, Fehler ⇒ sichtbarer Grund) bleibt
 * dadurch unverändert.
 *
 * Fehlt die OBS-Quelle (nicht gekoppelt, OBS zu), meldet `waitingForSource()`
 * true und `sourceProblem()` den Grund. Der Layer lässt den Titel dann warten,
 * statt die Warteschlange als „fehlgeschlagen" durchzuspulen.
 */

import { gatewayService, type MusicCommand, type MusicSourceStatus } from "@/services/gateway";

/** YouTube-IFrame-Zustände, die der Layer auswertet. */
export const YT_ENDED = 0;
export const YT_PLAYING = 1;
export const YT_PAUSED = 2;

const POLL_MS = 1_000;

export interface ObsPlayerEvents {
  onReady?: (event: { data: number; target: ObsMusicPlayer }) => void;
  onStateChange?: (event: { data: number; target: ObsMusicPlayer }) => void;
  onError?: (event: { data: number | string; target: ObsMusicPlayer }) => void;
  onAutoplayBlocked?: () => void;
}

export interface ObsPlayerOptions {
  events?: ObsPlayerEvents;
  /** Liefert ID und Titel des Wunsches, zu dem eine Video-ID gehört. */
  resolveRequest: (videoId: string) => { id: string; title: string } | null;
  /** Start-Lautstärke (0–100), bevor der Layer setVolume ruft. */
  volume?: number;
  /** Testnaht: Gateway-Zugriff ersetzen. */
  gateway?: Pick<typeof gatewayService, "musicCommand" | "musicStatus">;
  /** Testnaht: Polling-Intervall. */
  pollMs?: number;
}

export class ObsMusicPlayer {
  private readonly events: ObsPlayerEvents;
  private readonly resolveRequest: ObsPlayerOptions["resolveRequest"];
  private readonly gateway: Pick<typeof gatewayService, "musicCommand" | "musicStatus">;
  private readonly pollTimer: ReturnType<typeof setInterval>;
  private destroyed = false;
  private ready = false;
  private requestId: string | null = null;
  private emitted: string | null = null;
  private sawPlaying = false;
  private bufferingSince: number | null = null;
  private volume: number;
  private duration = 0;
  private position = 0;
  private reportedVolume: number | null = null;
  private connected = false;
  private problem: string | null = null;
  /**
   * Befehle strikt nacheinander (load vor pause, nie umgekehrt) — über alle Instanzen:
   * Das `stop` eines abgebauten Players darf das `load` seines Nachfolgers nicht überholen.
   */
  private static chain: Promise<void> = Promise.resolve();

  constructor(options: ObsPlayerOptions) {
    this.events = options.events ?? {};
    this.resolveRequest = options.resolveRequest;
    this.gateway = options.gateway ?? gatewayService;
    this.volume = options.volume ?? 100;
    this.pollTimer = setInterval(() => void this.poll(), options.pollMs ?? POLL_MS);
    void this.poll();
  }

  /** true, solange keine OBS-Quelle verbunden ist (Titel soll warten). */
  waitingForSource(): boolean {
    return !this.connected;
  }

  /** Lesbarer Grund, warum die OBS-Quelle nicht spielt (oder null). */
  sourceProblem(): string | null {
    return this.problem;
  }

  /** Chromium kann während eines Werbevorspanns noch keinen Titel melden. */
  waitingForStart(): boolean {
    return this.bufferingSince !== null && performance.now() - this.bufferingSince < 120_000;
  }

  loadVideoById(opts: { videoId: string }): void {
    const request = this.resolveRequest(opts.videoId);
    if (!request) return;
    this.requestId = request.id;
    this.emitted = null;
    this.sawPlaying = false;
    this.bufferingSince = null;
    this.reportedVolume = null;
    this.duration = 0;
    this.position = 0;
    this.send({
      cmd: "load",
      requestId: request.id,
      videoId: opts.videoId,
      title: request.title,
      playing: true,
      volume: this.volume,
    });
  }

  playVideo(): void {
    if (this.requestId) this.send({ cmd: "play", requestId: this.requestId });
  }

  pauseVideo(): void {
    if (this.requestId) this.send({ cmd: "pause", requestId: this.requestId });
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(100, Math.round(volume)));
    if (this.requestId) this.send({ cmd: "volume", volume: this.volume });
  }

  /** Was die OBS-Quelle zuletzt als Lautstärke gemeldet hat (sonst SOLL). */
  getVolume(): number {
    return this.reportedVolume ?? this.volume;
  }

  getDuration(): number {
    return this.duration;
  }

  /** Abspielposition in Sekunden (YouTube-IFrame-kompatibler Name). */
  getCurrentTime(): number {
    return this.position;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    clearInterval(this.pollTimer);
    // Layer baut ab ⇒ kein Titel mehr aktuell ⇒ OBS-Quelle verstummt.
    ObsMusicPlayer.chain = ObsMusicPlayer.chain
      .then(() => this.gateway.musicCommand({ cmd: "stop" }))
      .catch(() => undefined);
  }

  private send(command: MusicCommand): void {
    ObsMusicPlayer.chain = ObsMusicPlayer.chain
      .then(() => this.gateway.musicCommand(command))
      .then(() => {
        if (this.problem !== null && this.connected) this.problem = null;
      })
      .catch((err: unknown) => {
        this.problem = err instanceof Error ? err.message : String(err);
      });
  }

  private async poll(): Promise<void> {
    if (this.destroyed) return;
    let status: MusicSourceStatus;
    try {
      status = await this.gateway.musicStatus();
    } catch (err) {
      if (this.destroyed) return;
      this.connected = false;
      this.problem = err instanceof Error ? err.message : String(err);
      return;
    }
    if (this.destroyed) return;
    this.connected = status.connected;
    this.problem = status.connected ? null : "OBS music source is not connected — is OBS open with the Music source?";
    if (!this.ready) {
      // Bereit, sobald der Gateway antwortet: Befehle bleiben dort als SOLL
      // stehen und greifen, sobald die OBS-Quelle sich meldet.
      this.ready = true;
      this.events.onReady?.({ data: -1, target: this });
    }
    if (status.requestId === null || status.requestId !== this.requestId) return;
    if (typeof status.durationSec === "number" && status.durationSec > 0) this.duration = status.durationSec;
    if (typeof status.positionSec === "number" && status.positionSec >= 0) this.position = status.positionSec;
    if (typeof status.volume === "number") this.reportedVolume = status.volume;
    if (status.state === "buffering" && status.reason === "chromium-ad-wait") this.bufferingSince ??= performance.now();
    else this.bufferingSince = null;
    this.emit(status);
  }

  private emit(status: MusicSourceStatus): void {
    const key = `${status.requestId}|${status.state}`;
    if (key === this.emitted) return;
    this.emitted = key;
    switch (status.state) {
      case "playing":
        this.sawPlaying = true;
        this.events.onStateChange?.({ data: YT_PLAYING, target: this });
        break;
      case "paused":
        this.events.onStateChange?.({ data: YT_PAUSED, target: this });
        break;
      case "ended":
        // Ein kurzer Titel kann zwischen zwei Polls komplett durchlaufen: der
        // Layer wertet ENDED nur nach einem PLAYING — also nachreichen.
        if (!this.sawPlaying) {
          this.sawPlaying = true;
          this.events.onStateChange?.({ data: YT_PLAYING, target: this });
        }
        this.events.onStateChange?.({ data: YT_ENDED, target: this });
        break;
      case "error":
        this.events.onError?.({ data: status.reason ?? "obs-music-error", target: this });
        break;
      case "blocked":
        this.events.onAutoplayBlocked?.();
        break;
      default:
        break;
    }
  }
}
