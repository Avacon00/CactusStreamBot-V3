/**
 * Soundboard → Stream (§13/§14/§16): Wiedergabe über den vorhandenen
 * Gateway-Audio-Pfad, den OBS als Browserquelle „Cactus" aufnimmt — derselbe
 * Signalweg, den TTS-Routing déjà nutzt (`src/services/tts/routing.ts`
 * `playObsAudio`, Route "audio", Rust `overlay_gateway/audio.rs`).
 *
 * WARUM dieser Weg und kein nativer rodio-Player in Rust:
 * - `rodio = "0.20"` liegt als Abhängigkeit im Cargo.toml, hat aber IM
 *   Rust-Quelltext 0 Aufrufer (grep rodio über src-tauri/src = 0 Treffer).
 *   Option (b) wäre also ein neuer Wiedergabekern mit Geräteauswahl, Loop-
 *   und Formatfragen — inklusive Linux/Audio-Treiber-Matrix, die hier niemand
 *   nativ abnehmen kann.
 * - Der Gateway-Pfad ist dagegen kontrahiert (jobId + claim/playing/done/
 *   failed/stop), in Rust getestet und wird von OBS nachweislich aufgenommen
 *   (reroute_audio=true an der Browserquelle, audio-source.ts).
 * - Kein neuer IPC-Befehl, keine Vertragsänderung: die Route nimmt bereits
 *   wav/mp3/ogg/m4a/flac/webm an (audio.html `mediaTypes`).
 *
 * BETRIEBSFÄLLE (Beleg: V2-Dossier rebuild/11:22 — „Fällt OBS-Quelle aus,
 * muss die UI den Fehler erkennbar darstellen, nicht einfach Ton
 * ‚verschwinden' lassen"):
 * 1. OBS-Routing AUS (`audio.obsRoutingEnabled=false`, Default): „OBS ist
 *    nicht eingerichtet". Der Sound läuft wie bisher im Webview — der
 *    Streamer hört ihn lokal, der Stream nicht. Kein Warnhinweis, weil
 *    nichts versprochen war.
 * 2. OBS-Routing AN: der Sound geht NUR auf die OBS-Quelle (kein
 *    Doppelton — eigenes Mithören ist OBS-Monitoring, §14/§3.8b). Scheitert
 *    der Weg (kein Pairing, Gateway aus, OBS nicht verbunden, Slot belegt,
 *   OBS-seitiger Dekodierfehler), wird das SICHTBAR gemeldet (toast.warning)
 *    UND der Sound läuft trotzdem lokal nach — es verschwindet kein Ton, und
 *    ein Erfolg wird nur gemeldet, wo er wirklich passiert.
 *
 * GRENZE Lautstärke: `sound.volume` gilt nur für die Webview-Wiedergabe. Die
 * Browserquelle hat kein Volumenfeld im Audio-Vertrag, und das Overlay
 * (`src-tauri/assets/overlays/audio.html`) liest keines — auf dem Stream-Pfad
 * entscheidet der OBS-Mixer der Quelle „Cactus". Kein mitschicken einer
 * `volume`-Eigenschaft, die ohnehin ignoriert würde (§07).
 *
 * SLOT: `AudioDelivery` (Rust) hat GENAU EINEN Platz. Ein laufender TTS-Job
 * macht den Soundboard-Sound nicht stumm: hier wird kurz gewartet
 * (SLOT_WAIT_MS), danach gilt Fall 2 (Warnung + lokal). Umgekehrt belegt ein
 * Soundboard-Sound den Slot für seine Dauer — ein in dieser Zeit eingehender
 * TTS-Job wird vom Gateway mit 409 abgelehnt und steht als Fehler SICHTBAR in
 * der TTS-Queue (tts/routing.ts + queue.ts). Das ist die Grenze des
 * gemeinsamen Signalwegs; eine Warteschlange im Gateway wäre die einzige
 * echte Änderung dagegen (offener Punkt im Report).
 */

import { toast } from "@/components/ui/toast";
import { detectAppLang } from "@/i18n/app-language";
import de from "@/languages/de.json";
import en from "@/languages/en.json";
import { bytesToBase64 } from "@/services/tts/providers/local";
import { gatewayService } from "@/services/gateway";
import { obsClient } from "@/services/obs/client";
import { useSettingsStore } from "@/stores/useSettingsStore";

