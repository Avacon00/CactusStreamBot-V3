//! Axum-Server des Overlay-Gateways (§15, CONVENTIONS §4.8).
//!
//! - Bindet 127.0.0.1 im Portbereich `routes::PORT_RANGE_START..=END` —
//!   erster freier Port gewinnt; es zählt der TATSÄCHLICH gebundene Port.
//! - Assets sind zur Compile-Zeit eingebettet (`include_dir!`) — der
//!   Ordner `src-tauri/assets/overlays/` muss VOR dem Kompilieren existieren.
//! - Auth: Token aus `?token=` ODER Header `X-Cactus-Token`, serverseitig
//!   nur als sha256-hex bekannt. Effektive Capabilities = Schnittmenge aus
//!   Token-Eintrag und statischer Matrix der Zielroute (Remote-Ausnahme:
//!   gilt routenübergreifend, aber NUR bis zur Matrix der Zielroute).
//! - Origin-Check auf Control-POSTs: vorhandener Origin-Header MUSS exakt
//!   einem eigenen Ursprung (`http://127.0.0.1:{port}`/`http://localhost:{port}`)
//!   oder einem App-Ursprung der Allowlist entsprechen (Tauri-WebView
//!   `http://tauri.localhost`/`tauri://localhost`, Dev `http://localhost:1420`).
//! - Dazu ein RESTRIKTIVER CORS-Layer (exakte App-Ursprünge, keine Wildcards,
//!   keine Credentials), weil das App-WebView den Publish-Pfad
//!   `POST /api/control/{route}` cross-origin liest. CORS allein ist niemals
//!   Authentifizierung — das Token bleibt für jeden Zugriff Pflicht.
//! - Generation wird NUR serverseitig hochgezählt (§06/§18).
//! - axum 0.8: Pfadparameter in geschweiften Klammern (`{route}`).

use std::net::{IpAddr, SocketAddr, TcpListener as StdTcpListener};

use axum::body::{Body, Bytes};
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path as AxumPath, Query, Request};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use include_dir::{include_dir, Dir};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::oneshot;
use tower_http::cors::CorsLayer;

use crate::error::IpcError;
use crate::overlay_gateway::rate_limit;
use crate::overlay_gateway::routes::{self, PORT_RANGE_END, PORT_RANGE_START, REMOTE_ROUTE};
use crate::overlay_gateway::{gateway, lock_or_recover};

static ASSETS: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/assets/overlays");

/// Serialisiert Start-Versuche (Auto-Start in setup() + IPC `gateway_start`
/// dürfen nicht doppelt binden).
static START_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

const SHARED_CSS: &str = "cactus-overlay.css";
const SHARED_JS: &str = "cactus-overlay.js";

/// Body-Limit für `POST /api/control/{route}` (Befund 11.11.).
///
/// axums Default sind 2 MiB — kleiner als die Obergrenzen der Audio-Schichten
/// davor: Rust `MAX_WAV_BYTES` = 12 MiB (local_tts/commands.rs), TS
/// `OBS_AUDIO_MAX_BASE64` = 16 Mio. Zeichen (tts/routing.ts). eSpeak mit
/// 22,05 kHz/16 bit mono liefert ~44 kB/s, also war jede Ansage über ~34 s
/// ein Gateway-413, den alle drei Schichten für zulässig hielten; der Fehler
/// endete als `console.warn` im Publish-Pfad. 20 MiB deckt 16 MB Base64 plus
/// JSON-Hülle und bleibt eine harte DoS-Grenze.
const CONTROL_BODY_LIMIT_BYTES: usize = 20 * 1024 * 1024;

/// Alle anderen Routen (Alerts, Chat, Ziele …) senden nur kleines JSON. Das
/// große Limit gilt ausschließlich für `audio`; so kann auch ein gültiges
/// Token keine 20-MiB-Bodys in den Speicher schieben.
const CONTROL_SMALL_BODY_LIMIT_BYTES: usize = 256 * 1024;

fn control_body_limit(route: &str) -> usize {
    if route == "audio" {
        CONTROL_BODY_LIMIT_BYTES
    } else {
        CONTROL_SMALL_BODY_LIMIT_BYTES
    }
}

/// Allowlistete App-Ursprünge: Tauri-WebView produktiv (Windows/Linux:
/// `http://tauri.localhost`, macOS: `tauri://localhost`) und Dev-Server
/// (`devUrl` aus tauri.conf.json). NUR diese Ursprünge dürfen den Gateway
/// cross-origin lesen/steuern — Token bleibt zusätzlich Pflicht (CORS ist
/// keine Authentifizierung, §4.8).
const APP_ORIGINS: [&str; 3] = [
    "http://tauri.localhost",
    "tauri://localhost",
    "http://localhost:1420",
];

// ------------------------------------------------------------------ Start/Stop

