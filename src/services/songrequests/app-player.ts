/**
 * YouTube-Player im App-Fenster (25.11.2026).
 *
 * Die gebaute App läuft unter `tauri://localhost`; eine direkte Einbettung von dort lehnt YouTube
 * mit Fehler 153 ab. Deshalb bettet die App die Gateway-Seite `/player` über `http://localhost`
 * ein. Dieses Modul bietet die Schnittstelle des YouTube-IFrame-Players, die der
 * PersistentAudioLayer nutzt, und spricht per postMessage mit der Seite.
 */

import { gatewayService } from "@/services/gateway";
import { APP_PLAYER_GATEWAY_STOPPED, PLAYER_NOT_READY } from "./playback-errors";

export interface AppPlayerEvents {
  onReady?: (event: { data: number; target: AppFramePlayer }) => void;
  onStateChange?: (event: { data: number; target: AppFramePlayer }) => void;
  onError?: (event: { data: number | string; target: AppFramePlayer }) => void;
  onAutoplayBlocked?: () => void;
}

interface FrameMessage {
  type: "cactus-player-event";
  event: "ready" | "state" | "error" | "blocked" | "status" | "api-failed";
  videoId: string | null;
  data?: number;
  duration?: number;
  position?: number;
  volume?: number;
}

export class AppFramePlayer {
  private readonly frame: HTMLIFrameElement;
  private readonly origin: string;
  private readonly events: AppPlayerEvents;
  private ready = false;
  private videoId: string | null = null;
  private volume = 100;
  private reportedVolume: number | null = null;
  private duration = 0;
  private position = 0;

  constructor(mount: HTMLElement, options: { events?: AppPlayerEvents }, pageUrl: string) {
    this.events = options.events ?? {};
    this.origin = new URL(pageUrl).origin;
    this.frame = document.createElement("iframe");
    this.frame.title = "YouTube";
    this.frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
    this.frame.style.border = "0";
    this.frame.addEventListener("load", () => this.post({ cmd: "init" }));
    window.addEventListener("message", this.receive);
    this.frame.src = pageUrl;
    mount.replaceWith(this.frame);
  }

  loadVideoById({ videoId }: { videoId: string }): void {
    this.videoId = videoId;
    this.duration = 0;
    this.position = 0;
    this.post({ cmd: "load", videoId });
  }

  playVideo(): void {
    this.post({ cmd: "play" });
  }

  pauseVideo(): void {
    this.post({ cmd: "pause" });
  }

  setVolume(volume: number): void {
    this.volume = volume;
    this.reportedVolume = null;
    this.post({ cmd: "volume", volume });
  }

  getVolume(): number {
    return this.reportedVolume ?? this.volume;
  }

  getDuration(): number {
    return this.duration;
  }

  getCurrentTime(): number {
    return this.position;
  }

  destroy(): void {
    window.removeEventListener("message", this.receive);
    this.frame.remove();
  }

  private post(command: Record<string, unknown>): void {
    this.frame.contentWindow?.postMessage({ type: "cactus-player", ...command }, this.origin);
  }

  private readonly receive = (event: MessageEvent): void => {
    if (event.source !== this.frame.contentWindow || event.origin !== this.origin) return;
    const message = event.data as FrameMessage | null;
    if (!message || message.type !== "cactus-player-event") return;
    if (message.event === "ready") {
      if (this.ready) return;
      this.ready = true;
      this.events.onReady?.({ data: -1, target: this });
      return;
    }
    if (message.event === "api-failed") {
      this.events.onError?.({ data: PLAYER_NOT_READY, target: this });
      return;
    }
    // Nachzügler eines früheren Titels dürfen den neuen nicht beenden.
    if (message.videoId !== this.videoId) return;
    if (typeof message.duration === "number") this.duration = message.duration;
    if (typeof message.position === "number") this.position = message.position;
    if (typeof message.volume === "number") this.reportedVolume = message.volume;
    if (message.event === "state" && typeof message.data === "number") {
      this.events.onStateChange?.({ data: message.data, target: this });
    } else if (message.event === "error") {
      this.events.onError?.({ data: message.data ?? PLAYER_NOT_READY, target: this });
    } else if (message.event === "blocked") {
      this.events.onAutoplayBlocked?.();
    }
  };
}

/** Player-Klasse für den Layer; scheitert sichtbar, wenn das lokale Gateway nicht läuft. */
export async function loadAppPlayerApi(): Promise<{
  Player: new (mount: HTMLElement, options: Record<string, unknown>) => AppFramePlayer;
}> {
  const info = await gatewayService.getInfo();
  if (!info.running || !info.baseUrl) throw new Error(APP_PLAYER_GATEWAY_STOPPED);
  const page = new URL("/player", info.baseUrl);
  page.hostname = "localhost";
  return {
    Player: class extends AppFramePlayer {
      constructor(mount: HTMLElement, options: Record<string, unknown>) {
        super(mount, options as { events?: AppPlayerEvents }, page.toString());
      }
    },
  };
}
