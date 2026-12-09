//! Chat-Links über is.gd kürzen (Einstellung „Chat-Links automatisch kürzen“).
//!
//! Warum über Rust statt WebView-`fetch`: is.gd sendet keine CORS-Header. Die WebView verwirft die Antwort deshalb,
//! obwohl der Dienst antwortet — das Kürzen schlug im Betrieb jedes Mal fehl. Aus Rust gibt es diese Sperre nicht.
//!
//! Datenschutz: Jeder gekürzte Link geht an den Drittanbieter is.gd. Der Aufruf kommt nur vom Frontend, wenn der
//! Nutzer das Kürzen eingeschaltet hat und nur für Links aus seiner eigenen Nachricht (siehe
//! `src/services/chat/shorten-links.ts`). Gesendet wird nichts außer dem Link; der User-Agent ist generisch.

use std::time::Duration;

use crate::error::IpcError;

const ENDPOINT: &str = "https://is.gd/create.php";
const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_URL_LEN: usize = 2000;
/// Twitch-Nachrichten sind auf 500 Zeichen begrenzt; eine Kurzadresse ist deutlich kürzer.
const MAX_ANSWER_LEN: usize = 120;

/// Nur `http(s)`-Links mit Host. Alles andere ist kein Chat-Link und geht nicht an einen Fremddienst.
fn validate_target(raw: &str) -> Result<reqwest::Url, IpcError> {
    if raw.is_empty() || raw.len() > MAX_URL_LEN {
        return Err(IpcError::validation("link is empty or too long to shorten"));
    }
    let url = reqwest::Url::parse(raw).map_err(|_| IpcError::validation("not a valid link"))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(IpcError::validation(
            "only http and https links can be shortened",
        ));
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err(IpcError::validation("link has no host"));
    }
    Ok(url)
}

/// Eine echte Kurzadresse: `https://is.gd/<Kennung>`. Fehler meldet is.gd als Text („Error: …“), nicht per Status.
fn is_short_link(answer: &str) -> bool {
    answer.strip_prefix("https://is.gd/").is_some_and(|id| {
        !id.is_empty()
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    })
}

#[tauri::command]
pub async fn shorten_url(url: String) -> Result<String, IpcError> {
    let target = validate_target(url.trim())?;
    let request =
        reqwest::Url::parse_with_params(ENDPOINT, [("format", "simple"), ("url", target.as_str())])
            .map_err(|err| {
                IpcError::unknown(format!("could not build the shortening request: {err}"))
            })?;

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(TIMEOUT)
        .user_agent("CactusStreamBot")
        .build()
        .map_err(|err| IpcError::io(format!("could not build the HTTP client: {err}")))?;

    let response = client.get(request).send().await.map_err(|err| {
        if err.is_timeout() {
            IpcError::timeout("is.gd did not answer in time")
        } else {
            IpcError::io(format!("is.gd is not reachable: {err}"))
        }
    })?;
    if !response.status().is_success() {
        return Err(IpcError::provider(format!(
            "is.gd answered HTTP {}",
            response.status().as_u16()
        )));
    }
    let body = response
        .text()
        .await
        .map_err(|err| IpcError::io(format!("could not read the is.gd answer: {err}")))?;
    let answer = body.trim();
    if is_short_link(answer) {
        Ok(answer.to_string())
    } else {
        Err(IpcError::provider(format!(
            "is.gd refused the link: {}",
            answer.chars().take(MAX_ANSWER_LEN).collect::<String>()
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nur_http_links_mit_host_gehen_an_den_dienst() {
        assert!(validate_target("https://example.com/a?b=c").is_ok());
        assert!(validate_target("http://example.com").is_ok());
        for bad in [
            "",
            "ftp://example.com/a",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "kein link",
            "https://",
        ] {
            assert!(validate_target(bad).is_err(), "{bad}");
        }
        assert!(
            validate_target(&format!("https://example.com/{}", "a".repeat(MAX_URL_LEN))).is_err()
        );
    }

    #[test]
    fn nur_echte_kurzadressen_gelten_als_antwort() {
        assert!(is_short_link("https://is.gd/RitPlU"));
        assert!(is_short_link("https://is.gd/a-b_9"));
        for bad in [
            "",
            "https://is.gd/",
            "Error: Sorry, the URL you entered is on our blacklist.",
            "https://evil.example/RitPlU",
            "https://is.gd/RitPlU/extra",
            "http://is.gd/RitPlU",
        ] {
            assert!(!is_short_link(bad), "{bad}");
        }
    }
}
