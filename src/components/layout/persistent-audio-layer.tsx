/**
 * Keep the YouTube player mounted above the route tree while a request plays.
 * Im App-Fenster läuft er in der Gateway-Seite `/player` (siehe services/songrequests/app-player.ts).
 *
 * Bedielseitig (§16, BigPrompt §3.5):
 * - Der Layer betreibt den Auto-Start-Beobachter (`startSongRequestAutoStart`),
 *   solange er montiert ist — „Player da + nichts spielt + Queue voll" ⇒ weiter.
 *   Er wartet dabei NICHT auf ein fertig montetes IFrame (Deadlock, siehe
 *   Store-Feld-Doku `playerMounted`).
 * - Lautstärke ist Echtbetrieb über die IFrame-API: `setVolume(0–100)` als SOLL
 *   (persistierter Settings-Key), `getVolume()` als Rückmeldung des Players.
 * - `getDuration()` ist die einzige erreichbare Quelle für die echte Videolänge
 *   (oEmbed liefert keine) und wird pro Request einmalig nachgetragen.
 */
import { useEffect, useRef } from "react";
import { useI18n } from "@/i18n";
import { startSongRequestAutoStart } from "@/hooks/use-songrequests";
import { loadAppPlayerApi } from "@/services/songrequests/app-player";
import { ObsMusicPlayer } from "@/services/songrequests/obs-player";
import { APP_PLAYER_GATEWAY_STOPPED, isPlaybackError, keepsSong, PLAYER_NOT_READY } from "@/services/songrequests/playback-errors";
import { useSongRequestStore } from "@/stores/useSongRequestStore";

interface YTPlayer {
  loadVideoById: (opts: { videoId: string }) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  /** YouTube-IFrame-Skala 0–100 (§3.5 Lautstärke). */
  setVolume: (volume: number) => void;
  getVolume: () => number;
  /** Sekunden; 0, solange die Videodaten noch nicht geladen sind. */
  getDuration: () => number;
  /** Abspielposition in Sekunden (ältere Test-Attrappen haben sie nicht). */
  getCurrentTime?: () => number;
  destroy: () => void;
}
interface YTPlayerEvent {
  /** YouTube: Zustands-/Fehlercode; OBS-Quelle: Fehlergrund als Text. */
  data: number | string;
  target: YTPlayer;
}
interface YTGlobal {
  Player: new (el: HTMLElement, opts: Record<string, unknown>) => YTPlayer;
}

const ENDED = 0;
const PLAYING = 1;
const PAUSED = 2;
const START_TIMEOUT_MS = 15_000;

/**
 * Wiedergabe über die OBS-Musikquelle (16.11.2026): dieselbe Player-
 * Schnittstelle, aber Befehle gehen an die Gateway-Route `music`.
 */
function obsPlayerApi(): YTGlobal {
  class Player {
    constructor(_el: HTMLElement, opts: Record<string, unknown>) {
      const events = (opts.events ?? {}) as ConstructorParameters<typeof ObsMusicPlayer>[0]["events"];
      return new ObsMusicPlayer({
        events,
        volume: useSongRequestStore.getState().volume,
        resolveRequest: (videoId) => {
          const { current, playbackAttempt } = useSongRequestStore.getState();
          if (!current || current.videoId !== videoId) return null;
          // Neuer Versuch ⇒ neue ID: Die Quelle startet denselben Wunsch nach einem Fehler sonst nie neu.
          const id = playbackAttempt > 0 ? `${current.id}-r${playbackAttempt}` : current.id;
          return { id, title: current.title };
        },
      }) as unknown as Player;
    }
  }
  return { Player: Player as unknown as YTGlobal["Player"] };
}

