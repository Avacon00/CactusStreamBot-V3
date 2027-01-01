//! CactusStreamBot V3 — Rust-Foundation (CONVENTIONS §4.7).
//!
//! - Deklariert ALLE Module und registriert ALLE 33 IPC-Commands aus §4.6 in
//!   `generate_handler![]` (Namen/Pfade verbindlich).
//! - SQLite-Migrationen laufen beim Start über `tauri-plugin-sql` (db.rs).
//! - `db_transaction` liefert echte Atomarität für die Fachdaten-Repos: das
//!   Plugin selbst hat keine Transaktions-API (dbtx.rs, Befund 11.11.).
//! - Overlay-Gateway wird in `setup()` via `overlay_gateway::start_managed`
//!   gestartet (Rust-Foundation: dokumentierter Stub, Server im Modulschritt).
//! - Fenster-Lebenszyklus (Welle 12): Tray wird in `setup()` erzeugt,
//!   `CloseRequested` am Hauptfenster wird abgefangen und als
//!   `app://close-requested` gemeldet; die Schließ-Politik entscheidet der
//!   Renderer über `app_hide`/`app_quit` (app/lifecycle.rs).
//! - `single-instance` ist ZUERST registriert (Tauri-Vorgabe).

mod app;
mod backup;
mod control_input;
mod db;
mod dbtx;
mod devices;
mod error;
mod fs_perms;
mod launcher;
mod local_tts;
mod overlay_gateway;
mod portable;
mod remote_control;
mod security;
mod shorten;
mod soundboard;
mod state;
mod system_stats;
mod timestamps;
mod updates;
mod youtube_oauth;

use tauri::Manager;
use tauri_plugin_autostart::ManagerExt;

pub use error::{IpcError, IpcErrorKind};

/// Panics landen im Protokoll (Datei + Terminal) statt nur auf stderr zu verschwinden. Nur Ort und
/// Meldung, keine Daten aus Anfragen.
fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let location = info
            .location()
            .map(|l| format!("{}:{}", l.file(), l.line()))
            .unwrap_or_else(|| "unbekannt".to_string());
        let message = if let Some(text) = info.payload().downcast_ref::<&str>() {
            (*text).to_string()
        } else if let Some(text) = info.payload().downcast_ref::<String>() {
            text.clone()
        } else {
            "ohne Text".to_string()
        };
        tauri_plugin_log::log::error!("panic bei {location}: {message}");
        previous(info);
    }));
}

/// Start schlägt fehl (Datenbank, Ordner): dem Nutzer einen Dialog zeigen, statt still zu beenden.
fn fail_startup(app: &tauri::App, what: &str, err: &dyn std::fmt::Display) {
    show_start_error(
        app,
        format!("{what}: {err}\n\nDetails stehen im Protokoll (Einstellungen → Protokolle)."),
    );
}

/// Zeigt die Meldung und beendet die App danach. `setup()` muss anschließend mit `Ok` zurückkehren: Der Dialog
/// erscheint erst, wenn die Ereignisschleife läuft; `blocking_show` auf dem Haupt-Thread bliebe für immer hängen.
fn show_start_error(app: &tauri::App, detail: String) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    tauri_plugin_log::log::error!("Start abgebrochen: {detail}");
    // Keine halbe Oberfläche hinter der Meldung, die weiter auf die Datenbank zugreift.
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
        if let Ok(blank) = "about:blank".parse() {
            let _ = window.navigate(blank);
        }
    }
    let handle = app.handle().clone();
    app.dialog()
        .message(format!("CactusStreamBot konnte nicht starten.\n\n{detail}"))
        .title("CactusStreamBot V3")
        .kind(MessageDialogKind::Error)
        .show(move |_| handle.exit(1));
}

/// Stellt im Linux-AppImage sicher, dass WebKitGTK die GStreamer-Systemplugins (`appsink`) findet.
#[cfg(target_os = "linux")]
fn ensure_linux_gstreamer_paths() {
    if std::env::var_os("APPDIR").is_some()
        && std::env::var_os("GST_PLUGIN_SYSTEM_PATH_1_0").is_none()
    {
        let candidates = [
            "/usr/lib/x86_64-linux-gnu/gstreamer-1.0",
            "/usr/lib64/gstreamer-1.0",
            "/usr/lib/gstreamer-1.0",
        ];
        let existing: Vec<&str> = candidates
            .into_iter()
            .filter(|p| std::path::Path::new(p).is_dir())
            .collect();
        if !existing.is_empty() {
            // Sicher vor dem Start jeglicher Threads am Beginn von `run()`.
            std::env::set_var("GST_PLUGIN_SYSTEM_PATH_1_0", existing.join(":"));
        }
    }
}

