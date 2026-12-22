/**
 * soundboardService (§13/§16): Dateizugriff + Wiedergabe der Soundboard-Sounds.
 * CRUD liegt im useSoundsStore (soundsRepo/rewardsRepo) — dieser Service tut
 * nur, was die Seite direkt von ihm verlangt (SoundboardPage):
 *
 * - `pathExists` wirft NIE: „nicht bestätigbar" (fehlend ODER außerhalb des
 *   fs-Scopes) = false → die Seite markiert den Sound sichtbar als „missing"
 *   und sperrt Playback (§16: keine Erfolgsanzeige bei fehlender Datei).
 * - `play` resolved am ENDE der Wiedergabe (busy-Zustand der Seite =
 *   Spieldauer). Echte ended/error-Ereignisse, keine simulierte Dauer.
 *   Fehler (Datei nicht lesbar, Dekodierung, Autoplay) werfen ehrlich.
 * - `stopAll` beendet laufende Wiedergaben OHNE Fehler (Nutzeraktion) — auf
 *   BEIDEN Ausgabewegen (Webview-Element und OBS-Audio-Job).
 * - Two output paths, decided by `audio.obsRoutingEnabled` (§14): the OBS
 *   browser-source path (services/soundboard/stream-output.ts — the stream
 *   hears it) or blob playback in the webview (the streamer hears it).
 *   Wiedergabe via Blob + ObjectURL — CSP `media-src blob:` erlaubt das,
 *   data:-URLs für Medien sind es NICHT (tauri.conf.json, eingefroren).
 * - Scheitert der OBS-Weg, wird das SICHTBAR gemeldet und trotzdem lokal
 *   weitergehört; ein stummer Erfolg ist nicht möglich (Detailbegründung,
 *   Betriebsfälle und die Volumen-Grenze stehen in stream-output.ts).
 *
 * Imports are copied into the app's persistent media directory.
 */

import { MAX_CONCURRENT_SOUNDS, type Sound } from "@cactus/contracts";
import { open } from "@tauri-apps/plugin-dialog";
import { exists, readFile } from "@tauri-apps/plugin-fs";
import { ipc } from "@/services/ipc";
import { settingsRepo } from "@/services/database/repositories/settings";
import { applyLocalAudioOutput } from "@/services/audio-output";
import { useSettingsStore } from "@/stores/useSettingsStore";
import {
  obsSoundRoutingEnabled,
  playSoundOnObsSource,
  warnStreamFallback,
} from "./stream-output";

/** Laufende Wiedergaben (stopAll + URL-Cleanup). */
interface ActivePlayback {
  stop: () => void;
}

const activePlaybacks = new Set<ActivePlayback>();

/**
 * Gesamtlautstärke (0–1) aus `soundboard.volume`, multipliziert mit der Lautstärke
 * des einzelnen Sounds. Gilt wie `sound.volume` nur für die Wiedergabe in der App;
 * auf dem OBS-Weg entscheidet der OBS-Mixer (siehe stream-output.ts).
 */
let masterVolume = 1;
let masterLoaded: Promise<void> | null = null;

function clampVolume(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
}

function loadMasterVolume(): Promise<void> {
  masterLoaded ??= Promise.resolve(settingsRepo.getAll?.() ?? {})
    .then((all) => {
      masterVolume = clampVolume((all as Record<string, unknown>)["soundboard.volume"]);
    })
    .catch(() => undefined);
  return masterLoaded;
}
let stopGeneration = 0;

const SOUND_FILE_EXTENSIONS = ["wav", "mp3", "ogg", "oga", "m4a", "flac", "webm"];

export function isSoundFilePath(path: string): boolean {
  const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  return extension !== undefined && SOUND_FILE_EXTENSIONS.includes(extension);
}

/** MIME nach Extension; "" = unbekannt → Browser snofft den Blob (kein MIME-Raten). */
function mimeForPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".ogg") || lower.endsWith(".oga")) return "audio/ogg";
  if (lower.endsWith(".m4a") || lower.endsWith(".mp4")) return "audio/mp4";
  if (lower.endsWith(".flac")) return "audio/flac";
  if (lower.endsWith(".webm")) return "audio/webm";
  return "";
}

/**
 * Wiedergabe im Webview aus bereits gelesenen Bytes. Resolve = Wiedergabe
 * beendet; Reject = erklärbarer Fehler (Dekodierung/Autoplay/Gerät).
 */