/** Payload-Grenze des Gateway-Audio-Vertrags (audio.rs und audio.html). */
const OBS_AUDIO_MAX_BASE64 = 16_000_000;

/** Mime-Typen, die audio.html tatsächlich akzeptiert (sonst: "audio/wav"-Rate). */
const OBS_SOUND_MIMES: readonly string[] = [
  "audio/wav",
  "audio/mpeg",
  "audio/ogg",
  "audio/webm",
  "audio/mp4",
  "audio/flac",
];

/** Poll-Schritt für Status des Gateway-Audio-Jobs (TTS nutzt 350 ms). */
const STATUS_POLL_MS = 250;
/** Wie lange auf einen freien Audio-Slot gewartet wird, bevor lokal weitergehört wird. */
const SLOT_WAIT_MS = 1_500;
/** Harte Obergrenze: liegt über PLAYBACK_TIMEOUT (180 s) des Gateways. */
const PLAYBACK_BUDGET_MS = 200_000;

/** Aktive Phase eines Gateway-Audio-Jobs (= belegt den einzigen Slot). */
const ACTIVE_STATES: readonly string[] = ["pending", "claimed", "playing"];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Will der Nutzer Audio über OBS? Allein `audio.obsRoutingEnabled` entscheidet
 * (dasselbe Flag, das auch `desiredMonitorType` in use-obs.ts auswertet) —
 * mehrdeutige Zusatzraten über Quellenlisten gibt es nicht.
 */
export function obsSoundRoutingEnabled(): boolean {
  return useSettingsStore.getState().settings?.audio.obsRoutingEnabled === true;
}

/** Von OBS gekanntes Format? Sonst wäre der Stream-Pfad ein Raten auf "audio/wav". */
export function obsSupportsMime(mime: string): boolean {
  return OBS_SOUND_MIMES.includes(mime);
}

export interface ObsSoundRequest {
  /** Nur für die Fehlermeldung sichtbar — das Overlay zeigt keinen Soundnamen. */
  name: string;
  mime: string;
  bytes: Uint8Array;
  /** Einmal, wenn OBS (Overlay) meldet, dass die Wiedergabe läuft. */
  onPlaying?: () => void;
}

export interface ObsSoundPlayback {
  /** Resolve = im Stream gehört (done); Reject = jeder andere Ausgang. */
  finished: Promise<void>;
  /** Nutzerabbruch: job am Gateway stoppen, finished erfüllt sich ohne Fehler. */
  stop(): void;
}

/**
 * Wartet, bis der einzelne Audio-Slot frei ist. `audioStatus()` wirft, wenn
 * Gateway oder Pairing nicht laufen — dieser Wurf ist das ehrliche Signal
 * „OBS-Quelle nicht vorhanden" und wird nach oben durchgereicht.
 */
async function awaitFreeSlot(deadlineAtMs: number, isStopped: () => boolean): Promise<void> {
  for (;;) {
    if (isStopped()) return; // Nutzer hat abgebrochen — nicht weiter auf den Slot warten
    const status = await gatewayService.audioStatus();
    if (!ACTIVE_STATES.includes(status.state)) return;
    if (Date.now() >= deadlineAtMs) {
      throw new Error(
        `the OBS audio source is still playing another job (${status.state}, job ${status.jobId ?? "unknown"})`,
      );
    }
    await sleep(STATUS_POLL_MS);
  }
}

/**
 * Spielt `bytes` über die OBS-Browserquelle. Wirft bei JEDEM Ausgang außer
 * "done" — leerer Payload, zu groß, kein Pairing, Gateway aus, OBS-seitiger
 * Dekodierfehler, Job verdrängt, Timeout. Ein stiller Erfolg ist hier nicht
 * möglich, weil der Erfolg an den Gateway-Status "done" gebunden ist (§08).
 */
