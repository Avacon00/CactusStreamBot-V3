//! Commit the request before restarting. Apply it in the next process, before
//! the log plugin, SQLite and the main WebView open files in the old profile.

use std::{
    ffi::OsStr,
    fs::{self, OpenOptions},
    io,
    path::{Component, Path, PathBuf},
    time::Duration,
};

use tauri::{plugin::TauriPlugin, AppHandle, Manager, Runtime, WebviewWindow};
use tauri_plugin_autostart::ManagerExt;

use crate::error::IpcError;

struct ResetPaths {
    marker: PathBuf,
    directories: [PathBuf; 5],
}

fn marker_for(config: &Path, identifier: &str) -> PathBuf {
    config.with_file_name(format!(".{identifier}.factory-reset"))
}

impl ResetPaths {
    fn resolve<R: Runtime>(app: &AppHandle<R>) -> Result<Self, IpcError> {
        let resolver = app.path();
        let config = resolver.app_config_dir().map_err(IpcError::io)?;
        let data = resolver.app_data_dir().map_err(IpcError::io)?;
        let local_data = resolver.app_local_data_dir().map_err(IpcError::io)?;
        let cache = resolver.app_cache_dir().map_err(IpcError::io)?;
        let log = resolver.app_log_dir().map_err(IpcError::io)?;
        let marker = marker_for(&config, &app.config().identifier);
        let directories = [config, data, local_data, cache, log];
        if !dedicated(
            &directories,
            OsStr::new(&app.config().identifier),
            crate::portable::is_portable(app.config()),
        ) {
            return Err(IpcError::validation("unexpected factory reset directories"));
        }
        if directories.iter().any(|path| marker.starts_with(path)) {
            return Err(IpcError::validation(
                "factory reset marker is inside the profile",
            ));
        }
        Ok(Self {
            marker,
            directories,
        })
    }
}

/// Accept only directories that belong to the app alone: one named after the bundle identifier each, or in the
/// portable build the single `data` folder next to the executable (cache and logs inside). Never a shared parent,
/// even if a future config overrides the directory paths.
fn dedicated(directories: &[PathBuf; 5], identifier: &OsStr, portable: bool) -> bool {
    let [config, data, local_data, cache, log] = directories;
    let named = |path: &Path, name: &OsStr| {
        path.is_absolute()
            && path.file_name() == Some(name)
            && !path.components().any(|part| part == Component::ParentDir)
    };
    if portable {
        return named(config, OsStr::new("data"))
            && data == config
            && local_data == config
            && *cache == config.join("caches")
            && *log == config.join("logs");
    }
    [config, data, local_data, cache]
        .iter()
        .all(|path| named(path, identifier))
        && (*log == local_data.join("logs") || named(log, identifier))
}

fn pending(marker: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(marker) {
        Ok(metadata) if metadata.is_file() => Ok(true),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid factory reset marker",
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn schedule(marker: &Path) -> io::Result<()> {
    if pending(marker)? {
        return Ok(());
    }
    let parent = marker.parent().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "missing reset marker directory",
        )
    })?;
    fs::create_dir_all(parent)?;
    let staged = marker.with_extension(format!("factory-reset-{}", uuid::Uuid::new_v4()));
    let result = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&staged)
        .and_then(|file| file.sync_all())
        .and_then(|()| fs::rename(&staged, marker));
    if result.is_err() {
        let _ = fs::remove_file(staged);
    }
    result
}

fn remove_profile_directory(path: &Path) -> io::Result<()> {
    // WebView subprocesses may briefly keep files open after a restart on Windows.
    let mut delays = [50, 150, 350, 750].into_iter();
    loop {
        match fs::remove_dir_all(path) {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => match delays.next() {
                Some(ms) if cfg!(windows) => std::thread::sleep(Duration::from_millis(ms)),
                _ => return Err(error),
            },
        }
    }
}

fn clear_profile(paths: &ResetPaths) -> io::Result<()> {
    if !pending(&paths.marker)? {
        return Ok(());
    }
    for directory in &paths.directories {
        remove_profile_directory(directory).map_err(|error| {
            io::Error::new(
                error.kind(),
                format!("reset of {} failed: {error}", directory.display()),
            )
        })?;
    }
    // A failed or interrupted reset remains pending and can be retried.
    fs::remove_file(&paths.marker)
}

