//! IPC-Commands `app_version`, `app_paths`, `app_hide` und `app_quit`
//! (CONVENTIONS §4.6).
//!
//! - `app_version` liefert ECHTE Werte: Cargo-Paketversion, Tauri-Version und
//!   optional den Build-Commit (via `CACTUS_COMMIT` zur Build-Zeit — kein
//!   erfundener Wert, bei Abwesenheit wird das Feld weggelassen).
//! - `app_paths` validiert den Kind-Parameter (Produktzustand „validation",
//!   kein stiller Default).
//! - `app_hide`/`app_quit` sind die beiden Antworten des Renderers auf
//!   `app://close-requested` (Welle 12). Beide entwerten ZUERST die offene
//!   Schließen-Generation, sonst würde der 3-Sekunden-Fallback zusätzlich
//!   handeln. Ohne Tray verweigert `app_hide` ehrlich: ausblenden machte die
//!   App unerreichbar, während Gateway und TTS-Queue weiterliefen.

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::app::lifecycle::{self, LifecycleState};
use crate::error::IpcError;
use crate::state::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppVersionInfo {
    pub version: String,
    pub tauri: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    /// Portable Ausgabe (Daten neben der Programmdatei, kein Selbst-Update).
    pub portable: bool,
}

#[tauri::command]
pub fn app_version(app: AppHandle) -> Result<AppVersionInfo, IpcError> {
    Ok(AppVersionInfo {
        portable: crate::portable::is_portable(app.config()),
        version: env!("CARGO_PKG_VERSION").to_string(),
        tauri: tauri::VERSION.to_string(),
        commit: option_env!("CACTUS_COMMIT").map(|c| c.to_string()),
    })
}

#[tauri::command]
pub fn app_paths(kind: String, state: State<'_, AppState>) -> Result<String, IpcError> {
    // Eingabe wird in Rust validiert (§10) — unbekannte Art = Fehler, kein Rat.
    let path = state
        .paths
        .by_kind(&kind)
        .ok_or_else(|| IpcError::validation(format!("unknown path kind: {kind}")))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Antwort „ins Tray ausblenden" auf `app://close-requested` (Welle 12).
#[tauri::command]
pub fn app_hide(app: AppHandle, state: State<'_, LifecycleState>) -> Result<(), IpcError> {
    // Zuerst die offene Schließen-Generation entwerten, sonst handelt der
    // 3-Sekunden-Fallback dieselbe Anfrage ein zweites Mal.
    state.invalidate_pending_close();
    if !state.tray_available() {
        // Ehrlicher Zustand statt Blindflug: ohne Tray wäre das Fenster weg und
        // die App über keine UI mehr erreichbar, während Gateway und TTS-Queue
        // weiterlaufen. Marke „tray-unavailable" für das TS-Mapping.
        return Err(IpcError::io(
            "tray-unavailable: the system tray is not available",
        ));
    }
    let window = app
        .get_webview_window(lifecycle::MAIN_WINDOW_LABEL)
        .ok_or_else(|| IpcError::not_found("main window is gone"))?;
    // Nur `hide()`: close()/destroy() leeren die Fenster-Map und lösen den
    // Auto-Exit aus — die App wäre weg, obwohl sie ausblenden sollte.
    window
        .hide()
        .map_err(|err| IpcError::io(format!("window could not be hidden: {err}")))?;
    // Der Hinweis ist Pflicht, kein Deko: `tray_available` ist eine
    // API-Aussage, kein Sichtbarkeitsbeweis (app/lifecycle.rs).
    lifecycle::notify_hidden(&app);
    Ok(())
}

/// Antwort „App beenden" auf `app://close-requested` (Welle 12).
#[tauri::command]
pub fn app_quit(app: AppHandle, state: State<'_, LifecycleState>) -> Result<(), IpcError> {
    // Auch hier gilt: ohne Invalidierung würde der Fallback zusätzlich zünden.
    state.invalidate_pending_close();
    // `app.exit`, nie `std::process::exit`: nur der saubere Exit läuft
    // `cleanup_before_exit` und gibt den Single-Instance-Lock frei — sonst
    // wartet oder bricht der nächste Start.
    app.exit(0);
    Ok(())
}

/// Der Renderer hat die Schließ-Anfrage übernommen (er zeigt den Beenden-
/// Dialog). Ohne diesen Absegner würde der 3-Sekunden-Fallback entscheiden,
/// während die Frage noch auf dem Bildschirm steht — „Abbrechen" wäre damit
/// wirkungslos. Er entwertet nur die offene Generation, Seiteneffekte: keine.
#[tauri::command]
pub fn app_close_ack(state: State<'_, LifecycleState>) -> Result<(), IpcError> {
    state.invalidate_pending_close();
    Ok(())
}
