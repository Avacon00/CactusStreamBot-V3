use std::{path::Path, process::Command};

use tauri::Url;

use super::{Choice, ChoiceKind};
use crate::IpcError;

struct AppSpec {
    id: &'static str,
    name: &'static str,
    kind: ChoiceKind,
    native_ids: &'static [&'static str],
}

use ChoiceKind::{Browser, Program};

#[cfg(target_os = "linux")]
const APPS: &[AppSpec] = &[
    AppSpec {
        id: "discord",
        name: "Discord",
        kind: Program,
        native_ids: &[
            "discord.desktop",
            "com.discordapp.Discord.desktop",
            "Discord.desktop",
        ],
    },
    AppSpec {
        id: "firefox",
        name: "Firefox",
        kind: Browser,
        native_ids: &[
            "firefox.desktop",
            "org.mozilla.firefox.desktop",
            "firefox_firefox.desktop",
        ],
    },
    AppSpec {
        id: "waterfox",
        name: "Waterfox",
        kind: Browser,
        native_ids: &["waterfox.desktop", "net.waterfox.waterfox.desktop"],
    },
    AppSpec {
        id: "chrome",
        name: "Google Chrome",
        kind: Browser,
        native_ids: &["google-chrome.desktop", "com.google.Chrome.desktop"],
    },
    AppSpec {
        id: "chromium",
        name: "Chromium",
        kind: Browser,
        native_ids: &[
            "chromium.desktop",
            "chromium-browser.desktop",
            "org.chromium.Chromium.desktop",
            "chromium_chromium.desktop",
        ],
    },
    AppSpec {
        id: "brave",
        name: "Brave",
        kind: Browser,
        native_ids: &[
            "brave-browser.desktop",
            "com.brave.Browser.desktop",
            "brave-browser_brave-browser.desktop",
        ],
    },
    AppSpec {
        id: "edge",
        name: "Microsoft Edge",
        kind: Browser,
        native_ids: &["microsoft-edge.desktop", "com.microsoft.Edge.desktop"],
    },
    AppSpec {
        id: "vivaldi",
        name: "Vivaldi",
        kind: Browser,
        native_ids: &["vivaldi-stable.desktop", "com.vivaldi.Vivaldi.desktop"],
    },
    AppSpec {
        id: "opera",
        name: "Opera",
        kind: Browser,
        native_ids: &["opera.desktop", "com.opera.Opera.desktop"],
    },
];

#[cfg(windows)]
const APPS: &[AppSpec] = &[
    AppSpec {
        id: "discord",
        name: "Discord",
        kind: Program,
        native_ids: &["Discord.exe"],
    },
    AppSpec {
        id: "firefox",
        name: "Firefox",
        kind: Browser,
        native_ids: &["firefox.exe", "Mozilla Firefox/firefox.exe"],
    },
    AppSpec {
        id: "chrome",
        name: "Google Chrome",
        kind: Browser,
        native_ids: &["chrome.exe", "Google/Chrome/Application/chrome.exe"],
    },
    AppSpec {
        id: "chromium",
        name: "Chromium",
        kind: Browser,
        native_ids: &["chromium.exe", "Chromium/Application/chrome.exe"],
    },
    AppSpec {
        id: "brave",
        name: "Brave",
        kind: Browser,
        native_ids: &[
            "brave.exe",
            "BraveSoftware/Brave-Browser/Application/brave.exe",
        ],
    },
    AppSpec {
        id: "edge",
        name: "Microsoft Edge",
        kind: Browser,
        native_ids: &["msedge.exe", "Microsoft/Edge/Application/msedge.exe"],
    },
    AppSpec {
        id: "vivaldi",
        name: "Vivaldi",
        kind: Browser,
        native_ids: &["vivaldi.exe", "Vivaldi/Application/vivaldi.exe"],
    },
    AppSpec {
        id: "opera",
        name: "Opera",
        kind: Browser,
        native_ids: &["opera.exe", "Programs/Opera/launcher.exe"],
    },
];

#[cfg(not(any(windows, target_os = "linux")))]
const APPS: &[AppSpec] = &[];

pub(super) fn is_executable(path: &Path) -> bool {
    if !path.is_absolute() || !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(windows)]
    {
        path.extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    }
    #[cfg(not(any(unix, windows)))]
    false
}