/// Startet das Gateway (idempotent unter `START_LOCK`).
/// Ok(true) = frisch gestartet, Ok(false) = lief bereits.
pub async fn start() -> Result<bool, IpcError> {
    let _guard = START_LOCK.lock().await;
    {
        // Re-Check INNERHALB des Locks — Doppelstart vermeiden.
        if lock_or_recover(&gateway().inner).running {
            return Ok(false);
        }
    }

    // Synchroner Bind über den Portbereich: erster freier Port gewinnt.
    let (std_listener, port) = bind_first_free().ok_or_else(|| {
        IpcError::provider(format!(
            "no free port in {PORT_RANGE_START}..={PORT_RANGE_END} — is another instance running?"
        ))
    })?;
    std_listener
        .set_nonblocking(true)
        .map_err(|e| IpcError::io(format!("could not prepare listener: {e}")))?;
    let listener = tokio::net::TcpListener::from_std(std_listener)
        .map_err(|e| IpcError::io(format!("could not hand listener to tokio: {e}")))?;

    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
    let run_id = {
        let mut inner = lock_or_recover(&gateway().inner);
        inner.run_id += 1;
        inner.running = true;
        inner.port = Some(port);
        inner.started_at = Some(chrono::Utc::now().to_rfc3339());
        inner.shutdown = Some(shutdown_tx);
        inner.run_id
    };
    // Geladene Seiten melden sich nach einem Neustart selbst wieder (Wiederholpause höchstens 15 s).
    lock_or_recover(&gateway().obs_loaded).clear();

    tokio::spawn(async move {
        // ConnectInfo<SocketAddr>: die Quell-IP für das Rate-Limit kommt aus
        // der echten TCP-Verbindung (nicht aus einem fälschbaren Header).
        let result = axum::serve(
            listener,
            build_router().into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(async move {
            let _ = shutdown_rx.await;
        })
        .await;
        // run_id-Guard: State NUR zurücksetzen, wenn dies noch der aktuelle
        // Lauf ist — ein Stop→Start-Race darf den frischen Lauf nicht als
        // gestoppt markieren.
        {
            let mut inner = lock_or_recover(&gateway().inner);
            if inner.run_id == run_id {
                inner.running = false;
                inner.port = None;
                inner.started_at = None;
                inner.shutdown = None;
            }
        }
        match result {
            Ok(()) => tracing::info!(port, "overlay_gateway: Server beendet"),
            Err(err) => {
                tracing::warn!(port, error = %err, "overlay_gateway: Server endete mit Fehler")
            }
        }
    });
    Ok(true)
}

/// Fordert Graceful Shutdown an (idempotent — kein Sender = läuft nicht).
pub fn request_stop() {
    let sender = lock_or_recover(&gateway().inner).shutdown.take();
    if let Some(tx) = sender {
        let _ = tx.send(());
    }
}

fn bind_first_free() -> Option<(StdTcpListener, u16)> {
    for port in PORT_RANGE_START..=PORT_RANGE_END {
        if let Ok(listener) = StdTcpListener::bind(("127.0.0.1", port)) {
            return Some((listener, port));
        }
    }
    None
}

fn build_router() -> Router {
    Router::new()
        .route("/", get(root_info))
        .route(
            "/api/deck/pair",
            post(super::deck::pair).layer(DefaultBodyLimit::max(4096)),
        )
        .route(
            "/api/deck/action",
            post(super::deck::action).layer(DefaultBodyLimit::max(4096)),
        )
        .route("/api/deck/options", get(super::deck::options))
        .route("/api/deck/status", get(super::deck::heartbeat))
        // axum 0.8: geschweifte Klammern (NICHT Doppelpunkt-Syntax).
        .route("/overlay/{route}", get(overlay_page))
        .route("/preview/{route}", get(rehearsal_preview))
        .route("/player", get(app_player_page))
        .route("/remote", get(remote_page))
        .route("/shared/{file}", get(shared_file))
        .route("/api/state/{route}", get(api_state))
        .route("/api/obs/{route}", get(obs_source_status))
        .route("/api/audio/status", get(audio_status))
        .route("/api/music/status", get(music_status))
        .route("/api/media/{file}", get(media_file))
        // Der Body wird erst NACH der Token-Prüfung gelesen (api_control),
        // deshalb kein DefaultBodyLimit-Extraktor mehr: Bytes würde sonst
        // vorab bis zum Limit puffern.
        .route("/api/control/{route}", post(api_control))
        .layer(cors_layer())
        .layer(middleware::from_fn(host_guard))
        .layer(middleware::from_fn(security_headers))
}

/// Reine Funktion: darf diese `Host`-Angabe an das Gateway? Nur Loopback-Namen
/// im Portbereich. Schützt vor DNS-Rebinding: eine fremde Webseite, deren
/// Name auf 127.0.0.1 umgebogen wird, sendet ihren eigenen Namen als Host.
/// Fehlender Host (HTTP/1.0, einfache Clients) ist erlaubt.
fn host_allowed(headers: &HeaderMap) -> bool {
    let Some(value) = headers.get(header::HOST) else {
        return true;
    };
    let Ok(value) = value.to_str() else {
        return false;
    };
    let Some((name, port)) = value.rsplit_once(':') else {
        return false;
    };
    let in_range = port
        .parse::<u16>()
        .is_ok_and(|p| (PORT_RANGE_START..=PORT_RANGE_END).contains(&p));
    in_range && matches!(name, "127.0.0.1" | "localhost")
}

async fn host_guard(request: Request, next: Next) -> Response {
    if !host_allowed(request.headers()) {
        return (
            StatusCode::MISDIRECTED_REQUEST,
            Json(json!({ "error": "host not allowed" })),
        )
            .into_response();
    }
    next.run(request).await
}

/// Zusätzliche Antwort-Header auf allem: Tokens stehen in der URL der
/// Overlay-Seiten, deshalb kein Referrer und kein Zwischenspeichern.
async fn security_headers(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response
}

/// Restriktiver CORS-Layer: exakte Ursprungs-Allowlist (keine Wildcards,
/// keine Credentials), nur GET/POST/OPTIONS, nur Content-Type +
/// X-Cactus-Token als Header. Damit kann das App-WebView den Publish-Pfad
/// `POST /api/control/{route}` nutzen; fremde Webseiten bekommen keine
/// lesbaren Antworten (und bräuchten trotzdem ein Token).
fn cors_layer() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(
            APP_ORIGINS
                .iter()
                .filter_map(|origin| origin.parse::<HeaderValue>().ok())
                .collect::<Vec<_>>(),
        )
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers([
            header::CONTENT_TYPE,
            header::HeaderName::from_static("x-cactus-token"),
        ])
}

// --------------------------------------------------------------------- Auth

#[derive(Debug, Deserialize)]
struct TokenQuery {
    token: Option<String>,
}

#[derive(Debug)]
enum AuthError {
    /// 401 — Token fehlt/unbekannt/fremde Route (keine Aufteilung, um keine
    /// Existenz-Information zu verraten).
    Missing,
    /// 403 — Token gültig, aber Capability für die Zielroute fehlt.
    Capability,
    /// 429 — Quelle+Token wegen zu vieler Fehlversuche gesperrt (Befund
    /// 13.11.). Ehrlicher Status statt stillem Erfolg; Restdauer als
    /// `Retry-After`-Sekunden. Die Sperre wird VOR der Token-Prüfung
    /// geprüft — ein gesperrter Client bekommt auch mit gültigem Token
    /// keine Antwort, bis die Sperre abläuft.
    RateLimited(u64),
}

/// Token-Quelle: Query `?token=` gewinnt, sonst Header `X-Cactus-Token`.
fn extract_token(query_token: Option<&str>, headers: &HeaderMap) -> Option<String> {
    if let Some(t) = query_token {
        if !t.trim().is_empty() {
            return Some(t.trim().to_string());
        }
    }
    headers
        .get("x-cactus-token")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

/// Reine Funktion: effektive Capabilities = Schnittmenge aus Token-Eintrag
/// und der STATISCHEN Matrix der Zielroute. Damit ist ein Remote-Token
/// automatisch durch die Zielmatrix begrenzt (z. B. kein `control` auf
/// `stream-info`).
fn effective_capabilities(token_caps: &[String], target: &str) -> Vec<String> {
    let matrix = routes::capabilities(target);
    token_caps
        .iter()
        .filter(|c| matrix.contains(&c.as_str()))
        .cloned()
        .collect()
}

/// Prüft Token (sha256-hex-Lookup) + Route + Capability gegen die Zielroute.
///
/// Rate-Limit (Befund 13.11.): VOR der Prüfung wird die Sperre für
/// (Quell-IP, Token-Hash) abgefragt; nach der Prüfung wird genau EIN
/// Fehlversuch bzw. Erfolg verbucht (ein Control-POST mit mehreren
/// Schreib-Capabilities zählt damit nicht mehrfach). Die Capability-Matrix
/// und der Origin-Check bleiben unverändert — die Sperre ergänzt sie nur.
fn authorize(
    query: &TokenQuery,
    headers: &HeaderMap,
    target: &str,
    required: &str,
    ip: IpAddr,
) -> Result<(), AuthError> {
    let token = extract_token(query.token.as_deref(), headers);
    let key = rate_limit::token_key(token.as_deref());
    if let Some(remaining) = rate_limit::locked_for(ip, &key) {
        return Err(AuthError::RateLimited(remaining.as_secs().max(1)));
    }
    let result = authorize_inner(token.as_deref(), &key, target, required);
    match &result {
        Ok(()) => rate_limit::record_success(ip, &key),
        // Capability-Fehler zählen NICHT als Brute-Force-Versuch: das Token
        // ist gültig, nur die Route verweigert — ein legitimer Client mit
        // fehlender Capability darf sich nicht selbst aussperren.
        Err(AuthError::Missing) => rate_limit::record_failure(ip, &key),
        Err(_) => {}
    }
    result
}

/// Reine Token-/Routen-/Capability-Prüfung ohne Rate-Limit-Seiteneffekte.
fn authorize_inner(
    token: Option<&str>,
    key: &str,
    target: &str,
    required: &str,
) -> Result<(), AuthError> {
    if token.is_none() {
        return Err(AuthError::Missing);
    }
    let caps = {
        let tokens = lock_or_recover(&gateway().tokens);
        let entry = tokens.get(key).ok_or(AuthError::Missing)?;
        // Routen-gebundene Token gelten NUR für ihre eigene Route;
        // Remote-Token für alle (Fernbedienung, Grenze = Zielmatrix).
        if entry.route != REMOTE_ROUTE && entry.route != target {
            return Err(AuthError::Missing);
        }
        entry.capabilities.clone()
    };
    if effective_capabilities(&caps, target)
        .iter()
        .any(|c| c.as_str() == required)
    {
        Ok(())
    } else {
        Err(AuthError::Capability)
    }
}

fn auth_error_response(err: AuthError) -> Response {
    match err {
        AuthError::Missing => (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "missing or invalid token" })),
        )
            .into_response(),
        AuthError::Capability => (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "token lacks required capability" })),
        )
            .into_response(),
        AuthError::RateLimited(secs) => (
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, secs.to_string())],
            Json(json!({
                "error": format!("rate-limited: too many failed attempts, try again in {secs}s")
            })),
        )
            .into_response(),
    }
}

