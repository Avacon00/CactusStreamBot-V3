use std::{net::Ipv4Addr, sync::Arc, time::Duration};

use axum::{
    extract::{Query, State},
    http::{header, StatusCode},
    response::IntoResponse,
    routing::get,
    Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{oneshot, Mutex};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::{error::IpcError, security::crypto::random_bytes};

const AUTHORIZATION_TIMEOUT: Duration = Duration::from_secs(300);
const SCOPE: &str = "https://www.googleapis.com/auth/youtube.readonly";
const AUTHORIZE_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";

static AUTHORIZATION: Mutex<Option<(Uuid, oneshot::Sender<()>)>> = Mutex::const_new(None);

#[derive(Clone)]
struct CallbackState {
    expected_state: String,
    reply: Arc<Mutex<Option<oneshot::Sender<AuthorizationReply>>>>,
}

#[derive(Deserialize)]
struct CallbackQuery {
    state: Option<String>,
    code: Option<String>,
    error: Option<String>,
}

enum AuthorizationReply {
    Code(String),
    Denied,
}

fn oauth_url(client_id: &str, redirect: &str, state: &str, verifier: &str) -> reqwest::Url {
    let mut url = reqwest::Url::parse(AUTHORIZE_URL).expect("fixed Google authorization URL");
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    url.query_pairs_mut().extend_pairs([
        ("client_id", client_id),
        ("redirect_uri", redirect),
        ("response_type", "code"),
        ("scope", SCOPE),
        ("state", state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
        ("access_type", "offline"),
        ("prompt", "consent"),
    ]);
    url
}

async fn callback(
    State(session): State<CallbackState>,
    Query(query): Query<CallbackQuery>,
) -> impl IntoResponse {
    let headers = [
        (header::CACHE_CONTROL, "no-store"),
        (header::REFERRER_POLICY, "no-referrer"),
    ];
    let matches = query
        .state
        .as_deref()
        .is_some_and(|state| bool::from(state.as_bytes().ct_eq(session.expected_state.as_bytes())));
    if !matches {
        return (
            StatusCode::BAD_REQUEST,
            headers,
            "Authorization request did not match.",
        )
            .into_response();
    }
    let reply = match (query.code, query.error) {
        (Some(code), None) if !code.is_empty() => AuthorizationReply::Code(code),
        (None, Some(_)) => AuthorizationReply::Denied,
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                headers,
                "Authorization response incomplete.",
            )
                .into_response()
        }
    };
    let accepted = session
        .reply
        .lock()
        .await
        .take()
        .is_some_and(|sender| sender.send(reply).is_ok());
    if accepted {
        (
            StatusCode::OK,
            headers,
            "Return to CactusStreamBot to see the authorization result.",
        )
            .into_response()
    } else {
        (StatusCode::GONE, headers, "Authorization session ended.").into_response()
    }
}

#[derive(Deserialize, Serialize)]
pub struct YoutubeTokens {
    access_token: String,
    refresh_token: Option<String>,
}

async fn authorize(app: &AppHandle, client_id: &str) -> Result<YoutubeTokens, IpcError> {
    let verifier = Zeroizing::new(URL_SAFE_NO_PAD.encode(random_bytes::<32>()));
    let state = URL_SAFE_NO_PAD.encode(random_bytes::<32>());
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(IpcError::io)?;
    let port = listener.local_addr().map_err(IpcError::io)?.port();
    let redirect = format!("http://127.0.0.1:{port}/oauth/callback");
    let (reply, result) = oneshot::channel();
    let router = Router::new()
        .route("/oauth/callback", get(callback))
        .with_state(CallbackState {
            expected_state: state.clone(),
            reply: Arc::new(Mutex::new(Some(reply))),
        });
    let (shutdown, stopped) = oneshot::channel::<()>();
    tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .await;
    });

    let url = oauth_url(client_id, &redirect, &state, &verifier);
    app.opener()
        .open_url(url.to_string(), None::<&str>)
        .map_err(|_| IpcError::provider("could not open the browser for YouTube authorization"))?;
    let received = tokio::time::timeout(AUTHORIZATION_TIMEOUT, result).await;
    drop(shutdown);
    let reply = received
        .map_err(|_| IpcError::timeout("youtube-authorization-expired"))?
        .map_err(|_| IpcError::auth("youtube-authorization-cancelled"))?;
    let AuthorizationReply::Code(code) = reply else {
        return Err(IpcError::auth("youtube-authorization-denied"));
    };
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| IpcError::provider("could not initialize Google OAuth connection"))?;
    let response = client
        .post(TOKEN_URL)
        .form(&[
            ("client_id", client_id),
            ("code", code.as_str()),
            ("code_verifier", verifier.as_str()),
            ("redirect_uri", redirect.as_str()),
            ("grant_type", "authorization_code"),
        ])
        .send()
        .await
        .map_err(|_| IpcError::provider("Google OAuth token exchange failed"))?;
    if !response.status().is_success() {
        return Err(IpcError::auth(format!(
            "Google OAuth token exchange rejected (HTTP {})",
            response.status()
        )));
    }
    let tokens: YoutubeTokens = response
        .json()
        .await
        .map_err(|_| IpcError::provider("invalid Google token response"))?;
    if tokens.access_token.is_empty() {
        return Err(IpcError::auth("Google OAuth token response was empty"));
    }
    Ok(tokens)
}

