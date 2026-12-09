//! Router, Handler und Tauri-Befehle der Handy-Fernsteuerung.
//!
//! Sicherheitsmodell (siehe docs/SECURITY.md): private Bind-Adresse, exakter Host, Origin- und Pflicht-Header,
//! einmaliger Kopplungscode, Cookie-Sitzung (nur als Hash gemerkt), Ratenbegrenzung, nur Sound/Clip/Marker,
//! Protokoll. Die Verbindung ist unverschlüsselt (HTTP); die App warnt davor.

use super::logic::{
    self, cookie_token, expected_host, fetch_site_ok, host_ok, is_allowed_bind_ip, origin_ok,
    Inner, PairError, Permissions, Reject, COOKIE_NAME, PORT_END, PORT_START, SESSION_MAX_AGE,
};
use crate::error::IpcError;
use axum::{
    body::{Body, Bytes},
    extract::{ConnectInfo, DefaultBodyLimit, Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    future::Future,
    net::{IpAddr, SocketAddr, TcpListener as StdTcpListener},
    pin::Pin,
    sync::{Arc, Mutex, MutexGuard, OnceLock},
    time::{Duration, Instant},
};
use tokio::sync::Semaphore;

const PAGE_HTML: &str = include_str!("../../assets/remote-phone.html");
const PAGE_JS: &str = include_str!("../../assets/remote-phone.js");
const MAX_BODY: usize = 4096;
const MAX_CONNECTIONS: usize = 32;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

type BridgeFuture = Pin<Box<dyn Future<Output = Response> + Send>>;
/// Reicht eine geprüfte Anfrage an die App weiter und liefert deren Quittung (in Tests ersetzbar).
pub type Bridge = Arc<dyn Fn(Value) -> BridgeFuture + Send + Sync>;

pub struct Remote {
    pub inner: Mutex<Inner>,
    bridge: Bridge,
    connections: Semaphore,
    task: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

impl Remote {
    pub fn new(bridge: Bridge) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(Inner::default()),
            bridge,
            connections: Semaphore::new(MAX_CONNECTIONS),
            task: Mutex::new(None),
        })
    }
}

fn json_error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

// ------------------------------------------------------------------ Router

pub fn build_router(remote: Arc<Remote>) -> Router {
    Router::new()
        .route("/", get(index))
        .route("/app.js", get(script))
        .route("/api/pair", post(pair))
        .route("/api/options", get(options))
        .route("/api/action", post(action))
        .route("/api/logout", post(logout))
        .fallback(|| async { json_error(StatusCode::NOT_FOUND, "not found") })
        .layer(DefaultBodyLimit::max(MAX_BODY))
        .layer(middleware::from_fn_with_state(remote.clone(), guard))
        .with_state(remote)
}

const PAGE_CSP: &str = concat!(
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; ",
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
);

fn with_security_headers(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(
        "permissions-policy",
        HeaderValue::from_static("camera=(), microphone=(), geolocation=()"),
    );
    headers.insert(
        "cross-origin-resource-policy",
        HeaderValue::from_static("same-origin"),
    );
    response
}

fn header_str(headers: &HeaderMap, name: impl header::AsHeaderName) -> Option<&str> {
    headers.get(name).and_then(|v| v.to_str().ok())
}

