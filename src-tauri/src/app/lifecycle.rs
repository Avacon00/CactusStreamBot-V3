//! Fenster-Lebenszyklus (Welle 12): Systemtray + abgefangenes Schließen.
//!
//! Contract (`@cactus/contracts`, eingefroren): Rust fängt `CloseRequested` am
//! Hauptfenster ab, verhindert das Schließen, meldet `app://close-requested`
//! mit `{ trayAvailable }` und überlässt dem Renderer die Entscheidung via
//! `app_hide` / `app_quit`. Die Schließ-POLITIK (`app.closeBehavior`) wird hier
//! bewusst weder gelesen noch gedeutet — sie gehört in den Renderer.
//!
//! Warum der 3-Sekunden-Fallback Pflicht ist: ohne ihn wäre die App bei
//! abgestürztem, blockiertem oder noch gar nicht geladenem Webview nicht mehr
//! schließbar — das Fenster ginge zu, niemand antwortete, der Prozess bliebe.
//!
//! Warum `tray_available` kein Deko-Feld ist: „ausblenden" macht die App ohne
//! funktionierenden Tray unerreichbar, während Overlay-Gateway, TTS-Queue und
//! Stream-Verbindungen weiterlaufen. Kein Tray → `app_hide` verweigert und der
//! Fallback beendet die App.
//!
//! „Tray-API erfolgreich" ist nicht „Icon für den Nutzer sichtbar": Auf diesem
//! Host (COSMIC-Session, Start als X11) ist unbelegt, ob ein
//! StatusNotifier-Host das AppIndicator-Icon überhaupt annimmt. Jedes
//! erfolgreiche Ausblenden sendet deshalb zusätzlich den Hinweis aus
//! `notify_hidden` — ohne neue IPC-Fläche, nur über das bereits eingebaute
//! Notification-Plugin.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use serde::Serialize;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{App, AppHandle, Emitter, Manager, Runtime, Window, WindowEvent};

/// Label des Hauptfensters (tauri.conf.json); Overlay-Fenster haben eigene
/// Labels und werden bewusst nicht als „App schließen" behandelt.
pub const MAIN_WINDOW_LABEL: &str = "main";
pub const TRAY_ID: &str = "cactus-main";
pub const MENU_SHOW_ID: &str = "show";
pub const MENU_QUIT_ID: &str = "quit";
/// Spiegelt `APP_CLOSE_EVENT` aus `@cactus/contracts`.
pub const APP_CLOSE_EVENT: &str = "app://close-requested";
pub const TRAY_TOOLTIP: &str = "CactusStreamBot";
/// Frist, die der Renderer für die Schließ-Entscheidung hat.
pub const CLOSE_DECISION_TIMEOUT: Duration = Duration::from_secs(3);
/// Nach dieser Frist wird der Schließen-Wunsch ein zweites Mal gemeldet —
/// `emit` hat keine Queue, ein während des Mounts eintreffendes Event
/// verpufft sonst spurlos (siehe `spawn_close_fallback`).
pub const CLOSE_RE_EMIT_DELAY: Duration = Duration::from_millis(1500);
/// Sprach-Key (Settings-Registry §10); der Wert ist JSON-kodiert.
pub const LANGUAGE_SETTING_KEY: &str = "appearance.language";
/// Hinweis nach dem Ausblenden — nennt beide Wege zurück ins Fenster.
/// (Linux liefert keine Tray-Clicks, bedient wird über das Menü.)
pub const HIDDEN_HINT: &str = "CactusStreamBot läuft im Hintergrund weiter — Fenster zurückholen über das Tray-Menü oder, falls dort nichts erscheint, indem die App ein zweites Mal gestartet wird.";

/// Payload von `APP_CLOSE_EVENT` — serde camelCase = `trayAvailable`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppCloseRequested {
    pub tray_available: bool,
}

/// Was der Fallback tut, wenn der Renderer nicht geantwortet hat.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseAction {
    /// Renderer hat entschieden — nichts tun.
    None,
    /// Ins Tray ausblenden (nur mit funktionierendem Tray tragfähig).
    Hide,
    /// App beenden.
    Quit,
}