/// Reine Funktion: Origin-Check für Control-POSTs. Fehlender Origin ist
/// erlaubt (Nicht-Browser-Clients); browsersetzte Origin-Header MÜSSEN
/// exakt einem eigenen Ursprung oder der App-Allowlist entsprechen.
fn origin_allowed(headers: &HeaderMap, port: u16) -> bool {
    match headers.get("origin") {
        None => true,
        Some(value) => match value.to_str() {
            Ok(value) => {
                value == format!("http://127.0.0.1:{port}")
                    || value == format!("http://localhost:{port}")
                    || APP_ORIGINS.contains(&value)
            }
            Err(_) => false,
        },
    }
}

/// Reine Funktion: Allowlist der Shared-Dateien → Content-Type.
/// Alles andere (inkl. Pfad-Tricks) → None = 404.
fn shared_content_type(file: &str) -> Option<&'static str> {
    match file {
        SHARED_CSS => Some("text/css; charset=utf-8"),
        SHARED_JS => Some("text/javascript; charset=utf-8"),
        "hype-train.css" => Some("text/css; charset=utf-8"),
        "hype-train.svg" => Some("image/svg+xml"),
        "hype-train-arrival.wav" | "hype-train-departure.wav" => Some("audio/wav"),
        "rehearsal-clip.webm" => Some("video/webm"),
        _ => None,
    }
}

fn not_found_json(message: &str) -> Response {
    (StatusCode::NOT_FOUND, Json(json!({ "error": message }))).into_response()
}

/// Gateway-eigene CSP für HTML-Antworten: die App-CSP (tauri.conf.json) gilt
/// nur im App-WebView — OBS-Browserquellen/externe Browser laden diese Seiten
/// direkt und bekämen sonst OHNE jede CSP ausgeliefert.
/// Ehrliche Einschränkung: `'unsafe-inline'` für Skripte ist nötig, weil die
/// Overlay-HTMLs Inline-Bootstrap-Blöcke enthalten (`<script>` ohne src);
/// alles Weitere ist strikt auf eigene Quellen + die zwei bekannten
/// Provider-CDNs begrenzt (Twitch-Emotes/Avatare, YouTube-Thumbnails).
const GATEWAY_CSP: &str = concat!(
    "default-src 'self'; ",
    "script-src 'self' 'unsafe-inline'; ",
    "style-src 'self' 'unsafe-inline'; ",
    "img-src 'self' data: blob: https://static-cdn.jtvnw.net https://i.ytimg.com; ",
    "media-src 'self' data: blob:; ",
    "connect-src 'self'; ",
    "base-uri 'self'; form-action 'self'; frame-ancestors 'self' http://tauri.localhost tauri://localhost http://localhost:1420"
);

/// CSP der Musikquelle: wie `GATEWAY_CSP`, plus genau das, was der
/// YouTube-IFrame-Player braucht (API-Skript, Player-Frame, Thumbnails).
const MUSIC_CSP: &str = concat!(
    "default-src 'self'; ",
    "script-src 'self' 'unsafe-inline' https://www.youtube.com https://s.ytimg.com; ",
    "style-src 'self' 'unsafe-inline'; ",
    "img-src 'self' data: blob: https://i.ytimg.com; ",
    "media-src 'self' data: blob:; ",
    "frame-src https://www.youtube-nocookie.com https://www.youtube.com; ",
    "connect-src 'self'; ",
    "base-uri 'self'; form-action 'self'; frame-ancestors 'self' http://tauri.localhost tauri://localhost http://localhost:1420"
);

/// CSP des App-Players (`/player`): YouTube wie bei der Musikquelle, einbettbar
/// ausschließlich von der App selbst.
const APP_PLAYER_CSP: &str = concat!(
    "default-src 'self'; ",
    "script-src 'self' 'unsafe-inline' https://www.youtube.com https://s.ytimg.com; ",
    "style-src 'self' 'unsafe-inline'; ",
    "img-src 'self' data: https://i.ytimg.com; ",
    "frame-src https://www.youtube-nocookie.com https://www.youtube.com; ",
    "connect-src 'self'; ",
    "base-uri 'none'; form-action 'none'; frame-ancestors tauri://localhost http://tauri.localhost http://localhost:1420"
);

fn serve_asset(name: &str, content_type: &'static str) -> Response {
    serve_asset_with_csp(name, content_type, GATEWAY_CSP)
}

fn serve_asset_with_csp(name: &str, content_type: &'static str, csp: &'static str) -> Response {
    match ASSETS.get_file(name) {
        // Bytes::from_static: nullkopiert aus dem eingebetteten Asset.
        Some(file) => {
            let mut builder = Response::builder().header(header::CONTENT_TYPE, content_type);
            if content_type.starts_with("text/html") {
                builder = builder.header(header::CONTENT_SECURITY_POLICY, csp);
            }
            builder
                .body(Body::from(Bytes::from_static(file.contents())))
                .unwrap_or_else(|_| not_found_json("asset response build failed"))
        }
        None => not_found_json("asset not found"),
    }
}

// ----------------------------------------------------------------- Handler

/// `GET /` — harmlose Betriebsinfo, OHNE Token (kein Zustand, keine Token).
async fn root_info() -> Response {
    let inner = lock_or_recover(&gateway().inner);
    Json(json!({ "app": "cactus", "instanceId": super::pairing_store::instance_id(), "running": inner.running, "port": inner.port })).into_response()
}

/// `GET /overlay/{route}` — Overlay-HTML, benötigt read-state-Token der Route.
async fn overlay_page(
    AxumPath(route): AxumPath<String>,
    Query(query): Query<TokenQuery>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    if !routes::is_overlay_route(&route) {
        return not_found_json("unknown overlay route");
    }
    if let Err(err) = authorize(&query, &headers, &route, "read-state", peer.ip()) {
        return auth_error_response(err);
    }
    note_obs_source(&query, &headers);
    let csp = if route == "music" {
        MUSIC_CSP
    } else {
        GATEWAY_CSP
    };
    serve_asset_with_csp(&format!("{route}.html"), "text/html; charset=utf-8", csp)
}

/// Static rehearsal frames accept only sample messages from the embedding app.
/// They have no pairing token and cannot read or publish gateway state.
async fn rehearsal_preview(AxumPath(route): AxumPath<String>) -> Response {
    if !matches!(route.as_str(), "alerts" | "hype-train" | "clip-replay") {
        return not_found_json("unknown rehearsal preview");
    }
    serve_asset(&format!("{route}.html"), "text/html; charset=utf-8")
}