function positiveSeconds(value: number): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export function PersistentAudioLayer(): React.JSX.Element | null {
  const { t } = useI18n();
  const current = useSongRequestStore((state) => state.current);
  const attempt = useSongRequestStore((state) => state.playbackAttempt);
  const target = useSongRequestStore((state) => state.policy.playbackTarget);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const active = current !== null;

  // Auto-Start/Weiterlaufen: hängt am Layer, nicht an der Route — der Layer
  // lebt für die Dauer der App (App.tsx), die Queue aber wechselt ständig.
  useEffect(() => startSongRequestAutoStart(), []);

  useEffect(() => {
    const host = hostRef.current;
    if (!active || !host) return;
    const mount = document.createElement("div");
    host.appendChild(mount);
    let cancelled = false;
    let player: YTPlayer | null = null;
    let ready = false;
    let currentId: string | null = null;
    let started = false;
    let ending = false;
    let intent: boolean | null = null;
    let appliedVolume: number | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function settle(reason?: string): void {
      const state = useSongRequestStore.getState();
      if (cancelled || ending || !state.current || (currentId !== null && state.current.id !== currentId)) return;
      ending = true;
      clearTimeout(timer);
      const transition = reason === undefined ? state.onEnded() : state.onError(reason);
      void transition.catch((err: unknown) => {
        if (cancelled) return;
        useSongRequestStore.setState({ error: err instanceof Error ? err.message : String(err), isPlaying: false });
      });
    }

    /**
     * OBS-Ziel ohne verbundene Quelle (nicht gekoppelt, OBS zu): Der Titel
     * WARTET sichtbar, statt die Warteschlange als „fehlgeschlagen"
     * durchzuspulen. Sobald OBS die Quelle lädt, startet er von selbst.
     */
    function waitingForObs(): boolean {
      if (target !== "obs") return false;
      const obs = player instanceof ObsMusicPlayer ? player : null;
      if (obs && !obs.waitingForSource()) return false;
      const problem = obs?.sourceProblem() ?? "OBS music source is not reachable — is the gateway running?";
      if (!cancelled) useSongRequestStore.setState({ error: problem });
      return true;
    }

    function holdForRetry(error: string): void {
      clearTimeout(timer);
      useSongRequestStore.setState({ error, isPlaying: false });
    }

    function armStartTimeout(): void {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (waitingForObs() || (player instanceof ObsMusicPlayer && player.waitingForStart())) armStartTimeout();
        else if (target === "app") holdForRetry("playback-not-started");
        else settle("playback-not-started");
      }, START_TIMEOUT_MS);
    }

    /** SOLL-Lautstärke anlegen und die IST-Lautstärke des Players zurückmelden. */
    function syncVolume(): void {
      if (cancelled || !ready || !player) return;
      const { volume, confirmPlayerVolume } = useSongRequestStore.getState();
      if (appliedVolume !== volume) {
        appliedVolume = volume;
        player.setVolume(volume);
      }
      // getVolume() ist die einzige Stelle, die behaupten kann, was der Player
      // WIRKLICH spielt — weicht es ab, zeigt die UI den tatsächlichen Wert.
      // (0 ist ein gültiger Wert: stumm — deshalb hier kein positiveSeconds.)
      const actual = player.getVolume();
      if (typeof actual === "number" && Number.isFinite(actual) && actual >= 0) confirmPlayerVolume(actual);
    }

    /** Echte Videolänge nachtragen (oEmbed kennt keine; der Player kennt sie). */
    function syncDuration(): void {
      if (cancelled || !ready || !player) return;
      const state = useSongRequestStore.getState();
      const playing = state.current;
      if (!playing || playing.durationSec !== undefined) return;
      const seconds = positiveSeconds(player.getDuration());
      if (seconds === null) return; // YouTube meldet 0, bis die Metadaten da sind
      void state.reportDuration(playing.id, seconds).catch(() => undefined);
    }

    function sync(): void {
      const { current, isPlaying } = useSongRequestStore.getState();
      if (cancelled || !ready || !player || !current) return;
      syncVolume();
      if (currentId !== current.id) {
        currentId = current.id;
        started = false;
        ending = false;
        intent = isPlaying;
        clearTimeout(timer);
        if (isPlaying) armStartTimeout();
        player.loadVideoById({ videoId: current.videoId });
        if (!isPlaying) player.pauseVideo();
        return;
      }
      if (intent === isPlaying) return;
      intent = isPlaying;
      if (isPlaying) {
        if (!started) armStartTimeout();
        player.playVideo();
      } else {
        clearTimeout(timer);
        player.pauseVideo();
      }
    }

    // Fortschritt für die Player-Anzeige (16.11.2026): 1-s-Poll, solange der
    // Titel läuft — gilt für beide Ziele (YouTube-IFrame und OBS-Adapter).
    const progressTimer = setInterval(() => {
      if (cancelled || !ready || !player || typeof player.getCurrentTime !== "function") return;
      const state = useSongRequestStore.getState();
      if (!state.current || !state.isPlaying) return;
      if (player instanceof ObsMusicPlayer && player.waitingForSource()) {
        const error = player.sourceProblem();
        if (error && state.error !== error) useSongRequestStore.setState({ error });
        return;
      }
      const positionSec = player.getCurrentTime();
      if (typeof positionSec === "number" && Number.isFinite(positionSec)) {
        state.reportProgress(state.current.id, positionSec);
      }
    }, 1_000);

    const unsubscribe = useSongRequestStore.subscribe(sync);
    const notReady = (): void => {
      if (waitingForObs()) timer = setTimeout(notReady, START_TIMEOUT_MS);
      else holdForRetry(PLAYER_NOT_READY);
    };
    timer = setTimeout(notReady, START_TIMEOUT_MS);
    const api: Promise<YTGlobal> =
      target === "obs" ? Promise.resolve(obsPlayerApi()) : (loadAppPlayerApi() as unknown as Promise<YTGlobal>);
    void api.then((YT) => {
      if (cancelled) return;
      player = new YT.Player(mount, {
        width: 320,
        height: 200,
        playerVars: { controls: 1, playsinline: 1, rel: 0 },
        events: {
          onReady: ({ target }: YTPlayerEvent) => {
            if (cancelled) return;
            player = target;
            ready = true;
            useSongRequestStore.getState().setPlayerMounted(true);
            sync();
            syncVolume();
            syncDuration();
          },
          onStateChange: ({ data }: YTPlayerEvent) => {
            const state = useSongRequestStore.getState();
            if (cancelled || ending || state.current?.id !== currentId) return;
            if (data === PLAYING || (data === PAUSED && started)) {
              if (data === PLAYING) {
                started = true;
                if (state.error !== null && isPlaybackError(state.error)) useSongRequestStore.setState({ error: null });
                // Wartehinweis („OBS-Quelle fehlt") ist erledigt, sobald es spielt.
                if (target === "obs" && state.error !== null) useSongRequestStore.setState({ error: null });
              }
              clearTimeout(timer);
              intent = data === PLAYING;
              if (state.isPlaying !== intent) useSongRequestStore.setState({ isPlaying: intent });
              syncDuration();
            } else if (data === ENDED && started) {
              settle();
            }
          },
          onError: ({ data }: YTPlayerEvent) => {
            const reason = typeof data === "string" ? data : "youtube-playback-error (" + data + ")";
            if (!keepsSong(reason)) settle(reason);
            else if (!cancelled && !ending) holdForRetry(reason);
          },
          onAutoplayBlocked: () => {
            if (cancelled) return;
            clearTimeout(timer);
            intent = false;
            holdForRetry("playback-autoplay-blocked");
          },
        },
      });
    }).catch((err: unknown) => {
      const stopped = err instanceof Error && err.message === APP_PLAYER_GATEWAY_STOPPED;
      if (!cancelled) holdForRetry(stopped ? APP_PLAYER_GATEWAY_STOPPED : PLAYER_NOT_READY);
    });

    return () => {
      cancelled = true;
      clearTimeout(timer);
      clearInterval(progressTimer);
      unsubscribe();
      try {
        player?.destroy();
      } catch (err) {
        console.debug("[songrequests] player cleanup failed", err);
      }
      host.replaceChildren();
      useSongRequestStore.getState().setPlayerMounted(false);
    };
  }, [active, target, attempt]);

  useEffect(() => {
    const host = hostRef.current;
    if (!active || target !== "app" || !host) return;
    const surface = host.parentElement?.parentElement;
    if (!surface) return;

    let frame = 0;
    const position = (): void => {
      const slot = surface.querySelector("[data-song-video-slot]");
      const rect = slot?.getBoundingClientRect();
      const visible = rect !== undefined && rect.width > 0 && rect.height > 0;
      host.style.opacity = visible ? "1" : "0";
      host.style.pointerEvents = visible ? "auto" : "none";
      host.inert = !visible;
      if (visible) {
        // Beide Elemente scrollen im selben Container. Deren Abstand bleibt
        // beim Scrollen konstant und braucht keine Korrektur pro Scroll-Event.
        const bounds = surface.getBoundingClientRect();
        host.style.left = `${rect.left - bounds.left}px`;
        host.style.top = `${rect.top - bounds.top}px`;
        host.style.width = `${rect.width}px`;
        host.style.height = `${rect.height}px`;
      }
    };
    const schedule = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(position);
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    const observeLayout = (): void => {
      observer?.disconnect();
      observer?.observe(surface);
      const slot = surface.querySelector("[data-song-video-slot]");
      if (slot) observer?.observe(slot);
      schedule();
    };
    // Route und Tabs ersetzen den Slot. Änderungen im IFrame selbst werden
    // nicht beobachtet; sein DOM liegt in einem eigenen Dokument.
    const mutations = new MutationObserver(observeLayout);
    mutations.observe(surface, { childList: true, subtree: true });
    window.addEventListener("resize", schedule);
    observeLayout();
    return () => {
      cancelAnimationFrame(frame);
      mutations.disconnect();
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [active, target]);

  if (current === null) return null;
  return (
    <aside aria-label={t("dashboard.songQueue.current")} data-testid="persistent-audio-layer">
      {target === "obs" ? (
        <span hidden data-testid="persistent-audio-obs-hint">{t("dashboard.songQueue.playsInObs")}</span>
      ) : null}
      <div ref={hostRef} className={target === "obs" ? "hidden" : "pointer-events-none absolute left-0 top-0 z-10 h-[200px] w-[320px] overflow-hidden rounded-lg opacity-0 [&_iframe]:size-full"} />
    </aside>
  );
}
