//! Overlay-Gateway (§15, CONVENTIONS §4.7/§4.8) — IMPLEMENTIERT.
//!
//! Lokaler Axum-Server auf 127.0.0.1 für Browser-Overlays (OBS) und die
//! Fernbedienungs-Seite `/remote`. Entwurfsentscheidungen:
//!
//! - **Polling statt SSE:** Overlays pollen `/api/state/{route}` mit Backoff
//!   (1s→15s). SSE bräuchte `tokio-stream`/`futures`, die NICHT auf der
//!   eingefrorenen Dep-Liste (§4.7.1) stehen; Briefing/§4.8 verlangen
//!   ausdrücklich Polling + Reconnect mit Backoff. (Die SSE-Erwähnung des
//!   alten Stubs ist damit hinfällig.)
//! - **Token nur als sha256-hex:** Pairing-Token werden serverseitig
//!   ausschließlich als Hash-Schlüssel gehalten; der Klartext existiert
//!   genau einmal im Ergebnis von `gateway_pair`. Token sind
//!   capability-gebundene Zufalls-IDs für localhost, KEINE App-Secrets.
//! - **Entpaaren = Löschen aus der Map:** `gateway_unpair` entfernt den
//!   Eintrag über `TokenEntry::overlay_id` (revoke_tokens_by_overlay). Nichts
//!   zu entpaaren ist ein FEHLER (`not-found`, Marke "not-paired"), kein
//!   stiller Erfolg (§06). `gateway_pair` rotiert: der Vorgänger-Token
//!   derselben Route wird mit entwertet, damit „Neu koppeln" keine
//!   unerreichbare Token-Leiche hinterlässt.
//! - **Remote-Ausnahme (dokumentiert):** Ein Token mit route="remote" gilt
//!   für ALLE Routen (Fernbedienung), Capability-Grenze ist die statische
//!   Matrix der ZIELROUTE (Schnittmenge in `server::effective_capabilities`).
//! - **Restriktives CORS + Origin-Check:** exakte App-Ursprungs-Allowlist
//!   (Tauri-WebView produktiv + Dev-Server), keine Wildcards, keine
//!   Credentials; zusätzlicher Origin-Check auf Control-POSTs. Nötig, weil
//!   das App-WebView den Publish-Pfad `POST /api/control/{route}` cross-origin
//!   nutzt (Overlay-Zustände + Test-Alerts). CORS allein ist niemals
//!   Authentifizierung — das Token bleibt für jeden Zugriff Pflicht.
//! - **run_id-Guard:** Der Serve-Task setzt den State nur zurück, wenn die
//!   run_id unverändert ist (Stop→Start-Race darf keinen frischen Lauf
//!   als gestoppt markieren).

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard, OnceLock};

use serde_json::Value;

mod audio;
pub mod commands;
pub mod deck;
mod music;
pub mod pairing_store;
pub mod rate_limit;
pub mod routes;
pub mod server;

/// Pairing-Eintrag — Wertseite der Token-Map (Schlüssel = sha256-hex des
/// Tokens, Klartext wird NIE gespeichert).
#[derive(Debug, Clone)]
pub struct TokenEntry {
    /// Zugehöriges Overlay — der Entpaar-Schlüssel: `gateway_unpair`
    /// (commands.rs) erreicht seinen Token über genau dieses Feld. Wird beim
    /// Pairing gesetzt.
    pub overlay_id: String,
    pub route: String,
    pub capabilities: Vec<String>,
}

/// Publizierter Zustand je Route mit serverseitiger Generation — alte Polls
/// dürfen neuere Zustände nicht überschreiben (§06/§18).
#[derive(Debug, Default, Clone)]
pub struct RouteState {
    pub envelope: Option<Value>,
    pub generation: u64,
}

#[derive(Debug, Default)]
pub struct GatewayInner {
    pub running: bool,
    pub port: Option<u16>,
    pub started_at: Option<String>,
    pub shutdown: Option<tokio::sync::oneshot::Sender<()>>,
    /// Monoton steigend; der Serve-Task räumt nur seinen eigenen Lauf ab.
    pub run_id: u64,
}