pub fn startup<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("factory-reset")
        .setup(|app, _| {
            let config = app.path().app_config_dir().map_err(IpcError::io)?;
            if pending(&marker_for(&config, &app.config().identifier))? {
                let paths = ResetPaths::resolve(app)?;
                // Auch die portable Ausgabe kann einen Autostart-Eintrag haben: er geht mit dem Zurücksetzen weg.
                if app.autolaunch().is_enabled()? {
                    app.autolaunch().disable()?;
                }
                clear_profile(&paths)?;
            }
            Ok(())
        })
        .build()
}

#[tauri::command]
pub fn app_factory_reset(window: WebviewWindow) -> Result<(), IpcError> {
    if window.label() != "main" {
        return Err(IpcError::validation(
            "factory reset requires the main window",
        ));
    }
    let app = window.app_handle();
    let paths = ResetPaths::resolve(app)?;
    schedule(&paths.marker)?;
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Sandbox(PathBuf);

    impl Sandbox {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("cactus-reset-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&root).unwrap();
            Self(root)
        }

        fn paths(&self) -> ResetPaths {
            ResetPaths {
                marker: self.0.join(".cactus.factory-reset"),
                directories: [
                    self.0.join("config"),
                    self.0.join("data"),
                    self.0.join("local-data"),
                    self.0.join("cache"),
                    self.0.join("local-data/logs"),
                ],
            }
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn only_folders_that_belong_to_the_app_alone_may_be_removed() {
        let root = std::env::temp_dir();
        let id = OsStr::new("bot.cactus.test");
        let profile = |base: &str| root.join(base).join("bot.cactus.test");
        let installed = [
            profile("config"),
            profile("data"),
            profile("local"),
            profile("cache"),
            profile("local").join("logs"),
        ];
        assert!(dedicated(&installed, id, false));

        let folder = |data: &Path| {
            [
                data.to_path_buf(),
                data.to_path_buf(),
                data.to_path_buf(),
                data.join("caches"),
                data.join("logs"),
            ]
        };
        let portable = folder(&root.join("app").join("data"));
        assert!(dedicated(&portable, id, true));
        // Die beiden Ausgaben akzeptieren die Ordner der anderen nicht.
        assert!(!dedicated(&portable, id, false));
        assert!(!dedicated(&installed, id, true));
        // Der App-Ordner selbst (mit Programmdatei) wird nie gelöscht.
        assert!(!dedicated(&folder(&root.join("app")), id, true));
    }

    #[test]
    fn only_a_scheduled_reset_removes_the_entire_profile() {
        let sandbox = Sandbox::new();
        let paths = sandbox.paths();
        let files = [
            paths.directories[0].join("cactus.db"),
            paths.directories[0].join("cactus.db-wal"),
            paths.directories[0].join("pairings.json"),
            paths.directories[1].join("backups/local.json"),
            paths.directories[1].join("media/sound.wav"),
            paths.directories[2].join("WebView/Local Storage"),
            paths.directories[3].join("cached-media"),
            paths.directories[4].join("app.log"),
        ];
        for path in &files {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"old profile").unwrap();
        }
        let exported = sandbox.0.join("exported-backup.json");
        fs::write(&exported, b"export").unwrap();

        clear_profile(&paths).unwrap();
        assert!(files.iter().all(|path| path.is_file()));
        schedule(&paths.marker).unwrap();
        schedule(&paths.marker).unwrap();
        assert!(files.iter().all(|path| path.is_file()));

        clear_profile(&paths).unwrap();
        assert!(paths.directories.iter().all(|path| !path.exists()));
        assert!(!paths.marker.exists());
        assert_eq!(fs::read(exported).unwrap(), b"export");
    }

    #[test]
    fn keeps_the_request_pending_after_a_filesystem_error() {
        let sandbox = Sandbox::new();
        let paths = sandbox.paths();
        fs::write(&paths.directories[0], b"blocked profile path").unwrap();
        schedule(&paths.marker).unwrap();

        assert!(clear_profile(&paths).is_err());
        assert!(pending(&paths.marker).unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn removes_links_without_following_them_into_external_data() {
        let sandbox = Sandbox::new();
        let paths = sandbox.paths();
        let external = sandbox.0.join("external");
        fs::create_dir(&external).unwrap();
        fs::write(external.join("source.wav"), b"original").unwrap();
        fs::create_dir(&paths.directories[1]).unwrap();
        std::os::unix::fs::symlink(&external, &paths.directories[0]).unwrap();
        std::os::unix::fs::symlink(&external, paths.directories[1].join("link")).unwrap();
        schedule(&paths.marker).unwrap();

        clear_profile(&paths).unwrap();

        assert_eq!(fs::read(external.join("source.wav")).unwrap(), b"original");
        assert!(paths.directories[0].symlink_metadata().is_err());
    }
}
