//! Medien-Import ins App-Medienverzeichnis: Soundboard-Sounds und (seit
//! 16.11.2026) Alert-Sounds und Alert-Bilder/GIFs. Die Datei wird unter einem
//! neuen `<uuid>.<endung>`-Namen kopiert; genau dieses Muster liefert der
//! Overlay-Gateway unter `/api/media/{datei}` aus.
use std::path::{Path, PathBuf};

/// Erlaubte Endungen im Medienverzeichnis (Audio + Bilder für Alerts).
pub const MEDIA_EXTENSIONS: &[&str] = &[
    "wav", "mp3", "ogg", "oga", "m4a", "mp4", "flac", "webm", "gif", "png", "webp", "jpg", "jpeg",
];

pub(crate) const OVERLAY_MEDIA_MAX_BYTES: u64 = 32 * 1024 * 1024;

use tauri::{AppHandle, State};
use tauri_plugin_fs::FsExt;

use crate::{error::IpcError, state::AppState};

fn media_destination(directory: &Path, source: &Path) -> Result<PathBuf, IpcError> {
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .filter(|value| MEDIA_EXTENSIONS.contains(&value.as_str()))
        .ok_or_else(|| IpcError::validation("unsupported media file extension"))?;
    Ok(directory.join(format!("{}.{extension}", uuid::Uuid::new_v4())))
}

/// Passt die Datei durch die Medienroute des Overlay-Gateways?
fn fits_overlay(bytes: u64) -> bool {
    bytes <= OVERLAY_MEDIA_MAX_BYTES
}

async fn copy_imported_sound(directory: &Path, source: &Path) -> Result<PathBuf, IpcError> {
    let destination = media_destination(directory, source)?;
    if let Err(error) = tokio::fs::copy(source, &destination).await {
        let _ = tokio::fs::remove_file(&destination).await;
        return Err(IpcError::io(error));
    }
    Ok(destination)
}

#[tauri::command]
pub async fn sound_import(
    path: String,
    overlay_video: Option<bool>,
    // Datei für ein OBS-Overlay: Der Gateway liefert nichts über 32 MiB aus.
    overlay_media: Option<bool>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, IpcError> {
    let source = Path::new(&path);
    if !source.is_absolute() || !app.fs_scope().is_allowed(source) {
        return Err(IpcError::validation(
            "select the sound file in the file dialog first",
        ));
    }
    let source = tokio::fs::canonicalize(source)
        .await
        .map_err(IpcError::io)?;
    if !app.fs_scope().is_allowed(&source) {
        return Err(IpcError::validation(
            "sound file is outside the selected path",
        ));
    }
    let metadata = tokio::fs::metadata(&source).await.map_err(IpcError::io)?;
    if !metadata.is_file() {
        return Err(IpcError::validation("select a sound file"));
    }
    if overlay_video == Some(true)
        && (metadata.len() > OVERLAY_MEDIA_MAX_BYTES
            || !source
                .extension()
                .and_then(|value| value.to_str())
                .is_some_and(|value| value.eq_ignore_ascii_case("webm")))
    {
        return Err(IpcError::validation("select a WebM file up to 32 MiB"));
    }
    if overlay_media == Some(true) && !fits_overlay(metadata.len()) {
        return Err(IpcError::validation("file is larger than 32 MiB"));
    }
    let destination = copy_imported_sound(&state.paths.media, &source).await?;
    Ok(destination.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlay_media_limit_matches_the_gateway() {
        assert!(fits_overlay(32 * 1024 * 1024));
        assert!(!fits_overlay(32 * 1024 * 1024 + 1));
    }

    #[tokio::test]
    async fn imported_sound_stays_readable_after_the_original_is_removed() {
        let root = std::env::temp_dir().join(format!("cactus-sound-{}", uuid::Uuid::new_v4()));
        let directory = root.join("app-media");
        tokio::fs::create_dir_all(&directory).await.unwrap();
        let source = root.join("My recording.WAV");
        let bytes = b"fixture audio bytes";
        tokio::fs::write(&source, bytes).await.unwrap();
        let first = copy_imported_sound(&directory, &source).await.unwrap();
        let second = copy_imported_sound(&directory, &source).await.unwrap();
        tokio::fs::remove_file(&source).await.unwrap();
        let imported = tokio::fs::read(&first).await.unwrap();
        tokio::fs::remove_dir_all(&root).await.unwrap();
        assert_eq!(first.parent(), Some(directory.as_path()));
        assert_eq!(first.extension().unwrap(), "wav");
        assert_ne!(first, second);
        assert_eq!(imported, bytes);
        assert!(media_destination(&directory, Path::new("external/readme.txt")).is_err());
    }
}