pub(super) fn spawn_file(path: &Path, url: Option<&Url>) -> Result<(), IpcError> {
    let mut command = Command::new(path);
    #[cfg(target_os = "linux")]
    if let Some(root) = appimage_root() {
        for (key, value) in appimage_environment(&root, std::env::vars_os()) {
            if let Some(value) = value {
                command.env(key, value);
            } else {
                command.env_remove(key);
            }
        }
    }
    if let Some(url) = url {
        command.arg(url.as_str());
    }
    if let Some(dir) = path.parent() {
        command.current_dir(dir);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW for console executables
    }
    let mut child = command
        .spawn()
        .map_err(|_| IpcError::io("launcher-start-failed"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

pub(super) fn known(id: &str, kind: ChoiceKind) -> bool {
    find_spec(id, kind).is_some()
}

fn find_spec(id: &str, kind: ChoiceKind) -> Option<(&'static AppSpec, &str)> {
    if kind == Program {
        return APPS
            .iter()
            .find(|spec| spec.kind == kind && spec.id == id)
            .map(|spec| (spec, ""));
    }
    let (prefix, installation) = id.split_once(':')?;
    APPS.iter()
        .find(|spec| {
            spec.kind == kind && spec.id == prefix && valid_installation(spec, installation)
        })
        .map(|spec| (spec, installation))
}

pub(super) fn choices() -> Vec<Choice> {
    APPS.iter().flat_map(installed_choices).collect()
}

pub(super) fn launch(id: &str, kind: ChoiceKind, url: Option<&Url>) -> Result<bool, IpcError> {
    let Some((spec, installation)) = find_spec(id, kind) else {
        return Ok(false);
    };
    launch_spec(spec, installation, url)
}

fn choice(spec: &AppSpec, installation: &str, name: String) -> Choice {
    Choice {
        id: if installation.is_empty() {
            spec.id.into()
        } else {
            format!("{}:{installation}", spec.id)
        },
        name,
        kind: spec.kind,
        available: true,
    }
}

#[cfg(target_os = "linux")]
fn appimage_root() -> Option<std::path::PathBuf> {
    std::env::var_os("APPDIR")
        .map(std::path::PathBuf::from)
        .filter(|dir| dir.is_absolute())
}

#[cfg(target_os = "linux")]
fn appimage_environment(
    root: &Path,
    vars: impl IntoIterator<Item = (std::ffi::OsString, std::ffi::OsString)>,
) -> Vec<(std::ffi::OsString, Option<std::ffi::OsString>)> {
    vars.into_iter()
        .filter_map(|(key, value)| {
            let name = key.to_str()?;
            match name {
                "APPDIR" | "APPIMAGE" | "ARGV0" | "OWD" => Some((key, None)),
                "PATH"
                | "LD_LIBRARY_PATH"
                | "XDG_DATA_DIRS"
                | "XDG_CONFIG_DIRS"
                | "GTK_PATH"
                | "GI_TYPELIB_PATH"
                | "GIO_MODULE_DIR"
                | "GIO_EXTRA_MODULES"
                | "GST_PLUGIN_PATH"
                | "GST_PLUGIN_PATH_1_0"
                | "GST_PLUGIN_SYSTEM_PATH_1_0" => {
                    let paths: Vec<_> = std::env::split_paths(&value).collect();
                    let host_paths: Vec<_> = paths
                        .iter()
                        .filter(|path| !path.starts_with(root))
                        .collect();
                    if paths.len() == host_paths.len() {
                        None
                    } else if host_paths.is_empty() {
                        Some((key, None))
                    } else {
                        Some((key, std::env::join_paths(host_paths).ok()))
                    }
                }
                "GTK_DATA_PREFIX"
                | "GTK_EXE_PREFIX"
                | "GTK_IM_MODULE_FILE"
                | "GDK_PIXBUF_MODULE_FILE"
                | "GDK_PIXBUF_MODULEDIR"
                | "GSETTINGS_SCHEMA_DIR"
                | "GST_PLUGIN_SCANNER"
                | "GST_PLUGIN_SCANNER_1_0"
                | "GST_REGISTRY" => Path::new(&value).starts_with(root).then_some((key, None)),
                _ => None,
            }
        })
        .collect()
}

#[cfg(target_os = "linux")]
fn host_launch_context(app: &gio::AppInfo) -> gio::AppLaunchContext {
    use gio::prelude::*;
    use gtk::gdk::{self, prelude::DisplayExtManual};

    let display = gtk::is_initialized_main_thread()
        .then(gdk::Display::default)
        .flatten();
    let context: gio::AppLaunchContext = display
        .as_ref()
        .and_then(gdk::Display::app_launch_context)
        .map(Cast::upcast)
        .unwrap_or_default();

    if let Some(root) = appimage_root() {
        for (key, value) in appimage_environment(&root, std::env::vars_os()) {
            if let Some(value) = value {
                context.setenv(key, value);
            } else {
                context.unsetenv(key);
            }
        }
    }
    // GIO skips startup notification for entries such as Waterfox's Flatpak.
    // Pass the click's Wayland activation token to those launchers explicitly.
    if display.is_some_and(|display| display.backend().is_wayland())
        && app
            .downcast_ref::<gio::DesktopAppInfo>()
            .is_some_and(|entry| !entry.boolean("StartupNotify"))
    {
        if let Some(token) = context.startup_notify_id(app, &[]) {
            context.setenv("XDG_ACTIVATION_TOKEN", token.as_str());
        }
    }
    context
}

pub(super) fn launch_system_browser(_url: &Url) -> Result<bool, IpcError> {
    #[cfg(target_os = "linux")]
    {
        use gio::prelude::AppInfoExt;

        let app = gio::AppInfo::default_for_uri_scheme(_url.scheme())
            .ok_or_else(|| IpcError::io("launcher-start-failed"))?;
        let context = host_launch_context(&app);
        app.launch_uris(&[_url.as_str()], Some(&context))
            .map_err(|_| IpcError::io("launcher-start-failed"))?;
        Ok(true)
    }
    #[cfg(not(target_os = "linux"))]
    Ok(false)
}

#[cfg(target_os = "linux")]
fn valid_installation(spec: &AppSpec, id: &str) -> bool {
    spec.native_ids.contains(&id)
}

#[cfg(target_os = "linux")]
fn desktop(spec: &AppSpec, desktop_id: &str) -> Option<gio::DesktopAppInfo> {
    use gio::prelude::AppInfoExt;
    gio::DesktopAppInfo::new(desktop_id)
        .filter(|app| !app.is_hidden() && (spec.kind == Program || app.supports_uris()))
}

#[cfg(target_os = "linux")]
fn installed_choices(spec: &AppSpec) -> Vec<Choice> {
    if spec.kind == Program {
        return spec
            .native_ids
            .iter()
            .find_map(|id| desktop(spec, id))
            .map(|_| choice(spec, "", spec.name.into()))
            .into_iter()
            .collect();
    }
    let mut installed: Vec<_> = spec
        .native_ids
        .iter()
        .filter(|id| desktop(spec, id).is_some())
        .collect();
    let distinct = installed.len() > 1;
    installed
        .drain(..)
        .map(|id| {
            let name = if distinct {
                format!("{} ({id})", spec.name)
            } else {
                spec.name.into()
            };
            choice(spec, id, name)
        })
        .collect()
}

#[cfg(target_os = "linux")]
fn launch_spec(spec: &AppSpec, installation: &str, url: Option<&Url>) -> Result<bool, IpcError> {
    use gio::prelude::*;
    let selected = if spec.kind == Browser {
        desktop(spec, installation)
    } else {
        spec.native_ids.iter().find_map(|id| desktop(spec, id))
    };
    let Some(app) = selected else {
        return Ok(false);
    };
    let context = host_launch_context(app.upcast_ref());
    let result = match url {
        Some(url) => app.launch_uris(&[url.as_str()], Some(&context)),
        None => app.launch(&[], Some(&context)),
    };
    result
        .map(|()| true)
        .map_err(|_| IpcError::io("launcher-start-failed"))
}

#[cfg(windows)]
fn windows_executable(spec: &AppSpec) -> Option<std::path::PathBuf> {
    use std::path::PathBuf;
    use winreg::{enums::*, RegKey};

    let file = spec.native_ids[0];
    let key = format!(r"Software\Microsoft\Windows\CurrentVersion\App Paths\{file}");
    for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for access in [KEY_READ, KEY_READ | KEY_WOW64_32KEY] {
            if let Ok(root) = RegKey::predef(hive).open_subkey_with_flags(&key, access) {
                if let Ok(raw) = root.get_value::<String, _>("") {
                    let candidate = PathBuf::from(raw.trim().trim_matches('"'));
                    if is_executable(&candidate) {
                        return Some(candidate);
                    }
                }
            }
        }
    }

    if spec.id == "discord" {
        let local = PathBuf::from(std::env::var_os("LOCALAPPDATA")?);
        return std::fs::read_dir(local.join("Discord"))
            .ok()?
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name();
                let version: Vec<u32> = name
                    .to_str()?
                    .strip_prefix("app-")?
                    .split('.')
                    .map(str::parse)
                    .collect::<Result<_, _>>()
                    .ok()?;
                let path = entry.path().join("Discord.exe");
                is_executable(&path).then_some((version, path))
            })
            .max_by(|a, b| a.0.cmp(&b.0))
            .map(|(_, path)| path);
    }

    ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(|root| PathBuf::from(root).join(spec.native_ids[1]))
        .find(|path| is_executable(path))
}

