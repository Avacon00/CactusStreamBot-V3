//! Local, desktop-only launcher. The renderer can choose IDs or web destinations;
//! an executable path enters the store only through the native file picker.

mod platform;
#[cfg(test)]
mod tests;

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State, Url, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::{state::AppState, IpcError};

#[derive(Default)]
pub struct LauncherLock(Mutex<()>);

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ChoiceKind {
    Program,
    Browser,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    id: String,
    name: String,
    kind: ChoiceKind,
    available: bool,
}

#[derive(Clone, Deserialize, Serialize)]
struct ApprovedFile {
    id: String,
    name: String,
    path: PathBuf,
    kind: ChoiceKind,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Browser {
    System,
    Selected { app_id: String },
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Target {
    App {
        app_id: String,
    },
    Web {
        url: String,
        browser: Option<Browser>,
    },
    Twitch {
        browser: Option<Browser>,
    },
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Icon {
    Discord,
    Instagram,
    X,
    Twitch,
    Youtube,
    Link,
    App,
}

#[derive(Clone, Deserialize, Serialize)]
struct Entry {
    id: String,
    name: String,
    icon: Icon,
    target: Target,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prefs {
    default_browser: Option<Browser>,
    entries: Vec<Entry>,
}

#[derive(Default, Deserialize, Serialize)]
struct LocalData {
    prefs: Prefs,
    files: Vec<ApprovedFile>,
}

fn main_window(window: &WebviewWindow) -> Result<(), IpcError> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(IpcError::auth("launcher-desktop-only"))
    }
}

fn config_file(state: &AppState) -> PathBuf {
    state.paths.config.join("creator-shortcuts.json")
}

fn read_data(path: &Path) -> Result<LocalData, IpcError> {
    match fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(LocalData::default()),
        Err(err) => Err(err.into()),
    }
}

fn write_data(path: &Path, data: &LocalData) -> Result<(), IpcError> {
    let bytes = serde_json::to_vec_pretty(data)?;
    let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    Ok(result?)
}

fn web_url(input: &str) -> Result<Url, IpcError> {
    let invalid = || IpcError::validation("launcher-https-required");
    let url = Url::parse(input.trim()).map_err(|_| invalid())?;
    if url.scheme() == "https"
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none()
    {
        Ok(url)
    } else {
        Err(invalid())
    }
}

fn twitch_manager_url(channel: &str) -> Result<Url, IpcError> {
    if channel.is_empty()
        || channel.len() > 25
        || !channel
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    {
        return Err(IpcError::validation("launcher-twitch-channel"));
    }
    web_url(&format!(
        "https://dashboard.twitch.tv/u/{channel}/stream-manager"
    ))
}

fn known_choice(data: &LocalData, id: &str, kind: ChoiceKind) -> bool {
    platform::known(id, kind)
        || data
            .files
            .iter()
            .any(|file| file.id == id && file.kind == kind)
}

fn validate_prefs(prefs: &Prefs, data: &LocalData) -> Result<(), IpcError> {
    fn browser(data: &LocalData, choice: Option<&Browser>) -> Result<(), IpcError> {
        match choice {
            Some(Browser::Selected { app_id })
                if !known_choice(data, app_id, ChoiceKind::Browser) =>
            {
                Err(IpcError::validation("launcher-browser-missing"))
            }
            _ => Ok(()),
        }
    }

    if prefs.entries.len() > 64 {
        return Err(IpcError::validation("launcher-entry-limit"));
    }
    browser(data, prefs.default_browser.as_ref())?;
    let mut seen = std::collections::HashSet::new();
    for entry in &prefs.entries {
        if entry.id.is_empty()
            || entry.id.len() > 64
            || !seen.insert(&entry.id)
            || entry.name.trim().is_empty()
            || entry.name.chars().count() > 80
        {
            return Err(IpcError::validation("launcher-invalid-entry"));
        }
        match &entry.target {
            Target::App { app_id } if !known_choice(data, app_id, ChoiceKind::Program) => {
                return Err(IpcError::validation("launcher-program-missing"));
            }
            Target::App { .. } => {}
            Target::Web {
                url,
                browser: choice,
            } => {
                web_url(url)?;
                browser(data, choice.as_ref())?;
            }
            Target::Twitch { browser: choice } => browser(data, choice.as_ref())?,
        }
    }
    Ok(())
}

fn open_native(
    data: &LocalData,
    id: &str,
    kind: ChoiceKind,
    url: Option<&Url>,
) -> Result<(), IpcError> {
    let missing = match kind {
        ChoiceKind::Browser => "launcher-browser-missing",
        ChoiceKind::Program => "launcher-program-missing",
    };
    if let Some(approved) = data.files.iter().find(|f| f.id == id && f.kind == kind) {
        if !platform::is_executable(&approved.path) {
            return Err(IpcError::not_found(missing));
        }
        return platform::spawn_file(&approved.path, url);
    }
    if !platform::launch(id, kind, url)? {
        return Err(IpcError::not_found(missing));
    }
    Ok(())
}

fn open_web(
    app: &AppHandle,
    data: &LocalData,
    url: Url,
    browser: Option<&Browser>,
) -> Result<(), IpcError> {
    match browser.or(data.prefs.default_browser.as_ref()) {
        Some(Browser::Selected { app_id }) => {
            open_native(data, app_id, ChoiceKind::Browser, Some(&url))
        }
        Some(Browser::System) | None => {
            if platform::launch_system_browser(&url)? {
                return Ok(());
            }
            app.opener()
                .open_url(url.as_str(), None::<&str>)
                .map_err(|_| IpcError::io("launcher-start-failed"))
        }
    }
}

#[tauri::command]
pub fn launcher_config(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<Prefs, IpcError> {
    main_window(&window)?;
    Ok(read_data(&config_file(&state))?.prefs)
}

#[tauri::command]
pub fn launcher_choices(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<Vec<Choice>, IpcError> {
    main_window(&window)?;
    let mut choices = platform::choices();
    choices.extend(
        read_data(&config_file(&state))?
            .files
            .into_iter()
            .map(|file| Choice {
                id: file.id,
                name: file.name,
                kind: file.kind,
                available: platform::is_executable(&file.path),
            }),
    );
    Ok(choices)
}

#[tauri::command]
pub async fn launcher_choose_file(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    launcher: State<'_, LauncherLock>,
    kind: ChoiceKind,
    title: String,
) -> Result<Option<Choice>, IpcError> {
    main_window(&window)?;
    let file = tauri::async_runtime::spawn_blocking(move || {
        let picker = app.dialog().file().set_parent(&window).set_title(title);
        #[cfg(windows)]
        let picker = picker.add_filter("Windows (*.exe)", &["exe"]);
        picker.blocking_pick_file()
    })
    .await
    .map_err(IpcError::io)?;
    let Some(file) = file else {
        return Ok(None);
    };
    let path = file
        .into_path()
        .map_err(|_| IpcError::validation("launcher-invalid-program"))?
        .canonicalize()
        .map_err(|_| IpcError::validation("launcher-invalid-program"))?;
    if !platform::is_executable(&path) {
        return Err(IpcError::validation("launcher-invalid-program"));
    }
    let _guard = launcher.0.lock().map_err(IpcError::io)?;
    let config = config_file(&state);
    let mut data = read_data(&config)?;
    if let Some(existing) = data.files.iter().find(|f| f.kind == kind && f.path == path) {
        return Ok(Some(Choice {
            id: existing.id.clone(),
            name: existing.name.clone(),
            kind,
            available: true,
        }));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let name = path
        .file_name()
        .ok_or_else(|| IpcError::validation("launcher-invalid-program"))?
        .to_string_lossy()
        .into_owned();
    data.files.push(ApprovedFile {
        id: id.clone(),
        name: name.clone(),
        path,
        kind,
    });
    write_data(&config, &data)?;
    Ok(Some(Choice {
        id,
        name,
        kind,
        available: true,
    }))
}

#[tauri::command]
pub fn launcher_save(
    window: WebviewWindow,
    state: State<'_, AppState>,
    launcher: State<'_, LauncherLock>,
    prefs: Prefs,
) -> Result<Prefs, IpcError> {
    main_window(&window)?;
    let _guard = launcher.0.lock().map_err(IpcError::io)?;
    let file = config_file(&state);
    let mut data = read_data(&file)?;
    validate_prefs(&prefs, &data)?;
    data.prefs = prefs;
    write_data(&file, &data)?;
    Ok(data.prefs)
}

#[tauri::command]
pub fn launcher_open(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    id: String,
    channel: Option<String>,
) -> Result<(), IpcError> {
    main_window(&window)?;
    let data = read_data(&config_file(&state))?;
    let entry = data
        .prefs
        .entries
        .iter()
        .find(|entry| entry.id == id)
        .ok_or_else(|| IpcError::not_found("launcher-entry-missing"))?;
    match &entry.target {
        Target::App { app_id } => open_native(&data, app_id, ChoiceKind::Program, None),
        Target::Web { url, browser } => open_web(&app, &data, web_url(url)?, browser.as_ref()),
        Target::Twitch { browser } => open_web(
            &app,
            &data,
            twitch_manager_url(channel.as_deref().unwrap_or(""))?,
            browser.as_ref(),
        ),
    }
}

#[tauri::command]
pub fn launcher_twitch_manager(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    channel: String,
) -> Result<(), IpcError> {
    main_window(&window)?;
    let data = read_data(&config_file(&state))?;
    open_web(&app, &data, twitch_manager_url(&channel)?, None)
}
