//! Update-Prüfung: beim Start oder auf Klick, Installation nur nach Bestätigung. Die App wählt das Manifest zum GitHub-Tag,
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
    pending: Mutex<Option<(Update, String)>>,
    ready: Mutex<Option<(Update, Vec<u8>)>>,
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
        ..Default::default()
    });
}

fn can_self_install(os: &str, appimage_env: Option<&str>, portable: bool) -> bool {
    match os {
        "linux" => !portable && appimage_env.is_some_and(|v| !v.is_empty()),
        "windows" => portable,
        _ => false,
    }
}

fn self_install_possible(app: &AppHandle) -> bool {
    cfg!(target_arch = "x86_64")
        && can_self_install(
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

const REPO: &str = "Avacon00/CactusStreamBot-V3";

fn newest(
    releases: &[serde_json::Value],
    alpha: bool,
) -> Option<(semver::Version, &serde_json::Value)> {
    releases
        .iter()
        .filter_map(|r| {
            if r["draft"] != false {
                return None;
            }
            let v = semver::Version::parse(r["tag_name"].as_str()?.strip_prefix('v')?).ok()?;
            if !v.build.is_empty() {
                return None;
            }
            if v.pre.is_empty() {
                if r["prerelease"] != false {
                    return None;
                }
            } else if !alpha
                || v.pre
                    .as_str()
                    .strip_prefix("alpha.")?
                    .parse::<u64>()
                    .is_err()
            {
                return None;
            }
            Some((v, r))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
}

fn digest_matches(bytes: &[u8], digest: &str) -> bool {
    use sha2::{Digest, Sha256};
    format!("sha256:{:x}", Sha256::digest(bytes)) == digest
}

#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    state: tauri::State<'_, UpdateState>,
    alpha: bool,
) -> Result<Option<UpdateInfo>, IpcError> {
    if !state.configured {
        return Err(IpcError::provider("update-not-configured: no key"));
    }
    let network = |_: reqwest::Error| IpcError::provider("update-network: GitHub");
    let client = reqwest::Client::builder()
        .user_agent("CactusStreamBot-V3")
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(network)?;
    let releases: Vec<serde_json::Value> = client
        .get(format!(
            "https://api.github.com/repos/{REPO}/releases?per_page=100"
        ))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(network)?
        .json()
        .await
        .map_err(network)?;
    let Some((version, r)) = newest(&releases, alpha) else {
        return Err(IpcError::provider("update-no-release: channel empty"));
    };
    if version <= semver::Version::parse(env!("CARGO_PKG_VERSION")).expect("package version") {
        return Ok(None);
    }
    let base = format!("https://github.com/{REPO}/releases/download/v{version}");
    let info = UpdateInfo {
        version: version.to_string(),
        current_version: env!("CARGO_PKG_VERSION").into(),
        notes: r["body"].as_str().map(|t| t.chars().take(5000).collect()),
        published: r["published_at"].as_str().map(String::from),
    };
    if !self_install_possible(&app) {
        return Ok(Some(info));
    }
    let suffix = if cfg!(windows) {
        "windows-x64-portable.zip"
    } else {
        "amd64.AppImage"
    };
    let name = format!("CactusStreamBot_{version}_{suffix}");
    let invalid = || IpcError::validation("update-signature: release metadata");
    let assets = r["assets"].as_array().ok_or_else(invalid)?;
    let digest = assets
        .iter()
        .find(|a| a["name"] == name)
        .and_then(|a| a["digest"].as_str())
        .ok_or_else(invalid)?;
    let target = if cfg!(windows) {
        "windows-x86_64-portable"
    } else {
        "linux-x86_64"
    };
    let updater = app
        .updater_builder()
        .target(target)
        .endpoints(vec![format!("{base}/latest.json")
            .parse()
            .map_err(|_| invalid())?])
        .map_err(fail)?
        .timeout(std::time::Duration::from_secs(180))
        .build()
        .map_err(fail)?;
    let u = updater.check().await.map_err(fail)?.ok_or_else(invalid)?;
    if u.version != info.version || u.download_url.as_str() != format!("{base}/{name}") {
        return Err(invalid());
    }
    *state.pending.lock().unwrap_or_else(|p| p.into_inner()) = Some((u, digest.to_owned()));
    Ok(Some(info))
}

/// Erst prüfen und sichern, nach erneuter Live-Prüfung anwenden oder verwerfen.
#[tauri::command]
pub async fn update_install(
    version: String,
    apply: bool,
    discard: Option<bool>,
    app: AppHandle,
    state: tauri::State<'_, UpdateState>,
) -> Result<(), IpcError> {
    if !self_install_possible(&app) {
        return Err(IpcError::validation("update-not-installable: this installation cannot replace itself (install the new package by hand)"));
    }
    let stale = || IpcError::validation("update-none-pending: check again");
    if apply {
        let (update, bytes) = state
            .ready
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take()
            .filter(|(u, _)| u.version == version)
            .ok_or_else(stale)?;
        if discard.unwrap_or(false) {
            return Ok(());
        }
        #[cfg(windows)]
        let _ = &update;
        #[cfg(windows)]
        return portable_install(&app, &bytes);
        #[cfg(not(windows))]
        return update.install(bytes).map_err(fail);
    }
    let (update, digest) = state
        .pending
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .take()
        .filter(|(u, _)| u.version == version)
        .ok_or_else(stale)?;
    let mut downloaded: u64 = 0;
    let progress_app = app.clone();
    let bytes = update
        .download(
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
    if !digest_matches(&bytes, &digest) {
        return Err(IpcError::validation("update-signature: SHA256 mismatch"));
    }
    use crate::backup::commands::{backup_create, BackupCreateArgs};
    backup_create(
        BackupCreateArgs {
            include_secrets: false,
            password: None,
        },
        app.state(),
    )
    .await?;
    *state.ready.lock().unwrap_or_else(|p| p.into_inner()) = Some((update, bytes));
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
        assert!(!can_self_install("windows", None, false));
        assert!(!can_self_install("macos", None, false));
        assert!(can_self_install("windows", None, true));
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

#[test]
fn channel_and_digest() {
    let rows = serde_json::json!([{"tag_name":"v3.0.0-alpha.9","draft":false,"prerelease":true},{"tag_name":"v3.0.0-alpha.10","draft":false,"prerelease":true},{"tag_name":"v4.0.0","draft":true},{"tag_name":"v2.0.0","draft":false,"prerelease":false},{"tag_name":"v4.0.0-beta.1","draft":false,"prerelease":true}]);
    let r = rows.as_array().unwrap();
    assert_eq!(newest(r, true).unwrap().0.to_string(), "3.0.0-alpha.10");
    assert_eq!(newest(r, false).unwrap().0.to_string(), "2.0.0");
    assert!(newest(&r[..2], false).is_none());
    let digest = "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    assert!(digest_matches(b"abc", digest));
    assert!(!digest_matches(b"abd", digest));
}

#[cfg(windows)]
fn portable_install(app: &AppHandle, bytes: &[u8]) -> Result<(), IpcError> {
    use std::{fs, os::windows::process::CommandExt, process::Command, time::Duration};
    let exe = std::env::current_exe().map_err(IpcError::io)?;
    let root = exe
        .parent()
        .ok_or_else(|| IpcError::validation("missing portable folder"))?;
    if exe.file_name() != Some(std::ffi::OsStr::new("CactusStreamBot.exe")) {
        return Err(IpcError::validation("unexpected portable filename"));
    }
    let stage = root.join(format!(".update-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&stage).map_err(IpcError::io)?;
    fs::write(stage.join("package.zip"), bytes).map_err(IpcError::io)?;
    let shell = std::path::PathBuf::from(
        std::env::var_os("SystemRoot").ok_or_else(|| IpcError::io("missing SystemRoot"))?,
    )
    .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let mut child = Command::new(shell)
        .creation_flags(0x08000000)
        .env("CACTUS_ROOT", root)
        .env("CACTUS_STAGE", &stage)
        .env("CACTUS_PID", std::process::id().to_string())
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            include_str!("portable-update.ps1"),
        ])
        .spawn()
        .map_err(IpcError::io)?;
    for _ in 0..600 {
        if child.try_wait().map_err(IpcError::io)?.is_some() {
            break;
        }
        if stage.join("ready").is_file() {
            app.exit(0);
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
    let _ = fs::remove_dir_all(stage);
    Err(IpcError::io("portable update preparation failed"))
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn signed_fixture_install_and_rollback_guard() {
    // Disposable test key, signing an inert 64-byte ELF header, never used for releases.
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    context
        .config_mut()
        .plugins
        .0
        .insert("updater".into(), config["plugins"]["updater"].clone());
    let app = tauri::test::mock_builder().build(context).unwrap();
    app.handle().plugin(tauri_plugin_updater::Builder::new().pubkey("dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDIxNjNERjI4QUUzNzEwOTgKUldTWUVEZXVLTjlqSVc1VHBUTHZ5ekRQZVp2cmhRVEFZblgybUVkT1p4TDJYcUdMSUFjNUhkWWUK").build()).unwrap();
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("test.AppImage");
    std::fs::write(&path, b"previous").unwrap();
    let updater = app
        .updater_builder()
        .executable_path(&path)
        .target("linux-x86_64")
        .endpoints(vec!["https://example.invalid/latest.json".parse().unwrap()])
        .unwrap()
        .build()
        .unwrap();
    let manifest = |version: &str| serde_json::json!({"version":version,"platforms":{"linux-x86_64":{"url":"https://example.invalid/test.AppImage","signature":"dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTWUVEZXVLTjlqSVFFTjNkdnlSYnptYjZMZ0FrV1l2TTdGNVhpQ2xMd2cyZUVPUFZSVjR1NTJLSzVGV00yT0oyRW0veWloaUw1TkMra2wzTzdqdDlMNFdNTFRtTXpENmdBPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MzE2NjM3CWZpbGU6ZXhhbXBsZQl2ZXJzaW9uOjk5LjAuMC1hbHBoYS45ClNSM0dhSk9GaEVITmd6bGN1dHdNK2ZwOXlDOGduWFAwQ1EyS0ltNnBWeW9Md2FsTG9LWWlVSElJNTlMdXVGUTROd3htcmVZaFN1WXRSVEovZ2IwZ0F3PT0K"}}});
    let mut bytes = [0u8; 64];
    bytes[..4].copy_from_slice(b"\x7fELF");
    let wrong = updater
        .restore_update(manifest("99.0.0-alpha.10"))
        .unwrap()
        .unwrap();
    assert!(wrong.install(bytes).is_err());
    let update = updater
        .restore_update(manifest("99.0.0-alpha.9"))
        .unwrap()
        .unwrap();
    assert!(update.install(b"tampered").is_err());
    assert_eq!(std::fs::read(&path).unwrap(), b"previous");
    update.install(bytes).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
    std::fs::remove_dir_all(dir).unwrap();
}