/// Reine Fallunterscheidung des Fallbacks — headless testbar, ohne Tauri.
///
/// Restrisiko (bewusst offen, kein gelöster Bug): `tray_available` stammt aus
/// der Tray-API und beweist nicht, dass ein StatusNotifier-Host das Icon
/// annimmt. `Hide` ohne für den Nutzer SICHTBAREN Tray bleibt damit der
/// verbotene Pfad — deshalb verweigert `app_hide` ohne Tray ganz, und jedes
/// erfolgreiche `hide()` meldet den Hinweis aus `notify_hidden` (zweiter
/// Ausweg: die zweite Instanz).
pub fn close_fallback_action(tray_available: bool, answered: bool) -> CloseAction {
    if answered {
        CloseAction::None
    } else if tray_available {
        CloseAction::Hide
    } else {
        CloseAction::Quit
    }
}

/// UI-Sprache, wie sie `appearance.language` kennt (LanguageId = "de" | "en").
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UiLanguage {
    German,
    English,
}

/// Vollständige Liste — die Menütitel-Tabelle muss jeden Eintrag abdecken.
pub const UI_LANGUAGES: [UiLanguage; 2] = [UiLanguage::German, UiLanguage::English];

impl UiLanguage {
    pub fn as_code(self) -> &'static str {
        match self {
            Self::German => "de",
            Self::English => "en",
        }
    }
}

/// Sprachcode → Sprache, über die Tabelle `UI_LANGUAGES` (single source of
/// truth: was hier nicht gelistet ist, gibt es nicht). Unbekannt → Default
/// "de" = `DEFAULT_APPEARANCE.language`, kein Panic.
pub fn language_from_code(code: &str) -> UiLanguage {
    UI_LANGUAGES
        .iter()
        .copied()
        .find(|language| language.as_code().eq_ignore_ascii_case(code))
        .unwrap_or(UiLanguage::German)
}

/// Dekodiert den Settings-Rohwert. `settingsRepo` schreibt JSON-kodiert
/// (`"de"` inklusive Quotes), deshalb wird dekodiert und nie der rohe String
/// verglichen. Fehlender Key, ungültiges JSON, unbekannter Wert → Default "de"
/// (`DEFAULT_APPEARANCE.language`); ein Fehler im Tray-Titel darf nichts blocken.
pub fn language_from_setting_raw(raw: Option<&str>) -> UiLanguage {
    let decoded = raw.and_then(|value| serde_json::from_str::<serde_json::Value>(value).ok());
    match decoded.as_ref().and_then(serde_json::Value::as_str) {
        Some(code) => language_from_code(code),
        None => UiLanguage::German,
    }
}

/// Lokalisiertes Menüpunktpaar des Trays.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuTitles {
    pub show: &'static str,
    pub quit: &'static str,
}

/// Reine Titel-Tabelle: jede Sprache in `UI_LANGUAGES` hat beide Titel.
pub fn menu_titles(language: UiLanguage) -> MenuTitles {
    match language {
        UiLanguage::German => MenuTitles {
            show: "Fenster öffnen",
            quit: "Beenden",
        },
        UiLanguage::English => MenuTitles {
            show: "Open window",
            quit: "Quit",
        },
    }
}

/// Gemanagter Zustand des Lebenszyklus (in `lib.rs` per `manage()`).
#[derive(Debug, Default)]
pub struct LifecycleState {
    tray_available: AtomicBool,
    /// Zählt jeden Schließen-Wunsch und jede Entscheidung. Ein Fallback-Task
    /// handelt nur, wenn seine Generation noch die aktuelle ist — sonst würden
    /// zwei schnelle Schließen-Klicks doppelt entscheiden.
    pending_close_generation: AtomicUsize,
}

impl LifecycleState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set_tray_available(&self, available: bool) {
        self.tray_available.store(available, Ordering::SeqCst);
    }

    pub fn tray_available(&self) -> bool {
        self.tray_available.load(Ordering::SeqCst)
    }

    /// Neuer Schließen-Wunsch: liefert die Generation des zugehörigen Fallbacks.
    pub fn begin_close_request(&self) -> usize {
        self.pending_close_generation
            .fetch_add(1, Ordering::SeqCst)
            .saturating_add(1)
    }

    /// `app_hide`/`app_quit` (oder eine neue Anfrage): offene Fallbacks entwerten.
    pub fn invalidate_pending_close(&self) {
        self.pending_close_generation.fetch_add(1, Ordering::SeqCst);
    }

    pub fn is_pending(&self, generation: usize) -> bool {
        self.pending_close_generation.load(Ordering::SeqCst) == generation
    }
}