#[cfg(windows)]
fn valid_installation(_spec: &AppSpec, id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[cfg(windows)]
fn executable_id(path: &Path) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(path.as_os_str().as_encoded_bytes()))
}

#[cfg(windows)]
fn installed_choices(spec: &AppSpec) -> Vec<Choice> {
    windows_executable(spec)
        .map(|path| {
            let id = if spec.kind == Browser {
                executable_id(&path)
            } else {
                String::new()
            };
            choice(spec, &id, spec.name.into())
        })
        .into_iter()
        .collect()
}

#[cfg(windows)]
fn launch_spec(spec: &AppSpec, installation: &str, url: Option<&Url>) -> Result<bool, IpcError> {
    let Some(path) = windows_executable(spec) else {
        return Ok(false);
    };
    if spec.kind == Browser && executable_id(&path) != installation {
        return Ok(false);
    }
    spawn_file(&path, url).map(|()| true)
}

#[cfg(not(any(windows, target_os = "linux")))]
fn valid_installation(_spec: &AppSpec, _id: &str) -> bool {
    false
}

#[cfg(not(any(windows, target_os = "linux")))]
fn installed_choices(_spec: &AppSpec) -> Vec<Choice> {
    Vec::new()
}

#[cfg(not(any(windows, target_os = "linux")))]
fn launch_spec(_spec: &AppSpec, _installation: &str, _url: Option<&Url>) -> Result<bool, IpcError> {
    Ok(false)
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn external_launch_preserves_host_environment_but_removes_appimage_paths() {
    let vars = [
        ("APPDIR", "/mnt/cactus"),
        ("PATH", "/mnt/cactus/usr/bin:/usr/local/bin:/usr/bin"),
        (
            "GTK_IM_MODULE_FILE",
            "/mnt/cactus/usr/lib/gtk/immodules.cache",
        ),
        ("XDG_CONFIG_HOME", "/home/creator/.config"),
        ("GI_TYPELIB_PATH", "/opt/host/typelib"),
    ]
    .into_iter()
    .map(|(key, value)| (key.into(), value.into()));
    let overrides: std::collections::HashMap<_, _> =
        appimage_environment(Path::new("/mnt/cactus"), vars)
            .into_iter()
            .collect();
    assert_eq!(overrides.get(std::ffi::OsStr::new("APPDIR")), Some(&None));
    assert_eq!(
        overrides.get(std::ffi::OsStr::new("PATH")),
        Some(&Some("/usr/local/bin:/usr/bin".into()))
    );
    assert_eq!(
        overrides.get(std::ffi::OsStr::new("GTK_IM_MODULE_FILE")),
        Some(&None)
    );
    assert!(!overrides.contains_key(std::ffi::OsStr::new("XDG_CONFIG_HOME")));
    assert!(!overrides.contains_key(std::ffi::OsStr::new("GI_TYPELIB_PATH")));
}