#[derive(Default)]
pub struct GatewayState {
    pub inner: Mutex<GatewayInner>,
    /// sha256-hex(token) → TokenEntry.
    pub tokens: Mutex<HashMap<String, TokenEntry>>,
    /// route → publizierter Zustand.
    pub routes: Mutex<HashMap<String, RouteState>>,
    /// Token-Hashes, unter denen sich seit dem Gateway-Start eine OBS-Browserquelle gemeldet hat.
    pub obs_loaded: Mutex<HashSet<String>>,
    pub audio: Mutex<audio::AudioDelivery>,
    /// Song-Request-Musik (Route `music`, eigene OBS-Quelle).
    pub music: Mutex<music::MusicChannel>,
}

/// Guard mit Poisoning-Erholung (Muster wie `security/vault.rs` — dessen
/// Helfer ist privat, daher hier ein eigener).
pub fn lock_or_recover<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

static GATEWAY: OnceLock<GatewayState> = OnceLock::new();

pub fn gateway() -> &'static GatewayState {
    GATEWAY.get_or_init(GatewayState::default)
}

static MEDIA_DIR: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

/// App-Medienverzeichnis für `/api/media/{datei}` (einmalig in `setup()`).
pub fn set_media_dir(dir: std::path::PathBuf) {
    let _ = MEDIA_DIR.set(dir);
}

pub fn media_dir() -> Option<&'static std::path::Path> {
    MEDIA_DIR.get().map(|dir| dir.as_path())
}

/// Pairing-Obergrenze — ehrlicher Fehler statt unbegrenztem Speicherwachstum.
pub const MAX_PAIRINGS: usize = 500;

/// Entfernt Token-Einträge nach einem Prädikat und liefert die Routen der
/// betroffenen Einträge (Länge = Anzahl). Schlüssel sind Hashes, daher wird
/// erst die Trefferliste gesammelt und dann entfernt (kein Löschen während der
/// Iteration über die Map).
///
/// Das Ergebnis ist sortiert: die HashMap-Reihenfolge ist nicht deterministisch,
/// und die Aufrufer melden die Route weiter (`gateway_unpair` meldet sie als
/// DTO-Feld und im Log). Ohne Sortierung würde derselbe Zustand je Lauf andere
/// Routen melden — ein Test darauf wäre eine Zufallsfrage.
pub(super) fn revoke_locked(
    tokens: &mut HashMap<String, TokenEntry>,
    matches: impl Fn(&TokenEntry) -> bool,
) -> Vec<String> {
    let doomed: Vec<String> = tokens
        .iter()
        .filter(|(_, entry)| matches(entry))
        .map(|(key, _)| key.clone())
        .collect();
    let mut routes: Vec<String> = doomed
        .into_iter()
        .filter_map(|key| tokens.remove(&key))
        .map(|entry| entry.route)
        .collect();
    routes.sort();
    routes
}

/// Entwertet den/die Token eines Overlays (Übereinstimmung auf
/// [`TokenEntry::overlay_id`]).
///
/// Rückgabe: die Routen der entfernten Einträge — LEER heißt „nichts zu
/// entpaaren". Das ist kein Erfolg (`gateway_unpair` meldet dazu einen
/// erklärbaren Fehler, §06); über die UI-Texte entscheidet der Aufrufer.
///
/// Speicherort: [`GatewayState::tokens`] im Speicher, seit 16.11.2026 zusätzlich
/// dauerhaft (nur Hashes) in `overlay-pairings.json` — siehe `pairing_store`.
/// Aufrufer, die Tokens ändern, rufen danach `pairing_store::persist()`.
pub fn revoke_tokens_by_overlay(overlay_id: &str) -> Vec<String> {
    revoke_locked(&mut lock_or_recover(&gateway().tokens), |entry| {
        entry.overlay_id == overlay_id
    })
}

/// Wird in `setup()` aufgerufen (§4.7 Auto-Start). `running=true` setzt
/// ausschließlich `server::start()` — niemals optimistisch; Fehlschläge
/// werden ehrlich geloggt, das Gateway bleibt dann gestoppt.
pub fn start_managed(_app: &tauri::AppHandle) {
    tauri::async_runtime::spawn(async {
        match server::start().await {
            Ok(freshly_started) => {
                let port = lock_or_recover(&gateway().inner).port;
                if freshly_started {
                    tracing::info!(port = ?port, "overlay_gateway: Server gestartet (Auto-Start)");
                } else {
                    tracing::info!(port = ?port, "overlay_gateway: Server lief bereits (Auto-Start idempotent)");
                }
            }
            Err(err) => {
                tracing::warn!(
                    error = %err,
                    "overlay_gateway: Auto-Start fehlgeschlagen — Gateway bleibt gestoppt (via UI startbar)"
                );
            }
        }
    });
}
