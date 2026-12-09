//! Update-Prüfung: nur auf Klick, nie still. Die App fragt die in `plugins.updater` eingetragene Adresse ab,
//! vergleicht die Version und installiert erst nach ausdrücklicher Bestätigung aus der Oberfläche.
//!
//! Vertrauensmodell: Das Plugin prüft die Signatur des Pakets gegen den **eingebrannten öffentlichen Schlüssel**
//! (`plugins.updater.pubkey`), die Adresse muss HTTPS sein, und mit `requireSignedVersion` muss die im Paket
//! mitsignierte Version zur angekündigten passen (kein Zurückspielen älterer, echter Pakete).
//! Ohne eingetragenen Schlüssel wird das Plugin gar nicht erst geladen; die Oberfläche sagt das ehrlich.

use crate::error::IpcError;
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct UpdateState {
    configured: bool,
    pending: Mutex<Option<Update>>,
}

/// Hängt das Updater-Plugin nur ein, wenn die Konfiguration einen Abschnitt `plugins.updater` hat.
/// Das Plugin verlangt dort einen Schlüssel; ohne Abschnitt würde es den App-Start stören.
pub fn init(app: &tauri::App) {
    let configured = app.config().plugins.0.contains_key("updater");
    if configured {
        if let Err(err) = app
            .handle()
            .plugin(tauri_plugin_updater::Builder::new().build())
        {
            tracing::warn!(error = %err, "updater plugin could not be loaded");
            app.manage(UpdateState::default());
            return;
        }
    }
    app.manage(UpdateState {
        configured,
        pending: Mutex::new(None),
    });
}

/// Selbst-Installation geht unter Linux nur im AppImage (Umgebungsvariable `APPIMAGE`); ein `.deb` kann die App
/// nicht selbst ersetzen. Unter Windows und macOS geht sie, außer in der portablen Ausgabe: Der Updater würde
/// dort einen Installer ausführen.
pub fn can_self_install(os: &str, appimage_env: Option<&str>, portable: bool) -> bool {
    !portable
        && match os {
            "linux" => appimage_env.is_some_and(|v| !v.is_empty()),
            _ => true,
        }
}

fn self_install_possible(app: &AppHandle) -> bool {
    can_self_install(
        std::env::consts::OS,
        std::env::var("APPIMAGE").ok().as_deref(),
        crate::portable::is_portable(app.config()),
    )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    configured: bool,
    can_self_install: bool,
    portable: bool,
    current_version: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    current_version: String,
    notes: Option<String>,
    published: Option<String>,
}

/// Fehlerart für die Oberfläche (in der Meldung als `update-<art>:`), damit sie ehrlich übersetzen kann.
fn kind_of(err: &tauri_plugin_updater::Error) -> &'static str {
    use tauri_plugin_updater::Error as E;
    match err {
        E::ReleaseNotFound => "no-release",
        E::Reqwest(_) | E::Network(_) => "network",
        E::Minisign(_) => "signature",
        E::EmptyEndpoints => "not-configured",
        _ => "other",
    }
}

fn fail(err: tauri_plugin_updater::Error) -> IpcError {
    IpcError::provider(format!("update-{}: {err}", kind_of(&err)))
}

#[tauri::command]
pub fn update_status(app: AppHandle, state: tauri::State<'_, UpdateState>) -> UpdateStatus {
    UpdateStatus {
        configured: state.configured,
        can_self_install: self_install_possible(&app),
        portable: crate::portable::is_portable(app.config()),
        current_version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    state: tauri::State<'_, UpdateState>,
) -> Result<Option<UpdateInfo>, IpcError> {
    if !state.configured {
        return Err(IpcError::provider(
            "update-not-configured: no updater key is configured in this build",
        ));
    }
    let updater = app.updater().map_err(fail)?;
    let found = updater.check().await.map_err(fail)?;
    let info = found.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        notes: u.body.clone(),
        published: u.date.map(|d| d.to_string()),
    });
    *state.pending.lock().unwrap_or_else(|p| p.into_inner()) = found;
    Ok(info)
}

/// Lädt das zuletzt gefundene Update, prüft die Signatur und installiert es. Der Neustart ist ein eigener Schritt
/// (`app_restart`), damit die Oberfläche vorher Bescheid sagen kann.
#[tauri::command]
pub async fn update_install(
    app: AppHandle,
    state: tauri::State<'_, UpdateState>,
) -> Result<(), IpcError> {
    if !self_install_possible(&app) {
        return Err(IpcError::validation("update-not-installable: this installation cannot replace itself (install the new package by hand)"));
    }
    let update = state
        .pending
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clone()
        .ok_or_else(|| IpcError::validation("update-none-pending: check for updates first"))?;
    let mut downloaded: u64 = 0;
    let progress_app = app.clone();
    update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk as u64;
                let _ = progress_app.emit(
                    "update://progress",
                    serde_json::json!({ "downloaded": downloaded, "total": total }),
                );
            },
            || {},
        )
        .await
        .map_err(fail)?;
    *state.pending.lock().unwrap_or_else(|p| p.into_inner()) = None;
    Ok(())
}

#[tauri::command]
pub fn app_restart(app: AppHandle) {
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selbst_installation_nur_im_appimage_unter_linux() {
        assert!(can_self_install(
            "linux",
            Some("/home/x/app.AppImage"),
            false
        ));
        assert!(!can_self_install("linux", None, false));
        assert!(!can_self_install("linux", Some(""), false));
        assert!(can_self_install("windows", None, false));
        assert!(can_self_install("macos", None, false));
        assert!(!can_self_install("windows", None, true));
    }

    #[test]
    fn fehlerarten_sind_stabil() {
        use tauri_plugin_updater::Error as E;
        assert_eq!(kind_of(&E::ReleaseNotFound), "no-release");
        assert_eq!(kind_of(&E::Network("x".into())), "network");
        assert_eq!(kind_of(&E::EmptyEndpoints), "not-configured");
        assert_eq!(kind_of(&E::UnsupportedOs), "other");
    }
}