pub fn run() {
    #[cfg(target_os = "linux")]
    ensure_linux_gstreamer_paths();
    install_panic_hook();
    let mut context = tauri::generate_context!();
    // Nur in der portablen Ausgabe: Datenordner festlegen; ist er unbrauchbar, meldet `setup()` das.
    let start_problem = portable::prepare(context.config_mut());
    tauri::Builder::default()
        // Single-Instance MUSS als erstes Plugin stehen.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // Zweite Instanz → Hauptfenster nach vorn holen. show() zuerst:
            // ein AUSGEBLENDETES Fenster (Tray-Pfad) lässt sich mit
            // unminimize()/set_focus() allein nicht wieder sichtbar machen
            // und wäre sonst über die zweite Instanz nicht erreichbar.
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(app::factory_reset::startup())
        .plugin(
            tauri_plugin_log::Builder::new()
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(5))
                .max_file_size(2 * 1024 * 1024)
                // Ohne Vorgabe loggt das Plugin ab TRACE: jede SQL-Abfrage (mehrere pro Sekunde) und
                // jede HTTP-Verbindung überflutete das Terminal und die Logdatei, Fehler gingen darin unter.
                // Eigener Code: Debug in Entwicklung, Info im Release. Abhängigkeiten nur ab Warnung.
                .level(if cfg!(debug_assertions) {
                    tauri_plugin_log::log::LevelFilter::Debug
                } else {
                    tauri_plugin_log::log::LevelFilter::Info
                })
                .level_for("sqlx", tauri_plugin_log::log::LevelFilter::Warn)
                .level_for("axum", tauri_plugin_log::log::LevelFilter::Warn)
                .level_for("hyper", tauri_plugin_log::log::LevelFilter::Warn)
                .level_for("hyper_util", tauri_plugin_log::log::LevelFilter::Warn)
                .level_for("tungstenite", tauri_plugin_log::log::LevelFilter::Warn)
                .level_for(
                    "tokio_tungstenite",
                    tauri_plugin_log::log::LevelFilter::Warn,
                )
                .clear_targets()
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::Stdout,
                ))
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("cactus-stream-bot".to_string()),
                    },
                ))
                .build(),
        )
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations(db::DB_URL, db::migrations())
                .build(),
        )
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .manage(launcher::LauncherLock::default())
        .setup(move |app| {
            if let Some(problem) = &start_problem {
                show_start_error(app, problem.to_string());
                return Ok(());
            }
            let paths = match state::AppPaths::resolve(app) {
                Ok(paths) => paths,
                Err(err) => {
                    fail_startup(app, "Datenordner nicht verfügbar", &err);
                    return Ok(());
                }
            };
            // Rust-seitiger Pool auf dieselbe SQLite-Datei wie plugin-sql
            // (Security/Backup brauchen nativen Zugriff, §4.7.2/§20).
            if let Err(err) = db::init(&paths.config) {
                fail_startup(app, "Datenbank nicht lesbar", &err);
                return Ok(());
            }
            if portable::is_portable(app.config()) {
                // Vor dem ersten Lesen durch die Oberfläche (Befehle werden erst nach `setup()` bedient).
                let moved = db::pool().and_then(|pool| {
                    tauri::async_runtime::block_on(portable::follow_move(pool, &paths.config))
                        .map_err(IpcError::io)
                });
                if let Err(err) = moved {
                    tauri_plugin_log::log::warn!(
                        "Dateipfade nicht an den neuen Ordner angepasst: {err}"
                    );
                }
                // Der Autostart-Eintrag zeigt auf die Programmdatei. Wurde der Ordner verschoben, zeigt er
                // ins Leere: Ist er an, wird er hier mit dem aktuellen Pfad neu geschrieben.
                if matches!(app.autolaunch().is_enabled(), Ok(true)) {
                    if let Err(err) = app.autolaunch().enable() {
                        tauri_plugin_log::log::warn!("Autostart-Eintrag nicht aktualisiert: {err}");
                    }
                }
            }
            // Zugangsdaten, Datenbank, Backups und Protokolle nur für den angemeldeten Nutzer lesbar machen.
            // Nach `db::init`, damit die Datenbankdatei schon existiert (WAL/SHM erben ihre Rechte).
            for dir in [&paths.config, &paths.backup, &paths.media, &paths.log] {
                fs_perms::harden_tree(dir);
            }
            if let Some(data) = paths.backup.parent() {
                fs_perms::harden_dir_only(data);
            }
            // Overlay-Pairings + Instanz-ID laden, BEVOR der Gateway startet —
            // OBS-URLs überleben so einen App-Neustart (16.11.2026).
            overlay_gateway::pairing_store::init(&paths.config);
            // Alert-Sounds/-Bilder liefert der Gateway aus dem Medienordner aus.
            overlay_gateway::set_media_dir(paths.media.clone());
            app.manage(state::AppState { paths });
            // Lebenszyklus: Der Tray wird VOR dem Zustand erzeugt, damit
            // `tray_available` eine festgestellte Tatsache ist und keine
            // Vermutung — `app_hide` und der Schließen-Fallback entscheiden
            // anhand dieses Flags (app/lifecycle.rs, Welle 12).
            let tray_available = app::lifecycle::create_tray(app);
            let lifecycle = app::lifecycle::LifecycleState::new();
            lifecycle.set_tray_available(tray_available);
            app.manage(lifecycle);
            updates::init(app);
            overlay_gateway::deck::init(app.handle().clone());
            overlay_gateway::start_managed(app.handle());
            Ok(())
        })
        // CloseRequested am Hauptfenster abfangen (app/lifecycle.rs).
        .on_window_event(app::lifecycle::handle_window_event)
        .invoke_handler(tauri::generate_handler![
            // app (§4.6)
            app::commands::app_version,
            app::commands::app_paths,
            app::commands::app_hide,
            app::commands::app_quit,
            app::commands::app_close_ack,
            app::factory_reset::app_factory_reset,
            // Echter Twitch-Chat im eigenen Fenster (16.11.2026)
            app::twitch_chat_window::twitch_chat_window_open,
            launcher::launcher_config,
            launcher::launcher_choices,
            launcher::launcher_choose_file,
            launcher::launcher_save,
            launcher::launcher_open,
            launcher::launcher_twitch_manager,
            // db (§4.6) — echte Transaktionen für die Fachdaten-Repos
            dbtx::db_transaction,
            // security (§4.6/§4.7.2)
            security::commands::security_status,
            security::commands::security_enable,
            security::commands::security_disable,
            security::commands::security_unlock,
            security::commands::security_lock,
            security::commands::security_change_password,
            security::commands::security_encrypt_secret,
            security::commands::security_decrypt_secret,
            security::commands::security_list_secret_keys,
            // backup (§4.6)
            backup::commands::backup_create,
            backup::commands::backup_list,
            backup::commands::backup_restore,
            backup::commands::backup_verify,
            backup::commands::backup_delete,
            shorten::shorten_url,
            soundboard::sound_import,
            youtube_oauth::youtube_authorize,
            youtube_oauth::youtube_cancel_authorization,
            // local_tts (§4.6)
            local_tts::commands::tts_list_engines,
            local_tts::commands::tts_list_voices,
            local_tts::commands::tts_synthesize,
            local_tts::commands::tts_cancel,
            // overlay_gateway (§4.6)
            overlay_gateway::commands::gateway_info,
            overlay_gateway::commands::gateway_start,
            overlay_gateway::commands::gateway_stop,
            overlay_gateway::commands::gateway_pair,
            overlay_gateway::commands::gateway_unpair,
            overlay_gateway::deck::deck_pairing_start,
            overlay_gateway::deck::deck_status,
            overlay_gateway::deck::deck_unpair,
            overlay_gateway::deck::deck_action_result,
            updates::update_status,
            updates::update_check,
            updates::update_install,
            updates::app_restart,
            remote_control::server::remote_status,
            remote_control::server::remote_detect_ip,
            remote_control::server::remote_start,
            remote_control::server::remote_stop,
            remote_control::server::remote_set_permissions,
            remote_control::server::remote_pairing_start,
            remote_control::server::remote_sessions,
            remote_control::server::remote_revoke,
            remote_control::server::remote_log,
            // devices (§16 / Block D SSRF-safe LAN proxy)
            devices::device_keylight_request,
            devices::device_ulanzi_request,
            system_stats::system_stats,
        ])
        .run(context)
        .expect("Fehler beim Start von CactusStreamBot V3");
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn glib_variant_strings_survive_bidirectional_iteration() {
    use gtk::glib::variant::ToVariant;
    let value = vec!["Grün", "", "🌵"].to_variant();
    let mut strings = value.array_iter_str().unwrap();
    assert_eq!(strings.next(), Some("Grün"));
    assert_eq!(strings.next_back(), Some("🌵"));
    assert_eq!(strings.next(), Some(""));
    assert_eq!(strings.next(), None);
}