/// Die Menüpunkte brauchen wir später, um ihre Titel an die Sprache
/// anzupassen — der Tray selbst wird von Tauri im Resource-Table gehalten.
struct TrayMenuHandles<R: Runtime> {
    show: MenuItem<R>,
    quit: MenuItem<R>,
}

/// Erzeugt den Systemtray. `false` = kein Tray: dann verweigert `app_hide`
/// und der Schließen-Fallback beendet die App (siehe Modul-Kommentar).
pub fn create_tray(app: &App) -> bool {
    let Some(icon) = tray_icon_image(app) else {
        tracing::warn!("kein Tray-Icon verfügbar — App läuft ohne Systemtray");
        return false;
    };

    // Titel zunächst auf Deutsch: die Sprache liegt in der SQLite-Tabelle, deren
    // Migrationen beim Rust-Setup noch nicht gelaufen sein müssen. Asynchroner
    // Nachzug über refresh_menu_titles().
    let titles = menu_titles(UiLanguage::German);
    let Ok(show) = MenuItem::with_id(app, MENU_SHOW_ID, titles.show, true, None::<&str>) else {
        tracing::warn!("Tray-Menüpunkt show konnte nicht angelegt werden — kein Tray");
        return false;
    };
    let Ok(quit) = MenuItem::with_id(app, MENU_QUIT_ID, titles.quit, true, None::<&str>) else {
        tracing::warn!("Tray-Menüpunkt quit konnte nicht angelegt werden — kein Tray");
        return false;
    };
    let Ok(menu) = Menu::with_items(app, &[&show, &quit]) else {
        tracing::warn!("Tray-Menü konnte nicht angelegt werden — kein Tray");
        return false;
    };

    // `build()` läuft inline auf dem Main-Thread und meldet auf Linux einen
    // Fehler, wenn kein StatusNotifier-Host erreichbar ist oder das Icon nicht
    // geschrieben werden kann (tray-icon legt es als Datei in $XDG_RUNTIME_DIR
    // ab). Hier ist der Fehler ein Zustand (Log + `false`), NIE ein `?`:
    // ein Fehler im Tray würde über setup() den App-Start töten, obwohl die
    // App ohne Tray problemlos lauffähig ist (Schließen beendet sie dann).
    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip(TRAY_TOOLTIP)
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_SHOW_ID => show_main_window(app),
            MENU_QUIT_ID => app.exit(0),
            other => tracing::debug!(id = other, "unbekanntes Tray-Menüsignal ignoriert"),
        })
        .build(app);

    match tray {
        Ok(_tray) => {
            app.manage(TrayMenuHandles { show, quit });
            refresh_menu_titles(app.handle());
            true
        }
        Err(err) => {
            tracing::warn!(%err, "Systemtray konnte nicht angelegt werden — kein Tray");
            false
        }
    }
}

/// Tray-Icon: primär das einkompilierte 32x32-PNG (`include_image!` ist
/// compilezeitgeprüft und lagert Rohpixel, AppIndicator-Icons bleiben klein);
/// Fallback ist das Standard-Fenster-Icon. Beides unbrauchbar → `None`.
fn tray_icon_image(app: &App) -> Option<Image<'static>> {
    let embedded = tauri::include_image!("./icons/32x32.png");
    if embedded.width() > 0 && embedded.height() > 0 {
        return Some(embedded);
    }
    tracing::warn!("32x32-Tray-Icon ist leer — Fallback auf das Standard-Fenster-Icon");
    app.default_window_icon().cloned().map(Image::to_owned)
}

/// Holt das Hauptfenster zurück in den Vordergrund.
fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        tracing::warn!("Hauptfenster existiert nicht (mehr) — Tray-Aktion ohne Wirkung");
        return;
    };
    // show() zuerst: ein ausgeblendetes Fenster lässt sich mit unminimize()
    // und set_focus() allein nicht wieder sichtbar machen.
    for (action, result) in [
        ("show", window.show()),
        ("unminimize", window.unminimize()),
        ("set_focus", window.set_focus()),
    ] {
        if let Err(err) = result {
            tracing::warn!(action, %err, "Hauptfenster konnte nicht gehoben werden");
        }
    }
}

