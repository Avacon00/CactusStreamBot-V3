//! Stream Deck pairing and acknowledged renderer actions.
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn code_is_one_use_expires_and_locks_after_five_failures() {
        let now = std::time::Instant::now();
        let mut code = PairCode::new("ABCD-EFGH", now);
        assert!(!code.redeem("wrong", now));
        assert!(code.redeem("ABCD-EFGH", now));
        assert!(!code.redeem("ABCD-EFGH", now));
        let mut code = PairCode::new("ABCD-EFGH", now);
        assert!(!code.redeem("ABCD-EFGH", now + std::time::Duration::from_secs(300)));
        let mut code = PairCode::new("ABCD-EFGH", now);
        for _ in 0..5 {
            assert!(!code.redeem("wrong", now));
        }
        assert!(!code.redeem("ABCD-EFGH", now));
    }
    #[test]
    fn actions_reject_unknown_actions_and_missing_parameters() {
        for value in [
            serde_json::json!({"action":"exec"}),
            serde_json::json!({"action":"scene"}),
            serde_json::json!({"action":"shoutout","target":"bad login"}),
            serde_json::json!({"action":"action"}),
            serde_json::json!({"action":"action","target":"nicht erlaubt!"}),
            serde_json::json!({"action":"action","target":"../x"}),
        ] {
            assert!(validate_action(&value).is_err());
        }
        for value in [
            serde_json::json!({"action":"clip"}),
            serde_json::json!({"action":"marker"}),
            serde_json::json!({"action":"scene","target":"Intro"}),
            serde_json::json!({"action":"sound","target":"id"}),
            serde_json::json!({"action":"shoutout","target":"cactus_88"}),
            serde_json::json!({"action":"action","target":"0f8fad5b-d9cb-469f-a165-70867728950e"}),
        ] {
            assert!(validate_action(&value).is_ok());
        }
    }
}

use super::{gateway, lock_or_recover, pairing_store, TokenEntry};
use crate::{
    error::IpcError,
    security::crypto::{random_bytes, sha256_hex},
};
use axum::{
    body::Bytes,
    extract::ConnectInfo,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::Emitter;
use tokio::sync::oneshot;

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static DECK: OnceLock<Mutex<DeckState>> = OnceLock::new();
fn state() -> &'static Mutex<DeckState> {
    DECK.get_or_init(Mutex::default)
}
pub fn init(app: tauri::AppHandle) {
    let _ = APP.set(app);
}
#[derive(Default)]
struct DeckState {
    code: Option<PairCode>,
    last_seen: Option<Instant>,
    pending: HashMap<String, oneshot::Sender<Result<Value, String>>>,
}
struct PairCode {
    hash: String,
    expires: Instant,
    attempts: u8,
    used: bool,
}
impl PairCode {
    fn new(code: &str, now: Instant) -> Self {
        Self {
            hash: sha256_hex(code.as_bytes()),
            expires: now + Duration::from_secs(300),
            attempts: 0,
            used: false,
        }
    }
    fn redeem(&mut self, code: &str, now: Instant) -> bool {
        if self.used || now >= self.expires || self.attempts >= 5 {
            return false;
        }
        self.attempts += 1;
        self.used = self.hash == sha256_hex(code.as_bytes());
        self.used
    }
}
fn fail(status: StatusCode, error: &str) -> Response {
    (status, Json(json!({"error":error}))).into_response()
}
fn node_request(headers: &HeaderMap, peer: SocketAddr) -> bool {
    peer.ip().is_loopback() && !headers.contains_key("origin")
}
fn authorized(headers: &HeaderMap) -> bool {
    let token = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));
    token.is_some_and(|raw| {
        lock_or_recover(&gateway().tokens)
            .get(&sha256_hex(raw.as_bytes()))
            .is_some_and(|entry| {
                entry.route == "deck" && entry.capabilities.iter().any(|c| c == "deck-action")
            })
    })
}
fn validate_action(value: &Value) -> Result<(), &'static str> {
    let action = value["action"].as_str().ok_or("missing action")?;
    if !["clip", "marker", "shoutout", "sound", "scene", "action"].contains(&action) {
        return Err("unknown action");
    }
    if ["shoutout", "sound", "scene", "action"].contains(&action) {
        let target = value["target"]
            .as_str()
            .filter(|s| !s.trim().is_empty() && s.len() <= 256)
            .ok_or("missing or invalid target")?;
        if action == "shoutout"
            && !target
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_')
        {
            return Err("invalid Twitch login");
        }
    }
    // Aktions-IDs sind UUIDs: nur Buchstaben, Ziffern und Bindestriche.
    if action == "action"
        && !value["target"]
            .as_str()
            .unwrap_or_default()
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err("invalid action id");
    }
    if action == "marker"
        && value
            .get("target")
            .is_some_and(|v| v.as_str().is_none_or(|s| s.len() > 140))
    {
        return Err("invalid marker description");
    }
    Ok(())
}
#[tauri::command]
pub async fn deck_pairing_start() -> Result<Value, IpcError> {
    let inner = lock_or_recover(&gateway().inner);
    if !inner.running {
        return Err(IpcError::provider("Gateway is not running"));
    }
    let port = inner
        .port
        .ok_or_else(|| IpcError::provider("Gateway has no port"))?;
    drop(inner);
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let bytes = random_bytes::<8>();
    let raw: String = bytes
        .iter()
        .map(|n| ALPHABET[usize::from(*n) % ALPHABET.len()] as char)
        .collect();
    let code = format!("{}-{}", &raw[..4], &raw[4..]);
    lock_or_recover(state()).code = Some(PairCode::new(&code, Instant::now()));
    Ok(
        json!({"code":format!("{code}:{port}"),"expiresAtMs":chrono::Utc::now().timestamp_millis()+300_000}),
    )
}
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeckStatus {
    paired: bool,
    connected: bool,
    /// Sekunden seit dem letzten Lebenszeichen des Plugins (Kopplung oder Heartbeat); nur wenn gekoppelt.
    last_seen_secs: Option<u64>,
}