/// Für jede Anfrage: Verbindungsgrenze, exakter Host, bei POST Pflicht-Header und Origin, Zeitlimit, Sicherheits-Header.
async fn guard(State(remote): State<Arc<Remote>>, request: Request, next: Next) -> Response {
    let Ok(_permit) = remote.connections.try_acquire() else {
        return with_security_headers(json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "too many connections",
        ));
    };
    let Some(addr) = lock(&remote.inner).addr else {
        return with_security_headers(json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "remote control is off",
        ));
    };
    let expected = expected_host(addr);
    let headers = request.headers();
    if !host_ok(header_str(headers, header::HOST), &expected) {
        return with_security_headers(json_error(
            StatusCode::MISDIRECTED_REQUEST,
            "host not allowed",
        ));
    }
    if !fetch_site_ok(header_str(headers, "sec-fetch-site")) {
        return with_security_headers(json_error(
            StatusCode::FORBIDDEN,
            "cross-site request refused",
        ));
    }
    if request.method() == Method::POST {
        if header_str(headers, "x-cactus-remote") != Some("1") {
            return with_security_headers(json_error(
                StatusCode::FORBIDDEN,
                "missing request header",
            ));
        }
        if !origin_ok(header_str(headers, header::ORIGIN), &expected) {
            return with_security_headers(json_error(StatusCode::FORBIDDEN, "origin not allowed"));
        }
    }
    let response = match tokio::time::timeout(REQUEST_TIMEOUT, next.run(request)).await {
        Ok(response) => response,
        Err(_) => json_error(StatusCode::REQUEST_TIMEOUT, "request timed out"),
    };
    with_security_headers(response)
}

// ---------------------------------------------------------------- Handler

async fn index() -> Response {
    Response::builder()
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CONTENT_SECURITY_POLICY, PAGE_CSP)
        .body(Body::from(PAGE_HTML))
        .unwrap_or_else(|_| json_error(StatusCode::INTERNAL_SERVER_ERROR, "page unavailable"))
}

async fn script() -> Response {
    Response::builder()
        .header(header::CONTENT_TYPE, "text/javascript; charset=utf-8")
        .body(Body::from(PAGE_JS))
        .unwrap_or_else(|_| json_error(StatusCode::INTERNAL_SERVER_ERROR, "script unavailable"))
}

async fn pair(
    State(remote): State<Arc<Remote>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    body: Bytes,
) -> Response {
    let Ok(data) = serde_json::from_slice::<Value>(&body) else {
        return json_error(StatusCode::BAD_REQUEST, "invalid JSON");
    };
    let code = data["code"].as_str().unwrap_or("");
    if code.len() > 32 {
        return json_error(StatusCode::BAD_REQUEST, "invalid code");
    }
    let outcome = lock(&remote.inner).pair(peer.ip(), code, Instant::now());
    let mut inner = lock(&remote.inner);
    match outcome {
        Ok(token) => {
            inner.push_log("pair", "device paired", Some(peer.ip()));
            let cookie = format!(
                "{COOKIE_NAME}={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={}",
                SESSION_MAX_AGE.as_secs()
            );
            let mut response = Json(json!({ "ok": true })).into_response();
            if let Ok(value) = HeaderValue::from_str(&cookie) {
                response.headers_mut().insert(header::SET_COOKIE, value);
            }
            response
        }
        Err(PairError::Invalid) => {
            inner.push_log(
                "pair-failed",
                "wrong, expired or used code",
                Some(peer.ip()),
            );
            json_error(
                StatusCode::UNAUTHORIZED,
                "Pairing code invalid, expired or already used",
            )
        }
        Err(PairError::Locked(secs)) => {
            inner.push_log(
                "pair-locked",
                format!("locked for {secs}s"),
                Some(peer.ip()),
            );
            json_error(
                StatusCode::TOO_MANY_REQUESTS,
                &format!("Too many attempts. Try again in {secs} seconds"),
            )
        }
        Err(PairError::TooManySessions) => json_error(
            StatusCode::CONFLICT,
            "Too many paired devices. End one in the app first",
        ),
    }
}

/// Sitzungs-ID aus dem Cookie oder `None` (dann 401).
fn session_of(remote: &Remote, headers: &HeaderMap) -> Option<(String, String)> {
    let token = cookie_token(header_str(headers, header::COOKIE))?.to_string();
    let id = lock(&remote.inner).authenticate(&token, Instant::now())?;
    Some((id, token))
}

async fn options(State(remote): State<Arc<Remote>>, headers: HeaderMap) -> Response {
    if session_of(&remote, &headers).is_none() {
        return json_error(StatusCode::UNAUTHORIZED, "Not paired");
    }
    (remote.bridge)(json!({ "action": "options" })).await
}