/// Meldet nach dem Ausblenden, dass die App ohne sichtbares Fenster weiterläuft.
///
/// Warum das nötig ist: `tray_available` ist eine API-Aussage, kein
/// Erreichbarkeitsbeweis. `TrayIconBuilder::build()` kann `Ok` liefern, obwohl
/// kein StatusNotifier-Host das Icon annimmt (gemessen auf COSMIC/Wayland,
/// Start als X11) — der Nutzer sähe dann ein weggeklicktes Fenster und kein
/// Symbol. Der Hinweis nennt mit der zweiten Instanz auch den Ausweg, der ohne
/// Tray funktioniert (Single-Instance-Handler holt das Fenster zurück).
///
/// Ein Fehler hier wird nur geloggt: Die App läuft bereits, der Hinweis ist
/// Beihilfe und darf das Ausblenden nicht nachträglich scheitern lassen.
pub fn notify_hidden<R: Runtime>(app: &AppHandle<R>) {
    use tauri_plugin_notification::NotificationExt;
    if let Err(err) = app
        .notification()
        .builder()
        .title(TRAY_TOOLTIP)
        .body(HIDDEN_HINT)
        .show()
    {
        tracing::warn!(%err, "Hintergrund-Hinweis konnte nicht angezeigt werden");
    }
}

/// Fenster-Events des Builders. Nur das Schließen des Hauptfensters wird
/// abgefangen; andere Labels (Overlays) bleiben unberührt.
pub fn handle_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    let WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    if window.label() != MAIN_WINDOW_LABEL {
        return;
    }

    // Guard nur im Block: er darf den `api`-Aufruf und den Task-Start nicht
    // überleben (State-Guards sind nicht `Send`).
    let (generation, tray_available) = {
        let Some(state) = window.try_state::<LifecycleState>() else {
            // Ohne Zustand gibt es weder Entscheider noch Fallback: Schließen
            // NICHT verhindern, sonst hängt die App ohne jeden Ausweg.
            tracing::error!("Lebenszyklus-Zustand nicht verwaltet — Schließen wird durchgereicht");
            return;
        };
        (state.begin_close_request(), state.tray_available())
    };

    // `prevent_close()` MUSS hier synchron laufen: `api` ist ein Sender, dessen
    // Empfänger nur während der Ereignis-Auswertung lebt. Ein `api`, das in
    // einen Task/Timer wandert, panics auf dem Main-Thread — deshalb bleibt nur
    // dieser Aufruf im Handler und alles Weitere ist asynchron.
    api.prevent_close();

    if let Err(err) = window.emit(APP_CLOSE_EVENT, AppCloseRequested { tray_available }) {
        tracing::warn!(%err, "close-requested konnte nicht gemeldet werden");
    }
    let app = window.app_handle().clone();
    refresh_menu_titles(&app);
    spawn_close_fallback(app, generation, tray_available);
}

/// Setzt die Tray-Menütitel auf die eingestellte Sprache — fire-and-forget,
/// Fehler werden nur geloggt (fehlender Key/Pool/Tabelle ⇒ "de").
pub fn refresh_menu_titles<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let raw = match crate::db::setting_raw(LANGUAGE_SETTING_KEY).await {
            Ok(raw) => raw,
            // Beim allerersten Start gibt es die Tabelle noch nicht (die Oberfläche legt sie an).
            Err(err) if err.message.contains("no such table") => None,
            Err(err) => {
                tracing::warn!(%err, "Sprache-Einstellung konnte nicht gelesen werden");
                None
            }
        };
        let (show, quit) = {
            let Some(handles) = app.try_state::<TrayMenuHandles<R>>() else {
                return;
            };
            // Klone, damit der Guard den Block nicht überlebt.
            (handles.show.clone(), handles.quit.clone())
        };

        let titles = menu_titles(language_from_setting_raw(raw.as_deref()));
        for (item, text) in [(&show, titles.show), (&quit, titles.quit)] {
            if let Err(err) = item.set_text(text) {
                tracing::warn!(%err, "Tray-Menütitel konnte nicht gesetzt werden");
            }
        }
    });
}