/// Reine Ableitung des Zustands — „verbunden“ nur mit laufendem Gateway, gekoppeltem Plugin und einem
/// Lebenszeichen der letzten 60 Sekunden. Ohne Kopplung gibt es keinen „letzten Kontakt“.
fn status_from(paired: bool, running: bool, last_seen: Option<Duration>) -> DeckStatus {
    let last_seen = if paired { last_seen } else { None };
    DeckStatus {
        paired,
        connected: paired
            && running
            && last_seen.is_some_and(|elapsed| elapsed < Duration::from_secs(60)),
        last_seen_secs: last_seen.map(|elapsed| elapsed.as_secs()),
    }
}

#[tauri::command]
pub async fn deck_status() -> Result<DeckStatus, IpcError> {
    let paired = lock_or_recover(&gateway().tokens)
        .values()
        .any(|e| e.route == "deck");
    let running = lock_or_recover(&gateway().inner).running;
    let last_seen = lock_or_recover(state()).last_seen.map(|t| t.elapsed());
    Ok(status_from(paired, running, last_seen))
}
#[tauri::command]
pub async fn deck_unpair() -> Result<(), IpcError> {
    let mut deck = lock_or_recover(state());
    let removed = {
        let mut tokens = lock_or_recover(&gateway().tokens);
        let before = tokens.len();
        tokens.retain(|_, e| e.route != "deck");
        before - tokens.len()
    };
    deck.code = None;
    deck.last_seen = None;
    deck.pending.clear();
    if removed == 0 {
        // No silent success: nothing was paired, so nothing was revoked.
        return Err(IpcError::not_found("not-paired: no Stream Deck is paired"));
    }
    pairing_store::persist();
    Ok(())
}
#[tauri::command]
pub async fn deck_action_result(
    request_id: String,
    result: Option<Value>,
    error: Option<String>,
) -> Result<(), IpcError> {
    let sender = lock_or_recover(state())
        .pending
        .remove(&request_id)
        .ok_or_else(|| IpcError::not_found("request expired"))?;
    let _ = sender.send(match error {
        Some(e) => Err(e),
        None => Ok(result.unwrap_or(Value::Null)),
    });
    Ok(())
}
pub async fn pair(
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if !node_request(&headers, peer) {
        return fail(
            StatusCode::FORBIDDEN,
            "Only local plugin requests are accepted",
        );
    }
    let data: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => return fail(StatusCode::BAD_REQUEST, "invalid JSON"),
    };
    let mut deck = lock_or_recover(state());
    if !deck
        .code
        .as_mut()
        .is_some_and(|c| c.redeem(data["code"].as_str().unwrap_or(""), Instant::now()))
    {
        return fail(
            StatusCode::UNAUTHORIZED,
            "Pairing code invalid, expired or locked",
        );
    }
    let token = sha256_hex(&random_bytes::<32>());
    {
        let mut tokens = lock_or_recover(&gateway().tokens);
        tokens.retain(|_, e| e.route != "deck");
        tokens.insert(
            sha256_hex(token.as_bytes()),
            TokenEntry {
                overlay_id: "stream-deck".into(),
                route: "deck".into(),
                capabilities: vec!["deck-action".into()],
            },
        );
    }
    deck.last_seen = Some(Instant::now());
    deck.pending.clear();
    pairing_store::persist();
    Json(json!({"token":token,"instanceId":pairing_store::instance_id()})).into_response()
}
fn check(headers: &HeaderMap, peer: SocketAddr) -> Result<(), (StatusCode, &'static str)> {
    if !node_request(headers, peer) {
        return Err((
            StatusCode::FORBIDDEN,
            "Only local plugin requests are accepted",
        ));
    }
    if !authorized(headers) {
        return Err((StatusCode::UNAUTHORIZED, "Plugin is not paired"));
    }
    lock_or_recover(state()).last_seen = Some(Instant::now());
    Ok(())
}