async fn action(
    State(remote): State<Arc<Remote>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let Some((session, _)) = session_of(&remote, &headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Not paired");
    };
    let Ok(data) = serde_json::from_slice::<Value>(&body) else {
        return json_error(StatusCode::BAD_REQUEST, "invalid JSON");
    };
    let label = format!(
        "{}{}",
        data["action"]
            .as_str()
            .unwrap_or("?")
            .chars()
            .take(16)
            .collect::<String>(),
        data["target"]
            .as_str()
            .map(|t| format!(" {}", t.chars().take(40).collect::<String>()))
            .unwrap_or_default()
    );
    {
        let mut inner = lock(&remote.inner);
        if !inner.allow_command(&session, Instant::now()) {
            inner.push_log(
                "action-failed",
                format!("{label}: rate limited"),
                Some(peer.ip()),
            );
            return json_error(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many commands. Wait a moment",
            );
        }
        let perms = inner.perms;
        if let Err(reject) = logic::validate_phone_action(&data, perms) {
            let (status, message) = match reject {
                Reject::Invalid(m) => (StatusCode::BAD_REQUEST, m),
                Reject::NotAllowed(m) => (StatusCode::FORBIDDEN, m),
            };
            inner.push_log(
                "action-failed",
                format!("{label}: {message}"),
                Some(peer.ip()),
            );
            return json_error(status, message);
        }
    }
    let response = (remote.bridge)(data).await;
    let ok = response.status().is_success();
    lock(&remote.inner).push_log(
        if ok { "action" } else { "action-failed" },
        format!(
            "{label}{}",
            if ok { "" } else { ": app reported a problem" }
        ),
        Some(peer.ip()),
    );
    response
}

async fn logout(
    State(remote): State<Arc<Remote>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    if let Some(token) = cookie_token(header_str(&headers, header::COOKIE)) {
        let mut inner = lock(&remote.inner);
        if inner.revoke_by_token(token) {
            inner.push_log("logout", "device signed out", Some(peer.ip()));
        }
    }
    let mut response = Json(json!({ "ok": true })).into_response();
    response.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_static("cactus_remote=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0"),
    );
    response
}

// -------------------------------------------------------- Start/Stop und Befehle

fn bind(ip: IpAddr) -> Result<(StdTcpListener, u16), IpcError> {
    if !is_allowed_bind_ip(ip) {
        return Err(IpcError::validation("Only private home-network addresses (192.168.x.x, 10.x.x.x, 172.16-31.x.x, 100.64-127.x.x) are allowed"));
    }
    let mut last = None;
    for port in PORT_START..=PORT_END {
        match StdTcpListener::bind((ip, port)) {
            Ok(listener) => return Ok((listener, port)),
            Err(err) => last = Some(err),
        }
    }
    Err(IpcError::io(format!(
        "could not listen on {ip} ({}) — is the address correct and the port range {PORT_START}-{PORT_END} free?",
        last.map(|e| e.to_string()).unwrap_or_default()
    )))
}

impl Remote {
    pub async fn start(
        self: &Arc<Self>,
        ip: IpAddr,
        perms: Permissions,
    ) -> Result<SocketAddr, IpcError> {
        if lock(&self.inner).addr.is_some() {
            self.stop();
        }
        let (std_listener, port) = bind(ip)?;
        std_listener
            .set_nonblocking(true)
            .map_err(|e| IpcError::io(format!("could not prepare listener: {e}")))?;
        let listener = tokio::net::TcpListener::from_std(std_listener)
            .map_err(|e| IpcError::io(format!("could not hand listener to tokio: {e}")))?;
        let addr = SocketAddr::new(ip, port);
        {
            let mut inner = lock(&self.inner);
            inner.addr = Some(addr);
            inner.perms = perms;
            inner.push_log("start", format!("listening on {addr}"), None);
        }
        let router = build_router(self.clone());
        let handle = tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                router.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await;
        });
        *lock(&self.task) = Some(handle);
        Ok(addr)
    }

    pub fn stop(&self) {
        if let Some(handle) = lock(&self.task).take() {
            handle.abort();
        }
        let mut inner = lock(&self.inner);
        if inner.addr.is_some() {
            inner.push_log("stop", "remote control turned off", None);
        }
        inner.reset_for_stop();
    }
}

