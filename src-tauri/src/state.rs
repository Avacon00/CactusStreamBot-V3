//! Globaler App-State (Rust-Foundation).
//!
//! `AppPaths` wird einmal in `setup()` aus dem Tauri-Path-Resolver bestimmt
//! und die Verzeichnisse werden angelegt (best-effort, Fehler werden geloggt).
//! Modul-eigene States (Security-Vault, Gateway-Handle, TTS-Jobs) verwalten
//! die jeweiligen Verzeichnis-Module selbst und werden dort gemanaged (§4.7).

use std::path::PathBuf;

use tauri::Manager;

use crate::error::IpcError;

#[derive(Debug, Clone)]
pub struct AppPaths {
    /// App-Konfigurationsverzeichnis (tauri app_config_dir).
    pub config: PathBuf,
    /// Kontrolliertes Medienverzeichnis (Sounds, TTS-Cache): app_data_dir/media.
    pub media: PathBuf,
    /// Backup-Verzeichnis: app_data_dir/backups.
    pub backup: PathBuf,
    /// Log-Verzeichnis (tauri app_log_dir).
    pub log: PathBuf,
    /// Mitgeliefertes Stream-Deck-Plugin (Ressource, nur lesen): resource_dir/streamdeck.
    /// Leer, wenn das Ressourcenverzeichnis nicht ermittelbar ist — `app_paths` meldet das ehrlich.
    pub streamdeck: PathBuf,
}

impl AppPaths {
    pub fn resolve(app: &tauri::App) -> Result<Self, IpcError> {
        let resolver = app.path();
        let config = resolver.app_config_dir().map_err(IpcError::io)?;
        let data = resolver.app_data_dir().map_err(IpcError::io)?;
        let log = resolver.app_log_dir().map_err(IpcError::io)?;
        let media = data.join("media");
        let backup = data.join("backups");
        let streamdeck = resolver
            .resource_dir()
            .map(|dir| dir.join("streamdeck"))
            .unwrap_or_default();

        // Verzeichnisse anlegen — ein einzelner Fehlschlag bricht den Start nicht
        // ab, wird aber geloggt ( Ehrlichkeit beim ersten echten Zugriff).
        for dir in [&config, &media, &backup, &log] {
            if let Err(err) = std::fs::create_dir_all(dir) {
                tracing::warn!(?dir, %err, "app directory could not be created");
            }
        }

        Ok(Self {
            config,
            media,
            backup,
            log,
            streamdeck,
        })
    }

    pub fn by_kind(&self, kind: &str) -> Option<&PathBuf> {
        match kind {
            "config" => Some(&self.config),
            "media" => Some(&self.media),
            "backup" => Some(&self.backup),
            "log" => Some(&self.log),
            "streamdeck" if self.streamdeck.is_dir() => Some(&self.streamdeck),
            _ => None,
        }
    }
}

pub struct AppState {
    pub paths: AppPaths,
}