/// Steht die Entscheidung zu dieser Generation noch aus? Ohne verwalteten
/// Zustand wird „offen" zurückgegeben — der Fallback handelt dann ohnehin.
fn close_decision_open<R: Runtime>(app: &AppHandle<R>, generation: usize) -> bool {
    match app.try_state::<LifecycleState>() {
        Some(state) => state.is_pending(generation),
        None => true,
    }
}

/// Fallback nach `CLOSE_DECISION_TIMEOUT` — und meldet den Wunsch vorher once
/// nach.
///
/// Tauris `emit` ist Fire-and-forget ohne Queue oder Replay: Wer das Fenster
/// schließt, während React noch mountet, hat noch keinen Listener, das Event
/// verpufft, und der Fallback würde verstecken bzw. beenden, ohne dass je ein
/// Dialog zu sehen war. `has_js_listener` ist `pub(crate)` und damit von Rust
/// aus nicht prüfbar — also wird nach `CLOSE_RE_EMIT_DELAY` ein zweites Mal
/// gemeldet, solange die Entscheidung aussteht. Der Renderer muss das Event
/// doppelt bekommen dürfen (idempotenter Dialog).
fn spawn_close_fallback<R: Runtime>(app: AppHandle<R>, generation: usize, tray_available: bool) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(CLOSE_RE_EMIT_DELAY).await;
        if close_decision_open(&app, generation) {
            if let Err(err) = app.emit(APP_CLOSE_EVENT, AppCloseRequested { tray_available }) {
                tracing::warn!(%err, "close-requested konnte nicht nachgemeldet werden");
            }
        }
        tokio::time::sleep(CLOSE_DECISION_TIMEOUT - CLOSE_RE_EMIT_DELAY).await;
        // State-Guards werden erst NACH dem Sleep geholt: sie sind nicht `Send`
        // und dürfen keinen Await-Point überleben.
        let answered = match app.try_state::<LifecycleState>() {
            Some(state) => !state.is_pending(generation),
            // Kein Zustand ⇒ kein Entscheider mehr: so tun, als hätte niemand
            // geantwortet — der Action-Pfad entscheidet dann über das
            // mitgegebene `tray_available` (beenden, wenn kein Tray).
            None => {
                tracing::warn!("Lebenszyklus-Zustand fehlt — Fallback handelt ohne Entscheidung");
                false
            }
        };
        match close_fallback_action(tray_available, answered) {
            CloseAction::None => {}
            CloseAction::Hide => match app.get_webview_window(MAIN_WINDOW_LABEL) {
                Some(window) => {
                    // Nur hide(): close()/destroy() würden das Fenster
                    // zerstören, die Window-Map leeren und damit den
                    // Auto-Exit auslösen — obwohl ausblenden das Ziel war.
                    if let Err(err) = window.hide() {
                        tracing::warn!(%err, "Fallback konnte das Hauptfenster nicht ausblenden");
                    } else {
                        notify_hidden(&app);
                    }
                }
                None => tracing::warn!("Fallback fand kein Hauptfenster zum Ausblenden"),
            },
            // app.exit, nie std::process::exit: nur der saubere Exit gibt den
            // Single-Instance-Lock frei, sonst wartet/bricht der nächste Start.
            CloseAction::Quit => app.exit(0),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallback_versteckt_nur_mit_tray_ohne_tray_wird_beendet() {
        assert_eq!(close_fallback_action(true, false), CloseAction::Hide);
        assert_eq!(close_fallback_action(false, false), CloseAction::Quit);
    }

    #[test]
    fn beantwortetes_schliessen_loest_keine_aktion_aus() {
        assert_eq!(close_fallback_action(true, true), CloseAction::None);
        assert_eq!(close_fallback_action(false, true), CloseAction::None);
    }

    #[test]
    fn menue_titel_decken_jede_sprache_vollstaendig_ab() {
        let expected = [
            (UiLanguage::German, ("Fenster öffnen", "Beenden")),
            (UiLanguage::English, ("Open window", "Quit")),
        ];
        for (language, (show, quit)) in expected {
            let titles = menu_titles(language);
            assert_eq!((titles.show, titles.quit), (show, quit));
        }
        // Tabelle ist vollständig: jede gelistete Sprache hat zwei verschiedene,
        // nicht-leere Titel.
        for language in UI_LANGUAGES {
            let titles = menu_titles(language);
            assert!(!titles.show.is_empty() && !titles.quit.is_empty());
            assert_ne!(titles.show, titles.quit);
        }
        // Die Codes spiegeln `LanguageId` ("de" | "en") aus dem Contract, und
        // keine Sprache fehlt in der Liste.
        let codes: Vec<&str> = UI_LANGUAGES
            .iter()
            .copied()
            .map(UiLanguage::as_code)
            .collect();
        assert_eq!(codes, ["de", "en"]);
        assert_eq!(UI_LANGUAGES.len(), 2);
    }

    #[test]
    fn nur_der_letzte_schliessen_wunsch_darf_fallen() {
        let state = LifecycleState::new();
        state.set_tray_available(true);

        let first = state.begin_close_request();
        let second = state.begin_close_request();
        assert_ne!(first, second, "Generationen müssen sich unterscheiden");

        // Der erste Fallback ist überholt, nur der zweite darf noch handeln.
        let first_answered = !state.is_pending(first);
        let second_answered = !state.is_pending(second);
        assert_eq!(
            close_fallback_action(state.tray_available(), first_answered),
            CloseAction::None
        );
        assert_eq!(
            close_fallback_action(state.tray_available(), second_answered),
            CloseAction::Hide
        );

        // app_hide/app_quit entwerten die offene Generation zuerst.
        state.invalidate_pending_close();
        assert!(!state.is_pending(second));
        assert_eq!(
            close_fallback_action(state.tray_available(), !state.is_pending(second)),
            CloseAction::None
        );
    }

    #[test]
    fn sprache_dekodiert_json_und_faellt_auf_de_zurueck() {
        assert_eq!(language_from_setting_raw(None), UiLanguage::German);
        assert_eq!(
            language_from_setting_raw(Some("\"en\"")),
            UiLanguage::English
        );
        assert_eq!(
            language_from_setting_raw(Some("\"de\"")),
            UiLanguage::German
        );
        assert_eq!(
            language_from_setting_raw(Some("\"EN\"")),
            UiLanguage::English
        );
        // Nicht dekodierbar, kein String, unbekannter Wert: immer der Default.
        assert_eq!(language_from_setting_raw(Some("en")), UiLanguage::German);
        assert_eq!(language_from_setting_raw(Some("null")), UiLanguage::German);
        assert_eq!(language_from_setting_raw(Some("42")), UiLanguage::German);
        assert_eq!(
            language_from_setting_raw(Some("\"fr\"")),
            UiLanguage::German
        );
        // Der Code-Layer ist tabellenbasiert: jede gelistete Sprache wird
        // erkannt, alles andere bleibt beim Default.
        for language in UI_LANGUAGES {
            assert_eq!(language_from_code(language.as_code()), language);
        }
        assert_eq!(language_from_code(""), UiLanguage::German);
        assert_eq!(language_from_code("de-DE"), UiLanguage::German);
    }

    #[test]
    fn payload_hat_camel_case_wie_der_contract() {
        let json = serde_json::to_string(&AppCloseRequested {
            tray_available: true,
        })
        .expect("Payload ist serialisierbar");
        assert_eq!(json, r#"{"trayAvailable":true}"#);
    }

    /// Der Hinweis ist die einzige Rückmeldung nach einem `hide()`, dessen Tray
    /// für den Nutzer unsichtbar bleiben kann — er muss beide Rückwege nennen.
    #[test]
    fn hinweis_nennt_beide_rueckwege_zum_fenster() {
        assert!(
            HIDDEN_HINT.contains("Tray"),
            "Hinweis nennt den Tray-Weg nicht: {HIDDEN_HINT}"
        );
        assert!(
            HIDDEN_HINT.contains("zweite"),
            "Hinweis nennt die zweite Instanz nicht: {HIDDEN_HINT}"
        );
    }

    /// Das Nachmelden muss VOR der Entscheidungsfrist liegen: die Restzeit wird
    /// als `TIMEOUT - RE_EMIT` gebildet, und eine zu große Nachmelde-Frist ließe
    /// die Duration-Subtraktion panicieren — jeder Fallback wäre damit tot.
    #[test]
    fn nachmelden_liegt_vor_der_entscheidungsfrist() {
        assert!(CLOSE_RE_EMIT_DELAY < CLOSE_DECISION_TIMEOUT);
        assert!(CLOSE_DECISION_TIMEOUT - CLOSE_RE_EMIT_DELAY > Duration::ZERO);
    }
}