function playInWebview(
  sound: Sound,
  bytes: Uint8Array,
  generation: number,
  entry: ActivePlayback,
  onPlaying?: () => void,
): Promise<void> {
  const mime = mimeForPath(sound.path);
  // BlobPart verlangt ArrayBuffer-Backing — Kopie aus dem readFile-Uint8Array.
  const blob = new Blob([new Uint8Array(bytes)], mime === "" ? undefined : { type: mime });
  const url = URL.createObjectURL(blob);
  const el = new Audio(url);
  el.volume = Math.min(1, Math.max(0, sound.volume)) * masterVolume;

  return new Promise<void>((resolve, reject) => {
    let settled = false;

    const cleanup = (): void => {
      el.removeEventListener("ended", onEnded);
      el.removeEventListener("error", onError);
      URL.revokeObjectURL(url);
    };
    function onEnded(): void {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    }
    function onError(): void {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`audio playback failed: ${sound.name}`));
    }
    // stopAll-Pfad: Pause + Resolve — ein Nutzer-Stopp ist kein Fehler.
    entry.stop = () => {
      if (settled) return;
      settled = true;
      el.pause();
      cleanup();
      resolve();
    };

    if (generation !== stopGeneration) {
      entry.stop();
      return;
    }

    el.addEventListener("ended", onEnded);
    el.addEventListener("error", onError);
    void applyLocalAudioOutput(el, useSettingsStore.getState().settings?.audio.outputDeviceId)
      .then(async () => {
        if (settled) return;
        if (generation !== stopGeneration) {
          entry.stop(); // Nutzer hat inzwischen gestoppt — kein Fehler, kein Ton mehr
          return;
        }
        await el.play();
        if (!settled) onPlaying?.();
      })
      .catch((err: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`play() failed: ${err instanceof Error ? err.message : String(err)}`));
      });
  });
}

/**
 * Dauer einer Audiodatei in Millisekunden (aus den Metadaten, ohne Abspielen). `null` = nicht ermittelbar
 * (Datei fehlt, Format ohne Längenangabe, Zeitüberschreitung) — nie eine geschätzte Zahl.
 * `unreadable`: Der Player lehnt die Datei ab (kaputt oder Format ohne Decoder), nicht bloß ohne Längenangabe.
 */
async function probeAudio(path: string): Promise<{ durationMs: number | null; unreadable: boolean }> {
  let url: string | null = null;
  try {
    const bytes = await readFile(path);
    const mime = mimeForPath(path);
    url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], mime === "" ? undefined : { type: mime }));
    const objectUrl = url;
    return await new Promise((resolve) => {
      const el = new Audio();
      el.preload = "metadata";
      const finish = (durationMs: number | null, unreadable = false): void => {
        clearTimeout(timer);
        el.removeAttribute("src");
        el.load();
        resolve({ durationMs, unreadable });
      };
      const timer = setTimeout(() => finish(null), 8_000);
      el.addEventListener(
        "loadedmetadata",
        () => finish(Number.isFinite(el.duration) && el.duration > 0 ? Math.round(el.duration * 1000) : null),
        { once: true },
      );
      el.addEventListener("error", () => finish(null, true), { once: true });
      el.src = objectUrl;
    });
  } catch {
    return { durationMs: null, unreadable: false };
  } finally {
    if (url !== null) URL.revokeObjectURL(url);
  }
}

async function probeDurationMs(path: string): Promise<number | null> {
  return (await probeAudio(path)).durationMs;
}

