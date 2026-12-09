/**
 * IPC-Vertrag Desktop TS ⇄ Rust (CONVENTIONS §4.6).
 *
 * Alle Rust-Commands liefern Result<T, IpcError>. IPC-Eingaben werden zusätzlich
 * in Rust validiert (§10); native Befehle sind über Tauri-Capabilities beschränkt.
 */

export type IpcErrorKind =
  | "validation"
  | "not-found"
  | "locked"
  | "auth"
  | "io"
  | "provider"
  | "timeout"
  | "unknown";

export interface IpcError {
  kind: IpcErrorKind;
  /** Nutzerverständliche Nachricht — Fehler sind sichtbar und wiederholbar, nicht nur console.error (§08). */
  message: string;
  retryable: boolean;
}

export function isIpcError(value: unknown): value is IpcError {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    "message" in value &&
    "retryable" in value
  );
}

/** Vollständiger, fixierter Command-Katalog (Namen sind verbindlich). */
export const IPC_COMMANDS = [
  "app_version",
  "app_paths",
  "app_hide",
  "app_quit",
  "app_close_ack",
  "app_factory_reset",
  "twitch_chat_window_open",
  "launcher_config",
  "launcher_choices",
  "launcher_choose_file",
  "launcher_save",
  "launcher_open",
  "launcher_twitch_manager",
  "db_transaction",
  "security_status",
  "security_enable",
  "security_disable",
  "security_unlock",
  "security_lock",
  "security_change_password",
  "security_encrypt_secret",
  "security_decrypt_secret",
  "security_list_secret_keys",
  "backup_create",
  "backup_list",
  "backup_restore",
  "backup_verify",
  "backup_delete",
  "shorten_url",
  "sound_import",
  "youtube_authorize",
  "youtube_cancel_authorization",
  "tts_list_engines",
  "tts_list_voices",
  "tts_synthesize",
  "tts_cancel",
  "gateway_info",
  "gateway_start",
  "gateway_stop",
  "gateway_pair",
  "gateway_unpair",
  "deck_pairing_start",
  "deck_status",
  "deck_unpair",
  "deck_action_result",
  "update_status",
  "update_check",
  "update_install",
  "app_restart",
  "remote_status",
  "remote_detect_ip",
  "remote_start",
  "remote_stop",
  "remote_set_permissions",
  "remote_pairing_start",
  "remote_sessions",
  "remote_revoke",
  "remote_log",
  "device_keylight_request",
  "device_ulanzi_request",
  "system_stats",
] as const;

export type IpcCommandName = (typeof IPC_COMMANDS)[number];

/**
 * Ergebnis von `gateway_unpair` (§15, Verbessungs-BigPrompt §05/3; Katalog
 * 26 → 27). Rust-Spiegel: `OverlayUnpairDto` in
 * `src-tauri/src/overlay_gateway/commands.rs`. Der Typ liegt hier (und nicht in
 * overlays.ts), weil er ausschließlich an den Command-Namen gebunden ist —
 * `GatewayInfo`/`OverlayPairing` bleiben unverändert in overlays.ts.
 *
 * Ehrlichkeit (§06): „nichts zu entpaaren" ist KEIN Erfolg. Der Command wirft
 * dann `kind: "not-found"` mit der Fehlermarke `GATEWAY_NOT_PAIRED_MARKER`;
 * die UI darf einen lokalen Eintrag nicht als serverseitig entpaart ausgeben.
 * Token liegen serverseitig ausschließlich im Speicher (`GatewayState::tokens`,
 * keine DB-Tabelle) — ein App-Neustart leert die Map, jeder dann noch lokal
 * gespeicherte Token ist wirkungslos (401).
 */
export interface OverlayUnpairResult {
  overlayId: string;
  /** Route, für die der entwertete Token laut Server galt. */
  route: string;
  /** Anzahl entwerteter Token-Einträge (regelfällig 1). */
  removedTokens: number;
}

/**
 * Fehlermarke aus Rust, wenn kein aktiver Token zu dem Overlay existiert
 * (Mapping in `src/services/gateway`, Muster wie `TTS_CANCELLED_MARKER`).
 */
export const GATEWAY_NOT_PAIRED_MARKER = "not-paired";

export type AppPathKind = "config" | "media" | "backup" | "log" | "streamdeck";

/**
 * Transaktions-Vertrag für `db_transaction` (Befund 11.11.).
 *
 * `tauri-plugin-sql` bietet keine Transaktions-API, und der frühere
 * BEGIN/COMMIT-Fallback hatte keine Connection-Affinität — Atomarität war damit
 * nicht gegeben. Die Statements laufen deshalb nativ auf EINER Verbindung
 * (`src-tauri/src/dbtx.rs`), alles oder nichts.
 */
export interface TxStatement {
  sql: string;
  /** Immer gebundene Werte — nie in SQL interpoliert. */
  binds?: Array<string | number | boolean | null>;
  /**
   * Deklarative Bedingung: weicht `rowsAffected` ab, wird die GESAMTE
   * Transaktion zurückgerollt und der Aufrufer erhält einen Fehler. Erlaubt
   * Read-Modify-Write-Guards ohne Verzweigung innerhalb der Transaktion
   * (z. B. „Punkte dürfen nicht negativ werden").
   */
  expectRowsAffected?: number;
}

export interface TxResult {
  rowsAffected: number;
  lastInsertId: number;
  /** Nur bei Abfragen (SELECT/PRAGMA/VALUES/WITH) gesetzt. */
  rows?: Array<Record<string, unknown>>;
}

export interface AppVersionInfo {
  version: string;
  tauri: string;
  commit?: string;
  /** Portable Ausgabe: Daten neben der Programmdatei, kein Selbst-Update. */
  portable?: boolean;
}

/**
 * Fenster-Lebenszyklus (Welle 12): Rust fängt das Schließen-Symbol ab, meldet
 * es dem Renderer und wartet auf eine Entscheidung über `app_hide`/`app_quit`.
 *
 * `trayAvailable` ist keine Dekoration: ohne funktionierenden Tray (Linux ohne
 * AppIndicator, Headless) würde „Fenster ausblenden" die App unerreichbar
 * machen — der Renderer darf die Option dann gar nicht erst anbieten (§06).
 */
export const APP_CLOSE_EVENT = "app://close-requested";

export interface AppCloseRequested {
  trayAvailable: boolean;
}