/// `GET /player` — YouTube-Player des App-Fensters, OHNE Token: Die Seite liest
/// und schreibt keinen Gateway-Zustand und hört nur auf die App-Ursprünge.
async fn app_player_page() -> Response {
    serve_asset_with_csp(
        "app-player.html",
        "text/html; charset=utf-8",
        APP_PLAYER_CSP,
    )
}

/// `GET /remote` — Fernbedienungs-Seite, benötigt remote-Token (read-state).
async fn remote_page(
    Query(query): Query<TokenQuery>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = authorize(&query, &headers, REMOTE_ROUTE, "read-state", peer.ip()) {
        return auth_error_response(err);
    }
    serve_asset("remote.html", "text/html; charset=utf-8")
}

/// `GET /shared/{file}` — reine Assets OHNE Token (Allowlist, sonst könnte
/// jede Browser-Quelle ohne Pairing Skripte laden — die Seiten selbst
/// brauchen die Dateien zum Booten; Zustand bleibt token-geschützt).
async fn shared_file(AxumPath(file): AxumPath<String>) -> Response {
    match shared_content_type(&file) {
        Some(content_type) => serve_asset(&format!("shared/{file}"), content_type),
        None => not_found_json("not found"),
    }
}

/// `GET /api/state/{route}` — publizierter Envelope oder ehrliches 404.
/// Merkt sich, dass die OBS-Browserquelle dieses Pairings erreichbar ist. Nur OBS zählt (Kennung im
/// User-Agent): Vorschau und Prüfungen der App rufen dieselben Adressen auf.
fn note_obs_source(query: &TokenQuery, headers: &HeaderMap) {
    let from_obs = headers
        .get(header::USER_AGENT)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|agent| agent.contains("OBS/"));
    if from_obs {
        let token = extract_token(query.token.as_deref(), headers);
        let key = rate_limit::token_key(token.as_deref());
        lock_or_recover(&gateway().obs_loaded).insert(key);
    }
}

/// `GET /api/obs/{route}` — hat sich die OBS-Quelle dieses Pairings schon gemeldet? Die App lädt sonst in OBS
/// die Quellen neu, die beim Start von OBS ins Leere liefen.
async fn obs_source_status(
    AxumPath(route): AxumPath<String>,
    Query(query): Query<TokenQuery>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    if !routes::is_overlay_route(&route) {
        return not_found_json("unknown overlay route");
    }
    if let Err(err) = authorize(&query, &headers, &route, "read-state", peer.ip()) {
        return auth_error_response(err);
    }
    let token = extract_token(query.token.as_deref(), &headers);
    let loaded =
        lock_or_recover(&gateway().obs_loaded).contains(&rate_limit::token_key(token.as_deref()));
    Json(json!({ "loaded": loaded })).into_response()
}

async fn api_state(
    AxumPath(route): AxumPath<String>,
    Query(query): Query<TokenQuery>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    if !routes::is_overlay_route(&route) {
        return not_found_json("unknown overlay route");
    }
    if let Err(err) = authorize(&query, &headers, &route, "read-state", peer.ip()) {
        return auth_error_response(err);
    }
    note_obs_source(&query, &headers);
    if route == "audio" {
        if let Err(err) = authorize(&query, &headers, &route, "audio", peer.ip()) {
            return auth_error_response(err);
        }
        return Json(lock_or_recover(&gateway().audio).state(std::time::Instant::now()))
            .into_response();
    }
    if route == "music" {
        if let Err(err) = authorize(&query, &headers, &route, "audio", peer.ip()) {
            return auth_error_response(err);
        }
        return Json(lock_or_recover(&gateway().music).state(std::time::Instant::now()))
            .into_response();
    }
    let routes_map = lock_or_recover(&gateway().routes);
    match routes_map.get(&route).and_then(|s| s.envelope.clone()) {
        Some(envelope) => Json(envelope).into_response(),
        None => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "no state published yet" })),
        )
            .into_response(),
    }
}

async fn audio_status(
    Query(query): Query<TokenQuery>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = authorize(&query, &headers, "audio", "audio", peer.ip()) {
        return auth_error_response(err);
    }
    Json(lock_or_recover(&gateway().audio).status(std::time::Instant::now())).into_response()
}

/// Inhaltstyp einer Mediendatei — NUR für Namen `<uuid>.<endung>` aus dem
/// App-Medienverzeichnis (so legt der Import sie an). Alles andere ⇒ None.
/// Damit sind Pfad-Tricks (`..`, `/`, `%2F`) ausgeschlossen, bevor überhaupt
/// ein Pfad gebaut wird.
fn media_content_type(file: &str) -> Option<&'static str> {
    let (stem, ext) = file.rsplit_once('.')?;
    uuid::Uuid::parse_str(stem)
        .ok()
        .filter(|id| id.hyphenated().to_string() == stem)?;
    match ext {
        "wav" => Some("audio/wav"),
        "mp3" => Some("audio/mpeg"),
        "ogg" | "oga" => Some("audio/ogg"),
        "m4a" => Some("audio/mp4"),
        "mp4" => Some("video/mp4"),
        "flac" => Some("audio/flac"),
        "webm" => Some("video/webm"),
        "gif" => Some("image/gif"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        _ => None,
    }
}

/// `GET /api/media/{file}` — Alert-Sound/-Bild aus dem App-Medienverzeichnis.
/// Verlangt ein read-state-Token der Route `alerts` (16.11.2026).
async fn media_file(
    AxumPath(file): AxumPath<String>,
    Query(query): Query<TokenQuery>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = authorize(&query, &headers, "alerts", "read-state", peer.ip()) {
        return auth_error_response(err);
    }
    let Some(content_type) = media_content_type(&file) else {
        return not_found_json("media not found");
    };
    let Some(dir) = crate::overlay_gateway::media_dir() else {
        return not_found_json("media not found");
    };
    let path = dir.join(&file);
    match tokio::fs::metadata(&path).await {
        Ok(meta) if meta.is_file() && meta.len() <= crate::soundboard::OVERLAY_MEDIA_MAX_BYTES => {}
        _ => return not_found_json("media not found"),
    }
    match tokio::fs::read(&path).await {
        Ok(bytes) => Response::builder()
            .header(header::CONTENT_TYPE, content_type)
            .header(header::CACHE_CONTROL, "private, max-age=3600")
            .body(Body::from(bytes))
            .unwrap_or_else(|_| not_found_json("media response build failed")),
        Err(_) => not_found_json("media not found"),
    }
}

/// `GET /api/music/status` — IST-Zustand der OBS-Musikquelle für die App.
async fn music_status(
    Query(query): Query<TokenQuery>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = authorize(&query, &headers, "music", "audio", peer.ip()) {
        return auth_error_response(err);
    }
    Json(lock_or_recover(&gateway().music).status(std::time::Instant::now())).into_response()
}