export function playSoundOnObsSource(request: ObsSoundRequest): ObsSoundPlayback {
  let settleFinished: (outcome: { ok: true } | { ok: false; error: Error }) => void = () => undefined;
  const finished = new Promise<void>((resolve, reject) => {
    settleFinished = (outcome) => {
      if (outcome.ok) resolve();
      else reject(outcome.error);
    };
  });

  let stopped = false;
  let jobId = "";
  let sawPlaying = false;
  let settled = false;

  const finish = (error?: Error): void => {
    if (settled) return;
    settled = true;
    if (error === undefined) settleFinished({ ok: true });
    else settleFinished({ ok: false, error });
  };

  const run = async (): Promise<void> => {
    if (!obsSupportsMime(request.mime)) {
      throw new Error(
        `the OBS audio source does not know this sound format (${request.mime || "unknown"})`,
      );
    }
    if (!obsClient.isConnected()) {
      throw new Error("OBS is not connected — the audio source would not play");
    }
    const base64 = bytesToBase64(request.bytes);
    if (base64 === "") throw new Error(`sound file is empty: ${request.name}`);
    if (base64.length > OBS_AUDIO_MAX_BASE64) {
      throw new Error(
        `sound too large for the OBS audio source (${base64.length} > ${OBS_AUDIO_MAX_BASE64} base64 chars)`,
      );
    }

    const deadlineAtMs = Date.now() + SLOT_WAIT_MS;
    await awaitFreeSlot(deadlineAtMs, () => stopped);
    if (stopped) return;

    jobId = crypto.randomUUID();
    await gatewayService.publish("audio", {
      action: "play",
      jobId,
      // Kein Label: ein Soundboard-Sound hat keinen sichtbaren Sprecher, und
      // das Overlay schreibt das Feld in die sichtbare Browserquelle.
      label: "",
      mime: request.mime,
      wavBase64: base64,
    });

    const budgetEndsAtMs = Date.now() + PLAYBACK_BUDGET_MS;
    for (;;) {
      if (stopped) return;
      const status = await gatewayService.audioStatus();
      if (stopped) return;
      if (status.jobId !== jobId) {
        throw new Error("the OBS audio job was replaced by another source");
      }
      // Bei sehr kurzen Sounds kann zwischen zwei Abfragen schon das Ende eintreffen.
      if ((status.state === "playing" || status.state === "done") && !sawPlaying) {
        sawPlaying = true;
        try {
          request.onPlaying?.();
        } catch (err) {
          console.warn("[soundboard] onPlaying listener failed", err);
        }
      }
      if (status.state === "done") return;
      if (status.state === "failed" || status.state === "stopped") {
        throw new Error(status.reason ?? `OBS audio stopped (${status.state})`);
      }
      if (Date.now() >= budgetEndsAtMs) {
        throw new Error(`OBS did not confirm the sound within ${PLAYBACK_BUDGET_MS / 1000}s`);
      }
      await sleep(STATUS_POLL_MS);
    }
  };

  void run().then(
    () => finish(),
    (err: unknown) => {
      if (stopped) {
        finish(); // Nutzerstopp ist kein Fehler (gleiche Semantik wie stopAll im Webview)
        return;
      }
      // Abbruch am Gateway, solange der Job noch laufen könnte (eigene
      // Deadline, verdrängt, Verbindungsabruch): den Slot freimachen, damit
      // nicht ein toter Soundboard-Job den nächsten TTS blockiert. Ein
      // abgelehntes stop (Job schon erledigt oder fremd) ist für uns erledigt.
      const id = jobId;
      if (id !== "") {
        void gatewayService.publish("audio", { action: "stop", jobId: id }).catch(() => undefined);
      }
      finish(err instanceof Error ? err : new Error(messageOf(err)));
    },
  );

  return {
    finished,
    stop() {
      if (stopped) return;
      stopped = true;
      const id = jobId;
      if (id !== "") {
        void gatewayService
          .publish("audio", { action: "stop", jobId: id })
          .catch(() => undefined); // Abbruch darf nie einen zweiten Fehler werfen
      }
      finish();
    },
  };
}

/**
 * Meldet einen fehlgeschlagenen Stream-Versuch SICHTBAR und nennt den Grund.
 * Der Text kommt aus den Sprachdateien (Muster: services/audio-output.ts) —
 * Services erfinden keine Nutzerstrings, sie wählen nur den Key.
 */
export function warnStreamFallback(soundName: string, err: unknown): void {
  const strings = detectAppLang() === "de" ? de : en;
  toast.warning(`${strings.soundboard.stream.failed}: ${soundName} — ${messageOf(err)}`);
  console.warn(
    "%s", `[soundboard] "${soundName}" did not reach the stream:`,
    messageOf(err),
  );
}