pub async fn heartbeat(ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap) -> Response {
    if let Err((status, message)) = check(&headers, peer) {
        return fail(status, message);
    }
    Json(json!({"paired":true})).into_response()
}
async fn bridge(data: Value) -> Response {
    bridge_event("deck://action", data).await
}
/// Gemeinsame Brücke zur App: Stream Deck (`deck://action`) und Handy-Fernsteuerung (`remote://action`)
/// nutzen dieselbe Quittungslogik, aber getrennte Ereignisse, damit der eine Weg den anderen nicht mitschaltet.
pub(crate) async fn bridge_event(event: &'static str, data: Value) -> Response {
    let request_id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    {
        let mut deck = lock_or_recover(state());
        if deck.pending.len() >= 8 {
            return fail(StatusCode::TOO_MANY_REQUESTS, "Too many pending actions");
        }
        deck.pending.insert(request_id.clone(), tx);
    }
    let sent = APP.get().is_some_and(|app| {
        app.emit_to(
            "main",
            event,
            json!({"requestId":request_id,"request":data,"expiresAtMs":chrono::Utc::now().timestamp_millis()+8000}),
        )
        .is_ok()
    });
    if !sent {
        lock_or_recover(state()).pending.remove(&request_id);
        return fail(StatusCode::SERVICE_UNAVAILABLE, "App is not ready");
    }
    let response = await_reply(rx, Duration::from_secs(8)).await;
    lock_or_recover(state()).pending.remove(&request_id);
    response
}
async fn await_reply(rx: oneshot::Receiver<Result<Value, String>>, timeout: Duration) -> Response {
    match tokio::time::timeout(timeout, rx).await {
        Ok(Ok(Ok(value))) => Json(json!({"ok":true,"result":value})).into_response(),
        Ok(Ok(Err(error))) => fail(StatusCode::UNPROCESSABLE_ENTITY, &error),
        Ok(Err(_)) => fail(StatusCode::UNAUTHORIZED, "Pairing revoked"),
        Err(_) => fail(
            StatusCode::GATEWAY_TIMEOUT,
            "App did not acknowledge; action outcome unknown",
        ),
    }
}

pub async fn action(
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err((status, message)) = check(&headers, peer) {
        return fail(status, message);
    }
    let data: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => return fail(StatusCode::BAD_REQUEST, "invalid JSON"),
    };
    if let Err(e) = validate_action(&data) {
        return fail(StatusCode::BAD_REQUEST, e);
    }
    bridge(data).await
}
pub async fn options(ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap) -> Response {
    if let Err((status, message)) = check(&headers, peer) {
        return fail(status, message);
    }
    bridge(json!({"action":"options"})).await
}

