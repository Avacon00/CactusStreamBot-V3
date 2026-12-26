/**
 * OBS-Vertrag (§14, §15). WebSocket v5 mit Hello/Identify/Identified-Ablauf.
 * "Verbunden" erst nach Protokollerfolg — ein gespeichertes Passwort ist kein Nachweis.
 */

export const OBS_WEBSOCKET_RPC_VERSION = 1;

/** Name der Browser-Audioquelle für TTS-Ausgabe über OBS (§14). */
export const OBS_TTS_SOURCE_NAME = "Cactus";

export interface ObsSettings {
  host: string;
  /** Default 4455. */
  port: number;
  /** Passwort liegt NIE hier, sondern unter diesem registrierten Secret-Key (§10). */
  passwordSecretKey: "obs.password";
  /** Integration aktiviert (Speichern ≠ Verbinden; Verbinden ohne Neustart, §15). */
  enabled: boolean;
}

export const DEFAULT_OBS_SETTINGS: ObsSettings = {
  host: "127.0.0.1",
  port: 4455,
  passwordSecretKey: "obs.password",
  enabled: false,
};

/** Hello-Payload (Server → Client). */
export interface ObsHello {
  op: 0;
  d: {
    obsWebSocketVersion: string;
    rpcVersion: number;
    authentication?: { challenge: string; salt: string };
  };
}

/** Identify-Payload (Client → Server). */
export interface ObsIdentify {
  op: 1;
  d: {
    rpcVersion: number;
    authentication?: string;
    eventSubscriptions?: number;
  };
}

/** Identified-Payload (Server → Client) — erst hiernach gilt state "connected". */
export interface ObsIdentified {
  op: 2;
  d: { rpcVersion: number; negotiatedRpcVersion: number };
}

/** Browser-Source-Konfiguration für die TTS-Audioquelle "Cactus" (§14/§15). */
export interface BrowserSourceConfig {
  name: string;
  url: string;
  width: number;
  height: number;
  /** Audio über Browserquelle: fps/Restart-Flags konservativ, keine Szenennebenwirkungen. */
  restartWhenActive: boolean;
  shutdownSourceWhenNotVisible: boolean;
}

/**
 * von OBS tatsächlich gekannte Request-Typen (obs-websocket v5, RPC 1).
 *
 * NICHT enthalten — trotz anderer Angaben in der V3-Doku (Verbesserungs-
 * BigPrompt §3.8 nennt „GetStreamStats/GetRuntimeInfo"): beide Requests
 * existieren in obs-websocket 5.x NICHT. Beleg: docs/generated/protocol.md
 * von 5.0.0 und master, je 11 Felder unter `### GetStats`, 0 Treffer für
 * „GetStreamStats"/„GetRuntimeInfo". Ein Request mit erfundenem Namen würde
 * von OBS mit code 204 (UnknownRequestType) abgelehnt — die Statistik wäre
 * ein Knopf ohne Wirkung.
 */
export type ObsRequestType =
  | "GetVersion"
  | "GetSceneList"
  | "GetStreamStatus"
  | "GetSceneItemList"
  | "GetGroupSceneItemList"
  | "GetInputMute"
  | "SetCurrentProgramScene"
  | "SaveReplayBuffer"
  | "GetReplayBufferStatus"
  | "StartReplayBuffer"
  | "GetInputList"
  | "CreateInput"
  /** Vorhandene Quelle als Verweis in eine Szene einfügen (obs-websocket 5.0): sceneName, sourceName, sceneItemEnabled. */
  | "CreateSceneItem"
  | "SetInputSettings"
  | "GetInputSettings"
  | "GetInputDefaultSettings"
  | "PressInputPropertiesButton"
  | "GetInputAudioMonitorType"
  | "SetInputAudioMonitorType"
  /**
   * Statistik über OBS, obs-websocket und die Sitzung (added in v5.0.0):
   * cpuUsage, memoryUsage, availableDiskSpace, activeFps,
   * averageFrameRenderTime, renderSkippedFrames, renderTotalFrames,
   * outputSkippedFrames, outputTotalFrames, webSocketSession*Messages.
   * Bitrate, Verzögerung und ein Durchschn.-FPS liefert dieser Request NICHT.
   */
  | "GetStats"
  /** Aufnahmeordner (obs-websocket 5.0): `recordDirectory` — für den Datenträger in der Systemauslastung. */
  | "GetRecordDirectory";