static REMOTE: OnceLock<Arc<Remote>> = OnceLock::new();

fn remote() -> &'static Arc<Remote> {
    REMOTE.get_or_init(|| {
        Remote::new(Arc::new(|data| {
            Box::pin(async move {
                crate::overlay_gateway::deck::bridge_event("remote://action", data).await
            })
        }))
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatus {
    running: bool,
    address: Option<String>,
    url: Option<String>,
    sound: bool,
    clip_marker: bool,
    sessions: usize,
    code_active: bool,
}

fn status_now() -> RemoteStatus {
    let inner = lock(&remote().inner);
    RemoteStatus {
        running: inner.addr.is_some(),
        address: inner.addr.map(expected_host),
        url: inner.addr.map(|a| format!("http://{}/", expected_host(a))),
        sound: inner.perms.sound,
        clip_marker: inner.perms.clip_marker,
        sessions: inner.session_count(),
        code_active: inner.code_active(Instant::now()),
    }
}

#[tauri::command]
pub async fn remote_status() -> Result<RemoteStatus, IpcError> {
    Ok(status_now())
}

#[tauri::command]
pub async fn remote_detect_ip() -> Result<Option<String>, IpcError> {
    Ok(logic::detect_lan_ip().map(|ip| ip.to_string()))
}

#[tauri::command]
pub async fn remote_start(
    bind_host: String,
    sound: bool,
    clip_marker: bool,
) -> Result<RemoteStatus, IpcError> {
    let ip: IpAddr = bind_host
        .trim()
        .parse()
        .map_err(|_| IpcError::validation("not a valid IP address"))?;
    remote()
        .start(ip, Permissions { sound, clip_marker })
        .await?;
    Ok(status_now())
}

#[tauri::command]
pub async fn remote_stop() -> Result<RemoteStatus, IpcError> {
    remote().stop();
    Ok(status_now())
}

#[tauri::command]
pub async fn remote_set_permissions(
    sound: bool,
    clip_marker: bool,
) -> Result<RemoteStatus, IpcError> {
    lock(&remote().inner).perms = Permissions { sound, clip_marker };
    Ok(status_now())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingInfo {
    code: String,
    url: String,
    expires_at_ms: i64,
}

#[tauri::command]
pub async fn remote_pairing_start() -> Result<PairingInfo, IpcError> {
    let mut inner = lock(&remote().inner);
    let addr = inner
        .addr
        .ok_or_else(|| IpcError::provider("Remote control is not running"))?;
    let (code, ttl) = inner.start_code(Instant::now());
    // Der Code steht im Fragment: Es geht nie an den Server und taucht in keinem Protokoll auf.
    Ok(PairingInfo {
        url: format!("http://{}/#code={code}", expected_host(addr)),
        code,
        expires_at_ms: chrono::Utc::now().timestamp_millis() + ttl.as_millis() as i64,
    })
}

#[tauri::command]
pub async fn remote_sessions() -> Result<Vec<logic::SessionInfo>, IpcError> {
    Ok(lock(&remote().inner).sessions(Instant::now()))
}

#[tauri::command]
pub async fn remote_revoke(id: Option<String>) -> Result<usize, IpcError> {
    let mut inner = lock(&remote().inner);
    let removed = inner.revoke(id.as_deref());
    if removed > 0 {
        inner.push_log(
            "revoked",
            format!("{removed} device(s) signed out from the app"),
            None,
        );
    }
    Ok(removed)
}

#[tauri::command]
pub async fn remote_log() -> Result<Vec<logic::LogEntry>, IpcError> {
    Ok(lock(&remote().inner).log_entries())
}

// ------------------------------------------------------------------ Tests

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use tower::ServiceExt;

    const HOST: &str = "192.168.1.20:18485";

    fn test_remote() -> (Arc<Remote>, Arc<Mutex<Vec<Value>>>) {
        let seen: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let remote = Remote::new(Arc::new(move |data| {
            sink.lock().unwrap().push(data.clone());
            Box::pin(async move {
                Json(json!({ "ok": true, "result": { "echo": data } })).into_response()
            })
        }));
        {
            let mut inner = remote.inner.lock().unwrap();
            inner.addr = Some(HOST.parse().unwrap());
            inner.perms = Permissions {
                sound: true,
                clip_marker: true,
            };
        }
        (remote, seen)
    }

    fn req(
        method: Method,
        path: &str,
        host: Option<&str>,
        extra: &[(&str, &str)],
        body: &str,
    ) -> Request {
        let mut builder = Request::builder().method(method.clone()).uri(path);
        if let Some(host) = host {
            builder = builder.header(header::HOST, host);
        }
        if method == Method::POST {
            builder = builder
                .header("x-cactus-remote", "1")
                .header(header::CONTENT_TYPE, "application/json");
        }
        for (k, v) in extra {
            builder = builder.header(*k, *v);
        }
        let mut request = builder.body(Body::from(body.to_string())).unwrap();
        request
            .extensions_mut()
            .insert(ConnectInfo(SocketAddr::from(([192, 168, 1, 50], 50000))));
        request
    }

    async fn call(remote: &Arc<Remote>, request: Request) -> (StatusCode, HeaderMap, Value) {
        let response = build_router(remote.clone()).oneshot(request).await.unwrap();
        let (parts, body) = response.into_parts();
        let bytes = to_bytes(body, 1 << 20).await.unwrap();
        (
            parts.status,
            parts.headers,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn pair_device(remote: &Arc<Remote>) -> String {
        let (code, _) = remote.inner.lock().unwrap().start_code(Instant::now());
        let (status, headers, _) = call(
            remote,
            req(
                Method::POST,
                "/api/pair",
                Some(HOST),
                &[],
                &format!("{{\"code\":\"{code}\"}}"),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let cookie = headers
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        assert!(
            cookie.contains("HttpOnly")
                && cookie.contains("SameSite=Strict")
                && cookie.contains("Max-Age=28800"),
            "{cookie}"
        );
        cookie.split(';').next().unwrap().to_string()
    }

    #[tokio::test]
    async fn host_wird_exakt_geprueft() {
        let (remote, _) = test_remote();
        for host in [
            None,
            Some("evil.example:18485"),
            Some("localhost:18485"),
            Some("192.168.1.20"),
            Some("192.168.1.20:18486"),
        ] {
            let (status, _, _) = call(&remote, req(Method::GET, "/", host, &[], "")).await;
            assert_eq!(status, StatusCode::MISDIRECTED_REQUEST, "{host:?}");
        }
        let (status, headers, _) = call(&remote, req(Method::GET, "/", Some(HOST), &[], "")).await;
        assert_eq!(status, StatusCode::OK);
        assert!(headers
            .get(header::CONTENT_SECURITY_POLICY)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("default-src 'none'"));
        assert_eq!(headers.get(header::CACHE_CONTROL).unwrap(), "no-store");
        assert_eq!(headers.get(header::X_FRAME_OPTIONS).unwrap(), "DENY");
    }

    #[tokio::test]
    async fn ausgeschaltet_antwortet_nichts() {
        let (remote, _) = test_remote();
        remote.stop();
        let (status, _, _) = call(&remote, req(Method::GET, "/", Some(HOST), &[], "")).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    }

    #[tokio::test]
    async fn post_braucht_pflicht_header_und_gleichen_origin() {
        let (remote, _) = test_remote();
        // ohne Pflicht-Header
        let mut request = req(
            Method::POST,
            "/api/pair",
            Some(HOST),
            &[],
            "{\"code\":\"X\"}",
        );
        request.headers_mut().remove("x-cactus-remote");
        assert_eq!(call(&remote, request).await.0, StatusCode::FORBIDDEN);
        // fremder Origin
        let (status, _, _) = call(
            &remote,
            req(
                Method::POST,
                "/api/pair",
                Some(HOST),
                &[("origin", "http://evil.example")],
                "{\"code\":\"X\"}",
            ),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        // Cross-Site laut Browser
        let (status, _, _) = call(
            &remote,
            req(
                Method::POST,
                "/api/pair",
                Some(HOST),
                &[("sec-fetch-site", "cross-site")],
                "{\"code\":\"X\"}",
            ),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        // eigener Origin ist ok (Code ist aber falsch: 401)
        let (status, _, _) = call(
            &remote,
            req(
                Method::POST,
                "/api/pair",
                Some(HOST),
                &[("origin", &format!("http://{HOST}"))],
                "{\"code\":\"X\"}",
            ),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn ohne_kopplung_kein_zugriff() {
        let (remote, seen) = test_remote();
        let (status, _, _) = call(
            &remote,
            req(Method::GET, "/api/options", Some(HOST), &[], ""),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        let (status, _, _) = call(
            &remote,
            req(
                Method::POST,
                "/api/action",
                Some(HOST),
                &[],
                "{\"action\":\"clip\"}",
            ),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        let (status, _, _) = call(
            &remote,
            req(
                Method::POST,
                "/api/action",
                Some(HOST),
                &[("cookie", "cactus_remote=erfunden")],
                "{\"action\":\"clip\"}",
            ),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert!(
            seen.lock().unwrap().is_empty(),
            "nichts darf die App erreichen"
        );
    }

    #[tokio::test]
    async fn kopplung_einmalig_dann_aktionen_nur_freigegebene_arten() {
        let (remote, seen) = test_remote();
        let cookie = pair_device(&remote).await;
        // dasselbe Cookie funktioniert, ein zweiter Einlöse-Versuch des Codes nicht
        let (status, _, body) = call(
            &remote,
            req(
                Method::POST,
                "/api/action",
                Some(HOST),
                &[("cookie", &cookie)],
                "{\"action\":\"sound\",\"target\":\"abc\"}",
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["ok"], true);
        assert_eq!(seen.lock().unwrap().len(), 1);
        for (payload, expected) in [
            (
                "{\"action\":\"scene\",\"target\":\"Intro\"}",
                StatusCode::BAD_REQUEST,
            ),
            (
                "{\"action\":\"action\",\"target\":\"x\"}",
                StatusCode::BAD_REQUEST,
            ),
            (
                "{\"action\":\"sound\",\"target\":\"../etc\"}",
                StatusCode::BAD_REQUEST,
            ),
            ("kein json", StatusCode::BAD_REQUEST),
        ] {
            let (status, _, _) = call(
                &remote,
                req(
                    Method::POST,
                    "/api/action",
                    Some(HOST),
                    &[("cookie", &cookie)],
                    payload,
                ),
            )
            .await;
            assert_eq!(status, expected, "{payload}");
        }
        assert_eq!(
            seen.lock().unwrap().len(),
            1,
            "abgelehnte Aktionen erreichen die App nie"
        );
        // Freigabe zurückgenommen: sofort 403
        remote.inner.lock().unwrap().perms = Permissions {
            sound: false,
            clip_marker: true,
        };
        let (status, _, _) = call(
            &remote,
            req(
                Method::POST,
                "/api/action",
                Some(HOST),
                &[("cookie", &cookie)],
                "{\"action\":\"sound\",\"target\":\"abc\"}",
            ),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        let (status, _, _) = call(
            &remote,
            req(
                Method::POST,
                "/api/action",
                Some(HOST),
                &[("cookie", &cookie)],
                "{\"action\":\"clip\"}",
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }

    #[tokio::test]
    async fn falscher_code_wird_gesperrt_und_protokolliert() {
        let (remote, _) = test_remote();
        remote.inner.lock().unwrap().start_code(Instant::now());
        for _ in 0..5 {
            let (status, _, _) = call(
                &remote,
                req(
                    Method::POST,
                    "/api/pair",
                    Some(HOST),
                    &[],
                    "{\"code\":\"FALSCH\"}",
                ),
            )
            .await;
            assert_eq!(status, StatusCode::UNAUTHORIZED);
        }
        let (status, _, _) = call(
            &remote,
            req(
                Method::POST,
                "/api/pair",
                Some(HOST),
                &[],
                "{\"code\":\"FALSCH\"}",
            ),
        )
        .await;
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
        let log = remote.inner.lock().unwrap().log_entries();
        assert!(
            log.iter().any(|e| e.kind == "pair-failed")
                && log.iter().any(|e| e.kind == "pair-locked")
        );
        assert!(
            log.iter().all(|e| !e.detail.contains("FALSCH")),
            "Codes gehören nicht ins Protokoll"
        );
    }

    #[tokio::test]
    async fn befehlsrate_und_abmelden() {
        let (remote, _) = test_remote();
        let cookie = pair_device(&remote).await;
        let mut limited = false;
        for _ in 0..(logic::COMMAND_MAX + 2) {
            let (status, _, _) = call(
                &remote,
                req(
                    Method::POST,
                    "/api/action",
                    Some(HOST),
                    &[("cookie", &cookie)],
                    "{\"action\":\"marker\"}",
                ),
            )
            .await;
            limited |= status == StatusCode::TOO_MANY_REQUESTS;
        }
        assert!(limited);
        let (status, headers, _) = call(
            &remote,
            req(
                Method::POST,
                "/api/logout",
                Some(HOST),
                &[("cookie", &cookie)],
                "",
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(headers
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("Max-Age=0"));
        let (status, _, _) = call(
            &remote,
            req(
                Method::GET,
                "/api/options",
                Some(HOST),
                &[("cookie", &cookie)],
                "",
            ),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn zu_grosser_body_wird_abgelehnt() {
        let (remote, _) = test_remote();
        let big = format!("{{\"code\":\"{}\"}}", "A".repeat(MAX_BODY + 10));
        let (status, _, _) = call(
            &remote,
            req(Method::POST, "/api/pair", Some(HOST), &[], &big),
        )
        .await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[tokio::test]
    async fn widerruf_in_der_app_sperrt_das_geraet_sofort() {
        let (remote, _) = test_remote();
        let cookie = pair_device(&remote).await;
        assert_eq!(remote.inner.lock().unwrap().revoke(None), 1);
        let (status, _, _) = call(
            &remote,
            req(
                Method::GET,
                "/api/options",
                Some(HOST),
                &[("cookie", &cookie)],
                "",
            ),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }

    /// Echter Socket: der Listener hört nur an der gewählten Heimnetz-Adresse, nicht auf Loopback, und stoppt wirklich.
    /// Ohne private Heimnetz-Adresse auf dem Rechner (zum Beispiel in einer CI) wird der Test übersprungen.
    #[tokio::test]
    async fn echter_listener_nur_an_der_gewaehlten_adresse() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let Some(lan) = logic::detect_lan_ip() else {
            return;
        };
        let (remote, _) = test_remote();
        remote.stop();
        let addr = remote
            .start(IpAddr::V4(lan), Permissions::default())
            .await
            .unwrap();
        async fn get(addr: SocketAddr, host: &str) -> String {
            let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
            stream
                .write_all(
                    format!("GET / HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n")
                        .as_bytes(),
                )
                .await
                .unwrap();
            let mut out = Vec::new();
            let _ = stream.read_to_end(&mut out).await;
            String::from_utf8_lossy(&out).to_string()
        }
        assert!(get(addr, &expected_host(addr))
            .await
            .starts_with("HTTP/1.1 200"));
        assert!(get(addr, "evil.example:18485")
            .await
            .starts_with("HTTP/1.1 421"));
        let loopback = SocketAddr::new(IpAddr::from([127, 0, 0, 1]), addr.port());
        assert!(
            tokio::net::TcpStream::connect(loopback).await.is_err(),
            "Loopback darf nicht lauschen"
        );
        remote.stop();
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(
            tokio::net::TcpStream::connect(addr).await.is_err(),
            "nach dem Stopp darf niemand mehr verbinden"
        );
    }

    #[test]
    fn bind_lehnt_unerlaubte_adressen_ab() {
        for bad in ["0.0.0.0", "127.0.0.1", "8.8.8.8", "::1"] {
            assert!(bind(bad.parse().unwrap()).is_err(), "{bad}");
        }
    }
}