#[cfg(test)]
mod endpoint_tests {
    use super::*;
    use axum::body::to_bytes;
    use axum::http::HeaderValue;
    #[tokio::test]
    async fn pairing_auth_action_validation_and_revocation_use_real_handlers() {
        let peer = SocketAddr::from(([127, 0, 0, 1], 41414));
        let now = Instant::now();
        lock_or_recover(state()).code = Some(PairCode::new("ABCD-EFGH", now));
        let response = pair(
            ConnectInfo(peer),
            HeaderMap::new(),
            Bytes::from_static(b"{\"code\":\"ABCD-EFGH\"}"),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let body: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        let token = body["token"].as_str().unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            "authorization",
            HeaderValue::from_str(&format!("Bearer {token}")).unwrap(),
        );
        assert!(authorized(&headers));
        assert!(!authorized(&HeaderMap::new()));
        let mut browser = headers.clone();
        browser.insert("origin", HeaderValue::from_static("http://localhost:1420"));
        assert_eq!(
            heartbeat(ConnectInfo(peer), browser).await.status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            heartbeat(ConnectInfo(peer), headers.clone()).await.status(),
            StatusCode::OK
        );
        assert_eq!(
            action(
                ConnectInfo(peer),
                headers.clone(),
                Bytes::from_static(b"{\"action\":\"exec\"}")
            )
            .await
            .status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            pair(
                ConnectInfo(peer),
                HeaderMap::new(),
                Bytes::from_static(b"{\"code\":\"ABCD-EFGH\"}")
            )
            .await
            .status(),
            StatusCode::UNAUTHORIZED
        );
        // Old tokens must stop working after rotation, without revoking overlays.
        lock_or_recover(state()).code = Some(PairCode::new("JKLM-NPQR", now));
        assert_eq!(
            pair(
                ConnectInfo(peer),
                HeaderMap::new(),
                Bytes::from_static(b"{\"code\":\"JKLM-NPQR\"}")
            )
            .await
            .status(),
            StatusCode::OK
        );
        assert!(!authorized(&headers));
        deck_unpair().await.unwrap();
        // Unpairing again must not pretend to have revoked anything.
        assert!(deck_unpair().await.is_err());
        assert_eq!(
            heartbeat(ConnectInfo(peer), headers).await.status(),
            StatusCode::UNAUTHORIZED
        );
    }
}

#[cfg(test)]
mod acknowledgement_tests {
    use super::*;
    #[tokio::test]
    async fn replies_preserve_success_provider_error_timeout_and_revocation() {
        let (tx, rx) = oneshot::channel();
        tx.send(Ok(json!({"id":"real-clip"}))).unwrap();
        let reply = await_reply(rx, Duration::from_millis(1)).await;
        assert_eq!(reply.status(), StatusCode::OK);
        let body: Value =
            serde_json::from_slice(&axum::body::to_bytes(reply.into_body(), 4096).await.unwrap())
                .unwrap();
        assert_eq!(body, json!({"ok":true,"result":{"id":"real-clip"}}));
        let (tx, rx) = oneshot::channel();
        tx.send(Err("Twitch offline".into())).unwrap();
        assert_eq!(
            await_reply(rx, Duration::from_millis(1)).await.status(),
            StatusCode::UNPROCESSABLE_ENTITY
        );
        let (_tx, rx) = oneshot::channel();
        assert_eq!(
            await_reply(rx, Duration::from_millis(1)).await.status(),
            StatusCode::GATEWAY_TIMEOUT
        );
        let (tx, rx) = oneshot::channel();
        drop(tx);
        assert_eq!(
            await_reply(rx, Duration::from_millis(1)).await.status(),
            StatusCode::UNAUTHORIZED
        );
    }
}

#[cfg(test)]
mod status_tests {
    use super::*;

    #[test]
    fn status_connected_only_when_paired_running_and_recently_seen() {
        let seen = |secs| Some(Duration::from_secs(secs));
        assert_eq!(
            status_from(true, true, seen(5)),
            DeckStatus {
                paired: true,
                connected: true,
                last_seen_secs: Some(5)
            }
        );
        // 60 Sekunden ohne Lebenszeichen = offline, der letzte Kontakt bleibt sichtbar.
        assert_eq!(
            status_from(true, true, seen(60)),
            DeckStatus {
                paired: true,
                connected: false,
                last_seen_secs: Some(60)
            }
        );
        // Gateway aus: nie „verbunden“, auch bei frischem Lebenszeichen.
        assert!(!status_from(true, false, seen(1)).connected);
        // Gekoppelt, aber noch nie Kontakt gehabt.
        assert_eq!(
            status_from(true, true, None),
            DeckStatus {
                paired: true,
                connected: false,
                last_seen_secs: None
            }
        );
    }

    #[test]
    fn status_without_pairing_has_no_last_contact() {
        // Ein Rest-Zeitstempel eines entkoppelten Decks darf nicht als Kontakt erscheinen.
        assert_eq!(
            status_from(false, true, Some(Duration::from_secs(3))),
            DeckStatus {
                paired: false,
                connected: false,
                last_seen_secs: None
            }
        );
    }

    #[test]
    fn status_serializes_in_camel_case() {
        let json =
            serde_json::to_value(status_from(true, true, Some(Duration::from_secs(7)))).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"paired": true, "connected": true, "lastSeenSecs": 7})
        );
    }
}