/// `POST /api/control/{route}` — nimmt JSON-Daten entgegen, wickelt sie in
/// den Envelope {route, updatedAtMs, generation+1, data} und publiziert ihn.
/// Bytes-Extraktor muss ZULETZT stehen (axum-Regel für Body-Konsum).
async fn api_control(
    AxumPath(route): AxumPath<String>,
    Query(query): Query<TokenQuery>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    if !routes::is_overlay_route(&route) {
        return not_found_json("unknown overlay route");
    }
    // ALLE Schreib-Capabilities der Zielroute verlangen (Befund 11.11.) — der
    // feste "control"-Check ließ ein Remote-Token Audio injizieren und machte
    // audio-visualizer (Matrix ohne "control") komplett unbeschreibbar.
    let write_caps = routes::write_capabilities(&route);
    if write_caps.is_empty() {
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            Json(json!({ "error": "route is read-only" })),
        )
            .into_response();
    }
    for required in write_caps {
        if let Err(err) = authorize(&query, &headers, &route, required, peer.ip()) {
            return auth_error_response(err);
        }
    }
    // Origin-Check (nur Control-POSTs; GETs sind same-origin unkritisch).
    // port == None heißt: das Gateway stoppt/startet gerade. Den Guard in
    // diesem Fenster zu ÜBERSPRINGEN (Befund 11.11.) ließ einen Control-POST
    // ohne jede Origin-Prüfung durch — deshalb ehrlich 503 statt stiller
    // Ausnahmegenehmigung.
    let port = match lock_or_recover(&gateway().inner).port {
        Some(port) => port,
        None => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "error": "gateway is stopping" })),
            )
                .into_response()
        }
    };
    if !origin_allowed(&headers, port) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "origin not allowed" })),
        )
            .into_response();
    }
    // Body erst jetzt lesen — nach Token- und Origin-Prüfung — und je Route begrenzen.
    let body = match axum::body::to_bytes(body, control_body_limit(&route)).await {
        Ok(bytes) => bytes,
        Err(_) => {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(json!({ "error": "request body too large" })),
            )
                .into_response()
        }
    };
    let data: Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "invalid JSON body" })),
            )
                .into_response()
        }
    };
    if route == "audio" {
        return match lock_or_recover(&gateway().audio).update(data, std::time::Instant::now()) {
            Ok(status) => Json(status).into_response(),
            Err((status, message)) => (status, Json(json!({ "error": message }))).into_response(),
        };
    }
    if route == "music" {
        return match lock_or_recover(&gateway().music).update(data, std::time::Instant::now()) {
            Ok(status) => Json(status).into_response(),
            Err((status, message)) => (status, Json(json!({ "error": message }))).into_response(),
        };
    }
    let mut routes_map = lock_or_recover(&gateway().routes);
    let state = routes_map.entry(route.clone()).or_default();
    // Generation NUR serverseitig hochzählen — Clients dürfen sie nicht
    // diktieren (sonst wäre der Guard wirkungslos).
    state.generation += 1;
    let envelope = json!({
        "route": route,
        "updatedAtMs": chrono::Utc::now().timestamp_millis(),
        "generation": state.generation,
        "data": data,
    });
    state.envelope = Some(envelope.clone());
    Json(envelope).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::overlay_gateway::{TokenEntry, MAX_PAIRINGS};
    use crate::security::crypto::sha256_hex;

    fn headers_with_origin(value: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(header::ORIGIN, value.parse().expect("gültiger Header-Wert"));
        headers
    }

    fn headers_with_token(value: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-cactus-token",
            value.parse().expect("gültiger Header-Wert"),
        );
        headers
    }

    fn caps(caps: &[&str]) -> Vec<String> {
        caps.iter().map(|s| s.to_string()).collect()
    }

    /// Feste Test-Quelle für die Alttests (Rate-Limit zählt je IP+Token;
    /// diese Tests prüfen die Auth-Matrix, nicht die Sperre — sie nutzen
    /// eine eigene IP, damit die Rate-Limit-Tests sie nicht beeinflussen).
    fn test_ip() -> IpAddr {
        IpAddr::V4(std::net::Ipv4Addr::new(127, 0, 0, 1))
    }

    fn headers_with_host(value: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, HeaderValue::from_str(value).unwrap());
        headers
    }

    #[test]
    fn host_nur_loopback_im_portbereich() {
        assert!(host_allowed(&HeaderMap::new()));
        assert!(host_allowed(&headers_with_host("127.0.0.1:18455")));
        assert!(host_allowed(&headers_with_host("localhost:18460")));
        // DNS-Rebinding: fremder Name, auch wenn er auf 127.0.0.1 zeigt.
        assert!(!host_allowed(&headers_with_host("evil.example:18455")));
        assert!(!host_allowed(&headers_with_host(
            "127.0.0.1.evil.example:18455"
        )));
        // Fremder Port und fehlender Port.
        assert!(!host_allowed(&headers_with_host("127.0.0.1:8080")));
        assert!(!host_allowed(&headers_with_host("127.0.0.1")));
    }

    #[test]
    fn nur_audio_darf_grosse_bodys_senden() {
        assert_eq!(control_body_limit("audio"), CONTROL_BODY_LIMIT_BYTES);
        assert_eq!(control_body_limit("alerts"), CONTROL_SMALL_BODY_LIMIT_BYTES);
        assert_eq!(control_body_limit("music"), CONTROL_SMALL_BODY_LIMIT_BYTES);
    }

    #[tokio::test]
    async fn antworten_tragen_sicherheitsheader_und_fremder_host_wird_abgewiesen() {
        use tower::ServiceExt;
        let app = Router::new()
            .route("/", get(|| async { "ok" }))
            .layer(middleware::from_fn(host_guard))
            .layer(middleware::from_fn(security_headers));

        let ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/")
                    .header(header::HOST, "127.0.0.1:18455")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(ok.headers()[header::REFERRER_POLICY], "no-referrer");
        assert_eq!(ok.headers()[header::CACHE_CONTROL], "no-store");

        let rebinding = app
            .oneshot(
                Request::builder()
                    .uri("/")
                    .header(header::HOST, "evil.example:18455")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rebinding.status(), StatusCode::MISDIRECTED_REQUEST);
        assert_eq!(rebinding.headers()[header::REFERRER_POLICY], "no-referrer");
    }

    #[test]
    fn origin_missing_is_allowed() {
        assert!(
            origin_allowed(&HeaderMap::new(), 18455),
            "fehlender Origin (Nicht-Browser) muss erlaubt sein"
        );
    }

    #[test]
    fn origin_own_and_app_origins_only() {
        assert!(origin_allowed(
            &headers_with_origin("http://127.0.0.1:18455"),
            18455
        ));
        assert!(origin_allowed(
            &headers_with_origin("http://localhost:18455"),
            18455
        ));
        // App-WebView (produktiv + dev) darf steuern — siehe APP_ORIGINS.
        assert!(origin_allowed(
            &headers_with_origin("http://tauri.localhost"),
            18455
        ));
        assert!(origin_allowed(
            &headers_with_origin("tauri://localhost"),
            18455
        ));
        assert!(origin_allowed(
            &headers_with_origin("http://localhost:1420"),
            18455
        ));
        assert!(!origin_allowed(
            &headers_with_origin("http://127.0.0.1:9999"),
            18455
        ));
        assert!(!origin_allowed(
            &headers_with_origin("https://127.0.0.1:18455"),
            18455
        ));
        assert!(!origin_allowed(
            &headers_with_origin("http://evil.example"),
            18455
        ));
        assert!(!origin_allowed(
            &headers_with_origin("http://127.0.0.1:18455.evil.example"),
            18455
        ));
        assert!(!origin_allowed(
            &headers_with_origin("http://tauri.localhost.evil.example"),
            18455
        ));
    }

    #[test]
    fn remote_token_is_bounded_by_target_matrix() {
        let remote = caps(&["read-state", "control"]);
        // audio-visualizer hat KEIN control → ein Remote-Token darf dort nicht
        // steuern. stream-info hat control seit 11.11. (der Publisher speist die
        // Route, sonst bliebe das Overlay leer).
        assert!(
            !effective_capabilities(&remote, "audio-visualizer").contains(&"control".to_string())
        );
        assert!(
            effective_capabilities(&remote, "audio-visualizer").contains(&"read-state".to_string())
        );
        assert!(effective_capabilities(&remote, "stream-info").contains(&"control".to_string()));
        // audio-visualizer hat kein control, aber audio.
        let audio_caps = caps(&["read-state", "control", "audio"]);
        let eff = effective_capabilities(&audio_caps, "audio-visualizer");
        assert!(eff.contains(&"audio".to_string()));
        assert!(!eff.contains(&"control".to_string()));
        // alerts hat control → Remote-Token darf steuern.
        assert!(effective_capabilities(&remote, "alerts").contains(&"control".to_string()));
    }

    #[test]
    fn control_post_verlangt_alle_schreib_capabilities() {
        // audio: control UND audio. Ein Remote-Token (read-state+control) hat
        // kein "audio" und darf deshalb keine wavBase64-Daten in die
        // Live-Audio-Route injizieren (Befund 11.11.).
        assert_eq!(
            routes::write_capabilities("audio"),
            vec!["control", "audio"]
        );
        let remote = caps(routes::capabilities(REMOTE_ROUTE));
        let eff = effective_capabilities(&remote, "audio");
        assert!(eff.contains(&"control".to_string()));
        assert!(
            !eff.contains(&"audio".to_string()),
            "Remote-Token ohne audio — sonst ist die Capability dekorativ"
        );

        // audio-visualizer: NUR audio. Der alte feste "control"-Check ließ dort
        // jeden Publish mit 403 scheitern — das Overlay bekam nie Daten.
        assert_eq!(
            routes::write_capabilities("audio-visualizer"),
            vec!["audio"]
        );
        let visualizer = caps(routes::capabilities("audio-visualizer"));
        let eff_visualizer = effective_capabilities(&visualizer, "audio-visualizer");
        for required in routes::write_capabilities("audio-visualizer") {
            assert!(
                eff_visualizer.contains(&required.to_string()),
                "eigenes Pairing muss {required} erfüllen"
            );
        }

        // Standard-Routen bleiben bei control; stream-info ist seit 11.11.
        // schreibbar (der Publisher speist die Route).
        assert_eq!(routes::write_capabilities("alerts"), vec!["control"]);
        assert_eq!(routes::write_capabilities("stream-info"), vec!["control"]);
        assert_eq!(routes::write_capabilities(REMOTE_ROUTE), vec!["control"]);
    }

    #[test]
    fn media_names_are_only_import_uuids_with_known_extensions() {
        let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
        assert_eq!(media_content_type(&format!("{id}.mp3")), Some("audio/mpeg"));
        assert_eq!(media_content_type(&format!("{id}.gif")), Some("image/gif"));
        assert_eq!(media_content_type(&format!("{id}.txt")), None);
        assert_eq!(media_content_type("cactus.db"), None);
        assert_eq!(media_content_type("../cactus.mp3"), None);
        assert_eq!(media_content_type(&format!("../{id}.mp3")), None);
        assert_eq!(media_content_type(&format!("{id}.mp3/..")), None);
        assert_eq!(
            media_content_type(&id.to_uppercase().replace('-', "")),
            None
        );
        // Nur die kanonische Schreibweise (keine Klammern/Großbuchstaben/simple-Form).
        assert_eq!(media_content_type(&format!("{{{id}}}.mp3")), None);
        assert_eq!(
            media_content_type(&format!("{}.mp3", id.to_uppercase())),
            None
        );
    }

    #[test]
    fn shared_allowlist_is_exact() {
        assert_eq!(
            shared_content_type("cactus-overlay.css"),
            Some("text/css; charset=utf-8")
        );
        assert_eq!(
            shared_content_type("cactus-overlay.js"),
            Some("text/javascript; charset=utf-8")
        );
        assert_eq!(shared_content_type("../security.ts"), None);
        assert_eq!(shared_content_type("cactus-overlay.cssx"), None);
        assert_eq!(shared_content_type(""), None);
    }

    #[tokio::test]
    async fn hype_train_page_requires_pairing_and_serves_bundled_art() {
        let token = seed("hype-page", "hype-train");
        let peer = SocketAddr::new(test_ip(), 54321);
        let page = overlay_page(
            AxumPath("hype-train".to_string()),
            Query(query(&token)),
            ConnectInfo(peer),
            empty_headers(),
        )
        .await;
        assert_eq!(page.status(), StatusCode::OK);

        let body = axum::body::to_bytes(page.into_body(), 32_768)
            .await
            .unwrap();
        assert!(String::from_utf8_lossy(&body).contains("/shared/hype-train.css"));

        let unpaired = overlay_page(
            AxumPath("hype-train".to_string()),
            Query(TokenQuery { token: None }),
            ConnectInfo(peer),
            empty_headers(),
        )
        .await;
        assert_eq!(unpaired.status(), StatusCode::UNAUTHORIZED);

        let asset = shared_file(AxumPath("hype-train.svg".to_string())).await;
        assert_eq!(asset.status(), StatusCode::OK);
        assert_eq!(asset.headers()[header::CONTENT_TYPE], "image/svg+xml");

        for cue in ["arrival", "departure"] {
            let audio = shared_file(AxumPath(format!("hype-train-{cue}.wav"))).await;
            assert_eq!(audio.status(), StatusCode::OK);
            assert_eq!(audio.headers()[header::CONTENT_TYPE], "audio/wav");
        }
    }

    #[tokio::test]
    async fn nur_ein_abruf_durch_obs_gilt_als_geladene_quelle() {
        let token = seed("obs-loaded", "alerts");
        let peer = SocketAddr::new(test_ip(), 54321);
        let status = || async {
            let response = obs_source_status(
                AxumPath("alerts".to_string()),
                Query(query(&token)),
                ConnectInfo(peer),
                empty_headers(),
            )
            .await;
            let body = axum::body::to_bytes(response.into_body(), 1_024)
                .await
                .unwrap();
            serde_json::from_slice::<Value>(&body).unwrap()["loaded"] == true
        };
        let fetch = |agent: &'static str| {
            let mut headers = HeaderMap::new();
            headers.insert(header::USER_AGENT, HeaderValue::from_static(agent));
            overlay_page(
                AxumPath("alerts".to_string()),
                Query(query(&token)),
                ConnectInfo(peer),
                headers,
            )
        };

        fetch("Mozilla/5.0 (X11; Linux) AppleWebKit/605.1.15").await;
        assert!(!status().await, "die Vorschau der App zählt nicht");
        fetch("Mozilla/5.0 Chrome/150.0 OBS/33.0.2 Safari/537.36").await;
        assert!(status().await);
    }

    #[tokio::test]
    async fn app_player_ist_ohne_token_erreichbar_und_nur_von_der_app_einbettbar() {
        let page = app_player_page().await;
        assert_eq!(page.status(), StatusCode::OK);
        let csp = page.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        assert!(csp.contains("frame-ancestors tauri://localhost"));
        assert!(!csp.contains("frame-ancestors 'self'"));
        assert!(csp.contains("frame-src https://www.youtube-nocookie.com"));
    }

    #[tokio::test]
    async fn rehearsal_serves_only_supported_static_frames_and_bundled_media() {
        let preview = rehearsal_preview(AxumPath("clip-replay".to_string())).await;
        assert_eq!(preview.status(), StatusCode::OK);
        let other = rehearsal_preview(AxumPath("remote".to_string())).await;
        assert_eq!(other.status(), StatusCode::NOT_FOUND);
        let clip = shared_file(AxumPath("rehearsal-clip.webm".to_string())).await;
        assert_eq!(clip.status(), StatusCode::OK);
        assert_eq!(clip.headers()[header::CONTENT_TYPE], "video/webm");
    }

    #[test]
    fn token_prefers_query_then_header() {
        let headers = headers_with_token("header-token");
        assert_eq!(
            extract_token(Some("query-token"), &headers).as_deref(),
            Some("query-token")
        );
        assert_eq!(
            extract_token(None, &headers).as_deref(),
            Some("header-token")
        );
        assert_eq!(extract_token(Some("  "), &HeaderMap::new()), None);
        assert_eq!(extract_token(None, &HeaderMap::new()), None);
    }

    #[test]
    fn authorize_accepts_paired_route_and_remote() {
        // Globaler Test-State: eindeutige Token, Kollisionen ausgeschlossen.
        let overlay_token = "test-overlay-token-alerts";
        let remote_token = "test-remote-token";
        {
            let mut tokens = lock_or_recover(&gateway().tokens);
            tokens.insert(
                sha256_hex(overlay_token.as_bytes()),
                TokenEntry {
                    overlay_id: "ov-1".to_string(),
                    route: "alerts".to_string(),
                    capabilities: caps(routes::capabilities("alerts")),
                },
            );
            tokens.insert(
                sha256_hex(remote_token.as_bytes()),
                TokenEntry {
                    overlay_id: "ov-2".to_string(),
                    route: REMOTE_ROUTE.to_string(),
                    capabilities: caps(routes::capabilities(REMOTE_ROUTE)),
                },
            );
            assert!(tokens.len() <= MAX_PAIRINGS);
        }
        // Eigenes Routen-Token: control auf alerts OK, andere Route 401.
        let q_alerts = TokenQuery {
            token: Some(overlay_token.to_string()),
        };
        assert!(authorize(&q_alerts, &empty_headers(), "alerts", "control", test_ip()).is_ok());
        assert!(matches!(
            authorize(
                &q_alerts,
                &empty_headers(),
                "song-queue",
                "read-state",
                test_ip()
            ),
            Err(AuthError::Missing)
        ));

        // Remote-Token: control auf alerts und stream-info OK, auf
        // audio-visualizer (Matrix ohne control) verboten.
        let q_remote = TokenQuery {
            token: Some(remote_token.to_string()),
        };
        assert!(authorize(&q_remote, &empty_headers(), "alerts", "control", test_ip()).is_ok());
        assert!(authorize(
            &q_remote,
            &empty_headers(),
            "stream-info",
            "control",
            test_ip()
        )
        .is_ok());
        assert!(matches!(
            authorize(
                &q_remote,
                &empty_headers(),
                "audio-visualizer",
                "control",
                test_ip()
            ),
            Err(AuthError::Capability)
        ));
        assert!(authorize(
            &q_remote,
            &empty_headers(),
            "stream-info",
            "read-state",
            test_ip()
        )
        .is_ok());

        // Unbekanntes Token: 401.
        let q_unknown = TokenQuery {
            token: Some("nope".to_string()),
        };
        assert!(matches!(
            authorize(&q_unknown, &empty_headers(), "alerts", "control", test_ip()),
            Err(AuthError::Missing)
        ));
    }

    fn empty_headers() -> HeaderMap {
        HeaderMap::new()
    }

    // -------------------------------------------------- Unpair (gateway_unpair)

    /// Seed über denselben Eintrag wie `gateway_pair` (Hash als Schlüssel).
    fn seed(overlay_id: &str, route: &str) -> String {
        let token = format!("unpair-tok-{route}-{overlay_id}");
        lock_or_recover(&gateway().tokens).insert(
            sha256_hex(token.as_bytes()),
            TokenEntry {
                overlay_id: overlay_id.to_string(),
                route: route.to_string(),
                capabilities: caps(routes::capabilities(route)),
            },
        );
        token
    }

    fn query(token: &str) -> TokenQuery {
        TokenQuery {
            token: Some(token.to_string()),
        }
    }

    #[test]
    fn unpaired_token_wird_im_pruefpfad_abgelehnt() {
        // (a) Vorher gültig, nach `gateway_unpair` wirkt die URL nicht mehr:
        // dieselbe Prüfstelle, die jeder Overlay-/API-Request durchläuft.
        let overlay_id = "ov-unpair-a";
        let token = seed(overlay_id, "alerts");
        let q = query(&token);
        assert!(authorize(&q, &empty_headers(), "alerts", "read-state", test_ip()).is_ok());
        assert!(authorize(&q, &empty_headers(), "alerts", "control", test_ip()).is_ok());

        crate::overlay_gateway::commands::unpair_overlay(overlay_id).expect("unpair muss gelingen");

        // 401 wie bei einem nie gepairten Token — die Antwort verrät nicht, ob
        // es den Token mal gab (AuthError::Missing, keine Existenz-Info).
        for required in ["read-state", "control"] {
            assert!(
                matches!(
                    authorize(&q, &empty_headers(), "alerts", required, test_ip()),
                    Err(AuthError::Missing)
                ),
                "entpaarter Token muss bei {required} abgelehnt werden"
            );
        }
        // Auch der Header-Pfad (Overlay-Seiten senden den Token als Query,
        // die App steuert über Header) ist dicht.
        assert!(matches!(
            authorize(
                &TokenQuery { token: None },
                &headers_with_token(&token),
                "alerts",
                "read-state",
                test_ip()
            ),
            Err(AuthError::Missing)
        ));
    }

    #[test]
    fn unpair_eines_routen_tokens_laesst_andere_routen_gueltig() {
        // (c) Kein Seiteneffekt: nur der entpaarte Token fällt aus, die
        // Nachbarn (andere Route, eigener Token derselben Route) bleiben.
        let victim = seed("ov-unpair-c1", "alerts");
        let sibling = seed("ov-unpair-c2", "alerts");
        let other = seed("ov-unpair-c3", "song-queue");

        crate::overlay_gateway::commands::unpair_overlay("ov-unpair-c1").expect("unpair");

        assert!(matches!(
            authorize(
                &query(&victim),
                &empty_headers(),
                "alerts",
                "control",
                test_ip()
            ),
            Err(AuthError::Missing)
        ));
        assert!(authorize(
            &query(&sibling),
            &empty_headers(),
            "alerts",
            "control",
            test_ip()
        )
        .is_ok());
        assert!(authorize(
            &query(&other),
            &empty_headers(),
            "song-queue",
            "read-state",
            test_ip()
        )
        .is_ok());

        // Aufräumen, damit der Test den globalen Zustand nicht zupflastert.
        for id in ["ov-unpair-c2", "ov-unpair-c3"] {
            let _ = crate::overlay_gateway::commands::unpair_overlay(id);
        }
    }

    #[test]
    fn unpair_des_remote_overlays_entwertet_alle_routen_dieses_tokens() {
        // Der Remote-Token gilt routenübergreifend — nach dem Entpaaren darf
        // KEINE Route mehr durchgehen, ein Overlay-Token bleibt unberührt.
        let remote = seed("ov-unpair-r1", REMOTE_ROUTE);
        let overlay = seed("ov-unpair-r2", "alerts");

        crate::overlay_gateway::commands::unpair_overlay("ov-unpair-r1").expect("unpair remote");

        for route in ["alerts", "stream-info", "song-queue"] {
            assert!(
                matches!(
                    authorize(
                        &query(&remote),
                        &empty_headers(),
                        route,
                        "read-state",
                        test_ip()
                    ),
                    Err(AuthError::Missing)
                ),
                "remote-Token muss nach dem Unpair auf {route} abgelehnt werden"
            );
        }
        assert!(authorize(
            &query(&overlay),
            &empty_headers(),
            "alerts",
            "control",
            test_ip()
        )
        .is_ok());
        let _ = crate::overlay_gateway::commands::unpair_overlay("ov-unpair-r2");
    }

    #[test]
    fn control_post_prueft_den_token_vor_jeder_aenderung() {
        // Der Publish-Pfad nutzt dieselbe authorize-Stelle; ein entpaarter
        // Token kann also auch keinen Zustand mehr publizieren (und die
        // published Envelope bleibt für andere Token unberührt — Entpaaren
        // löscht bewusst NICHT die publizierten Daten der Route).
        let token = seed("ov-unpair-p1", "alerts");
        assert!(authorize(
            &query(&token),
            &empty_headers(),
            "alerts",
            "control",
            test_ip()
        )
        .is_ok());
        crate::overlay_gateway::commands::unpair_overlay("ov-unpair-p1").expect("unpair");
        assert!(matches!(
            authorize(
                &query(&token),
                &empty_headers(),
                "alerts",
                "control",
                test_ip()
            ),
            Err(AuthError::Missing)
        ));
    }

    // ------------------------------------------- Rate-Limit (Befund 13.11.)

    /// Eigene Quelle je Test (die Sperre zählt je IP+Token-Hash).
    fn rate_ip(last: u8) -> IpAddr {
        IpAddr::V4(std::net::Ipv4Addr::new(127, 0, 0, last))
    }

    #[test]
    fn rate_limit_sperrt_nach_schwelle_mit_429() {
        let ip = rate_ip(20);
        let bad = TokenQuery {
            token: Some("rate-limit-bad-token".to_string()),
        };
        for _ in 0..crate::security::rate_limit::MAX_FAILED_ATTEMPTS {
            assert!(matches!(
                authorize(&bad, &empty_headers(), "alerts", "read-state", ip),
                Err(AuthError::Missing)
            ));
        }
        match authorize(&bad, &empty_headers(), "alerts", "read-state", ip) {
            Err(AuthError::RateLimited(secs)) => {
                assert!(secs >= 1 && secs <= crate::security::rate_limit::LOCKOUT.as_secs());
            }
            other => panic!("nach der Schwelle muss 429 kommen, war {other:?}"),
        }
        // Die Antwort ist ein ehrlicher 429 mit Retry-After — kein stiller Erfolg.
        let response = auth_error_response(AuthError::RateLimited(7));
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(response.headers().get(header::RETRY_AFTER).unwrap(), "7");
    }

    #[test]
    fn rate_limit_reset_bei_erfolg() {
        let ip = rate_ip(21);
        // EINEN Token verwenden: erst knapp unter die Schwelle bringen (4 Fehl-
        // versuche über einen unpairten Eintrag), dann neu pairen → Erfolg. Der
        // Zähler MUSS auf 0 fallen, sonst sperrt der nächste Fehlversuch sofort.
        let token = seed("ov-rate-reset", "alerts");
        let q = query(&token);
        crate::overlay_gateway::commands::unpair_overlay("ov-rate-reset").expect("unpair");
        for _ in 0..crate::security::rate_limit::MAX_FAILED_ATTEMPTS - 1 {
            assert!(matches!(
                authorize(&q, &empty_headers(), "alerts", "read-state", ip),
                Err(AuthError::Missing)
            ));
        }
        // Denselben Token wieder eintragen → Erfolg setzt den Zähler zurück.
        lock_or_recover(&gateway().tokens).insert(
            sha256_hex(token.as_bytes()),
            TokenEntry {
                overlay_id: "ov-rate-reset".to_string(),
                route: "alerts".to_string(),
                capabilities: caps(routes::capabilities("alerts")),
            },
        );
        assert!(authorize(&q, &empty_headers(), "alerts", "read-state", ip).is_ok());
        // Wieder entpaaren und ZWEI weitere Fehlversuche: ohne Reset wäre der
        // erste schon der 5. (Sperre wird gesetzt), der zweite liefert dann 429.
        // Mit Reset beginnt der Zähler bei 0 → beide nur 401.
        crate::overlay_gateway::commands::unpair_overlay("ov-rate-reset").expect("unpair");
        assert!(matches!(
            authorize(&q, &empty_headers(), "alerts", "read-state", ip),
            Err(AuthError::Missing)
        ));
        let last = authorize(&q, &empty_headers(), "alerts", "read-state", ip);
        assert!(
            matches!(last, Err(AuthError::Missing)),
            "Erfolg muss den Zähler zurücksetzen — sonst wäre hier 429, war {last:?}"
        );
    }

    #[test]
    fn rate_limit_fremdversuche_sperren_gueltigen_token_nicht_aus() {
        let ip = rate_ip(22);
        let token = seed("ov-rate-victim", "alerts");
        let q = query(&token);
        // Angreifer rät mit einem FALSCHEN Token bis zur Sperre.
        let bad = TokenQuery {
            token: Some("rate-limit-victim-bad".to_string()),
        };
        for _ in 0..crate::security::rate_limit::MAX_FAILED_ATTEMPTS {
            let _ = authorize(&bad, &empty_headers(), "alerts", "read-state", ip);
        }
        assert!(matches!(
            authorize(&bad, &empty_headers(), "alerts", "read-state", ip),
            Err(AuthError::RateLimited(_))
        ));
        // Das gültige Token derselben Quelle bleibt bedienbar.
        assert!(
            authorize(&q, &empty_headers(), "alerts", "read-state", ip).is_ok(),
            "Fremdversuche dürfen ein gültiges Token nicht aussperren"
        );
        let _ = crate::overlay_gateway::commands::unpair_overlay("ov-rate-victim");
    }

    #[test]
    fn rate_limit_capability_fehler_zaehlen_nicht() {
        let ip = rate_ip(23);
        // Remote-Token hat kein "audio" auf der audio-Route → Capability-Fehler.
        let remote = seed("ov-rate-cap", REMOTE_ROUTE);
        let q = query(&remote);
        for _ in 0..(crate::security::rate_limit::MAX_FAILED_ATTEMPTS + 2) {
            assert!(matches!(
                authorize(&q, &empty_headers(), "audio", "audio", ip),
                Err(AuthError::Capability)
            ));
        }
        // Kein 429: gültiges Token mit fehlender Capability sperrt sich nicht selbst aus.
        assert!(authorize(&q, &empty_headers(), "alerts", "control", ip).is_ok());
        let _ = crate::overlay_gateway::commands::unpair_overlay("ov-rate-cap");
    }

    #[test]
    fn rate_limit_ablauf_gibt_wieder_frei() {
        let ip = rate_ip(24);
        let bad = TokenQuery {
            token: Some("rate-limit-expiry-bad".to_string()),
        };
        for _ in 0..crate::security::rate_limit::MAX_FAILED_ATTEMPTS {
            let _ = authorize(&bad, &empty_headers(), "alerts", "read-state", ip);
        }
        assert!(matches!(
            authorize(&bad, &empty_headers(), "alerts", "read-state", ip),
            Err(AuthError::RateLimited(_))
        ));
        // Echten Zeitablauf prüfen: Ablauf des Eintrags in die Vergangenheit
        // setzen (kein Sleep, kein Reset — die Zeitlogik selbst wird getestet).
        rate_limit::expire_for_test(ip, &rate_limit::token_key(bad.token.as_deref()));
        assert!(matches!(
            authorize(&bad, &empty_headers(), "alerts", "read-state", ip),
            Err(AuthError::Missing)
        ));
    }
}