export const soundboardService = {
  probeAudio,
  probeDurationMs,
  /** Gesamtlautstärke lesen (lädt einmal aus den Einstellungen). */
  async getMasterVolume(): Promise<number> {
    await loadMasterVolume();
    return masterVolume;
  },
  /** Gesamtlautstärke setzen und speichern; gilt ab dem nächsten Sound. */
  async setMasterVolume(value: number): Promise<void> {
    masterVolume = clampVolume(value);
    masterLoaded = Promise.resolve();
    await settingsRepo.setMany([["soundboard.volume", masterVolume]]);
  },
  importSelectedFile(path: string): Promise<string> {
    return ipc<string>("sound_import", { path });
  },
  /** Sound oder Bild für ein OBS-Overlay: Dateien über 32 MiB lehnt der Import ab. */
  importOverlayMedia(path: string): Promise<string> {
    return ipc<string>("sound_import", { path, overlayMedia: true });
  },
  importOverlayVideo(path: string): Promise<string> {
    return ipc<string>("sound_import", { path, overlayVideo: true });
  },
  /** Existenzprüfung — false statt Wurf, damit die UI ehrlich „missing" zeigt. */
  async pathExists(path: string): Promise<boolean> {
    try {
      return await exists(path);
    } catch {
      // Scope-Verletzung/IO-Fehler = Existenz nicht bestätigt → missing (§16).
      return false;
    }
  },

  /**
   * Lädt die Datei und spielt sie auf dem eingestellten Ausgabeweg.
   * Resolve = Wiedergabe vorbei; Reject = erklärbarer Fehler an der Datei bzw.
   * dem lokalen Abspieler. Ein Scheitern des STREAM-Wegs wirft nicht, sondern
   * wird sichtbar gemeldet und lokal überbrückt (Header + stream-output.ts):
   * die Soundboardseite sperrt einen Sound sonst als „missing" ein, obwohl die
   * Datei da ist — die Seite unterscheidet die beiden Fälle nicht.
   */
  async play(sound: Sound, onPlaying?: () => void, options: { allowLocalFallback?: boolean } = {}): Promise<void> {
    if (activePlaybacks.size >= MAX_CONCURRENT_SOUNDS) {
      throw new Error(`too many concurrent sounds (max ${MAX_CONCURRENT_SOUNDS})`);
    }
    const generation = stopGeneration;
    const entry: ActivePlayback = { stop: () => undefined };
    activePlaybacks.add(entry);
    try {
      let bytes: Uint8Array;
      try {
        bytes = await readFile(sound.path);
      } catch (err) {
        if (generation !== stopGeneration) return;
        throw new Error(
          `sound file not readable: ${sound.path} (${err instanceof Error ? err.message : String(err)})`,
        );
      }
      if (generation !== stopGeneration) return;

      if (obsSoundRoutingEnabled()) {
        // Signalweg 2 (§14): Browserquelle „Cactus" — der Stream hört den Sound.
        const mime = mimeForPath(sound.path);
        const playback = playSoundOnObsSource({
          name: sound.name,
          mime,
          bytes,
          ...(onPlaying ? { onPlaying } : {}),
        });
        entry.stop = () => playback.stop();
        try {
          await playback.finished;
          return; // bestätigt im Stream gespielt — kein zweiter Ton im Webview
        } catch (err) {
          if (generation !== stopGeneration) return; // per stopAll beendet
          // Eine bezahlte Prämie darf bei fehlendem Stream-Ton nicht lokal als Erfolg gelten.
          if (options.allowLocalFallback === false) throw err;
          warnStreamFallback(sound.name, err);
          // weiter auf Signalweg 1: trotzdem lokal hören statt schweigen
        }
      }

      await loadMasterVolume();
      await playInWebview(sound, bytes, generation, entry, onPlaying);
    } finally {
      activePlaybacks.delete(entry);
    }
  },

  /** Stoppt alle laufenden Wiedergaben (idempotent, wirft nie). */
  stopAll(): void {
    stopGeneration += 1;
    for (const entry of [...activePlaybacks]) {
      entry.stop();
    }
  },

  /** Dateidialog für Alert-Bilder/GIFs; null = Auswahl abgebrochen (16.11.2026). */
  async pickImageFile(): Promise<string | null> {
    const picked = await open({
      multiple: false,
      filters: [{ name: "Image", extensions: ["gif", "png", "webp", "jpg", "jpeg"] }],
    });
    return typeof picked === "string" ? picked : null;
  },

  async pickOverlayVideo(): Promise<string | null> {
    const picked = await open({
      multiple: false,
      filters: [{ name: "WebM", extensions: ["webm"] }],
    });
    return typeof picked === "string" ? picked : null;
  },

  /** Dateidialog mit Audio-Filter; null = Auswahl abgebrochen. */
  async pickSoundFile(): Promise<string | null> {
    const picked = await open({
      multiple: false,
      filters: [
        { name: "Audio", extensions: SOUND_FILE_EXTENSIONS },
      ],
    });
    return typeof picked === "string" ? picked : null;
  },
};
