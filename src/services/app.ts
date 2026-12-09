/**
 * App-Metainfos & Datenverzeichnisse (§4.6, IPC-Katalog).
 *
 * - `version()` → app_version (ECHTE Versionsinfo aus Rust, keine erfundene).
 * - `path(kind)` → app_paths: absoluter Pfad eines App-Verzeichnisses
 *   (config/media/backup/log — dieselben, die Rust in setup() anlegt).
 * - `openPath(kind)` öffnet das Verzeichnis im Dateimanager des Systems
 *   (plugin-opener; Capability ist auf $APPCONFIG/$APPDATA/$APPLOG und das
 *   mitgelieferte Stream-Deck-Plugin unter $RESOURCE/streamdeck gescopet).
 */

import { openPath as openerOpenPath, openUrl as openerOpenUrl } from "@tauri-apps/plugin-opener";
import type { AppPathKind, AppVersionInfo } from "@cactus/contracts";
import { ipc } from "@/services/ipc";

export const appService = {
  /**
   * Öffnet den ECHTEN Twitch-Chat des Kanals in einem eigenen App-Fenster
   * (oder holt es nach vorn). Einbetten blockiert Twitch in der fertigen App
   * (frame-ancestors), deshalb ein Fenster — ohne IPC-Rechte (16.11.2026).
   */
  openTwitchChatWindow(channel: string): Promise<void> {
    return ipc<void>("twitch_chat_window_open", { channel });
  },

  version(): Promise<AppVersionInfo> {
    return ipc<AppVersionInfo>("app_version");
  },

  factoryReset(): Promise<void> {
    return ipc<void>("app_factory_reset");
  },

  /** Absoluter Pfad eines App-Verzeichnisses. */
  path(kind: AppPathKind): Promise<string> {
    return ipc<string>("app_paths", { kind });
  },

  /**
   * Öffnet ein App-Verzeichnis im Dateimanager. Schlägt ehrlich fehl, wenn
   * der Pfad nicht ermittelt werden kann oder der Opener ablehnt.
   */
  async openPath(kind: AppPathKind): Promise<void> {
    const target = await appService.path(kind);
    await openerOpenPath(target);
  },

  /**
   * Öffnet einen Web-Link im SYSTEMBROWSER (plugin-opener openUrl).
   * `<a target="_blank">` ist im Tauri-WebView unzuverlässig (CSP/
   * Navigation in den WebView statt extern) — deshalb immer dieser Weg.
   * Akzeptiert https sowie lokale Loopback-http-Links (127.0.0.1 / localhost
   * für lokale Overlay-Seiten). Andere Schemata oder fremde http-Ziele
   * werfen ehrlich VOR dem Aufruf (klarere Fehlermeldung als die Capability).
   */
  async openExternalUrl(url: string): Promise<void> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error(`invalid URL: ${url.slice(0, 100)}`);
    }
    const isLocalLoopbackHttp =
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
    if (parsed.protocol !== "https:" && !isLocalLoopbackHttp) {
      throw new Error(`only https or local loopback http links can be opened externally (got ${parsed.protocol})`);
    }
    await openerOpenUrl(parsed.toString());
  },
};