#[tauri::command]
pub async fn youtube_authorize(
    request_id: String,
    client_id: String,
    app: AppHandle,
) -> Result<YoutubeTokens, IpcError> {
    let id = Uuid::parse_str(&request_id)
        .map_err(|_| IpcError::validation("invalid authorization request ID"))?;
    let client_id = client_id.trim();
    if client_id.is_empty() || client_id.len() > 256 {
        return Err(IpcError::validation(
            "enter a valid Google Desktop OAuth client ID",
        ));
    }
    let (cancel, cancelled) = oneshot::channel();
    *AUTHORIZATION.lock().await = Some((id, cancel));
    let result = tokio::select! {
        result = authorize(&app, client_id) => result,
        _ = cancelled => Err(IpcError::auth("youtube-authorization-cancelled")),
    };
    let mut active = AUTHORIZATION.lock().await;
    if active
        .as_ref()
        .is_some_and(|(active_id, _)| *active_id == id)
    {
        active.take();
    }
    result
}

#[tauri::command]
pub async fn youtube_cancel_authorization(request_id: String) -> Result<(), IpcError> {
    let id = Uuid::parse_str(&request_id)
        .map_err(|_| IpcError::validation("invalid authorization request ID"))?;
    let mut active = AUTHORIZATION.lock().await;
    if active
        .as_ref()
        .is_some_and(|(active_id, _)| *active_id == id)
    {
        active.take();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_oauth_uses_read_only_pkce_and_loopback() {
        let url = oauth_url(
            "test-client",
            "http://127.0.0.1:12345/oauth/callback",
            "test-state",
            "test-verifier",
        );
        let params: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(url.host_str(), Some("accounts.google.com"));
        assert_eq!(params["scope"], SCOPE);
        assert_eq!(params["response_type"], "code");
        assert_eq!(params["code_challenge_method"], "S256");
        assert_eq!(
            params["code_challenge"],
            URL_SAFE_NO_PAD.encode(Sha256::digest(b"test-verifier"))
        );
        assert_eq!(
            params["redirect_uri"],
            "http://127.0.0.1:12345/oauth/callback"
        );
        assert_eq!(params["state"], "test-state");
        assert!(!params.contains_key("code_verifier"));
    }

    #[tokio::test]
    async fn desktop_callback_accepts_only_the_matching_session_once() {
        let (sender, mut receiver) = oneshot::channel();
        let session = CallbackState {
            expected_state: "test-session".to_owned(),
            reply: Arc::new(Mutex::new(Some(sender))),
        };
        let reply = |state: &str| {
            Query(CallbackQuery {
                state: Some(state.to_owned()),
                code: None,
                error: Some("access_denied".to_owned()),
            })
        };
        assert_eq!(
            callback(State(session.clone()), reply("different-session"))
                .await
                .into_response()
                .status(),
            StatusCode::BAD_REQUEST
        );
        assert!(matches!(
            receiver.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
        assert_eq!(
            callback(State(session.clone()), reply("test-session"))
                .await
                .into_response()
                .status(),
            StatusCode::OK
        );
        assert!(matches!(
            receiver.try_recv(),
            Ok(AuthorizationReply::Denied)
        ));
        assert_eq!(
            callback(State(session), reply("test-session"))
                .await
                .into_response()
                .status(),
            StatusCode::GONE
        );
    }
}
