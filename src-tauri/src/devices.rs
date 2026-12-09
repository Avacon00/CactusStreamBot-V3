//! SSRF-sicherer LAN-HTTP-Proxy für lokale Hardware (§16 / Block D):
//! - Elgato Key Light (`/elgato/lights`: GET, PUT)
//! - Ulanzi / AWTRIX (`/api/stats`: GET, `/api/notify`: POST)
//!
//! Warum über Rust-IPC statt WebView-`fetch`: Die App-CSP bleibt eng
//! (`connect-src` nur `127.0.0.1` + `localhost` + definierte Remote-APIs);
//! LAN-IPs (`192.168.x.x`, `*.local`) werden NICHT in der WebView-CSP geöffnet.
//! Gleichzeitig verhindert strenge Host-, IP-, Pfad-, Redirect- und DNS-Prüfung
//! SSRF auf Cloud-Metadaten (`169.254.169.254`) oder beliebige Internet-/Intranet-Ziele.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

use reqwest::Method;

use crate::error::IpcError;

const DNS_TIMEOUT: Duration = Duration::from_secs(3);
const HTTP_TIMEOUT: Duration = Duration::from_secs(5);
/// Die JSON-Antworten dieser Geräte sind winzig. Mehr ist ein Fehler und wird nicht vollständig in den Speicher gelesen.
const MAX_DEVICE_RESPONSE_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
enum ValidatedHost {
    Ip(IpAddr),
    Domain(String),
}

impl ValidatedHost {
    fn url_authority(&self, port: u16) -> String {
        match self {
            Self::Ip(IpAddr::V4(v4)) => format!("{v4}:{port}"),
            Self::Ip(IpAddr::V6(v6)) => format!("[{v6}]:{port}"),
            Self::Domain(domain) => format!("{domain}:{port}"),
        }
    }
}

fn is_allowed_ipv4(v4: Ipv4Addr) -> bool {
    if v4.is_link_local()
        || v4.is_unspecified()
        || v4.is_broadcast()
        || v4.is_multicast()
        || v4.is_documentation()
    {
        return false;
    }
    v4.is_private() || v4.is_loopback()
}

fn is_allowed_ipv6(v6: Ipv6Addr) -> bool {
    if let Some(mapped) = v6.to_ipv4_mapped() {
        return is_allowed_ipv4(mapped);
    }
    if v6.is_unspecified() || v6.is_multicast() {
        return false;
    }
    // Unique Local Addresses (fc00::/7) oder Loopback (::1) — kein fe80:: Link-Local.
    let is_ula = (v6.segments()[0] & 0xfe00) == 0xfc00;
    v6.is_loopback() || is_ula
}

pub(crate) fn is_allowed_lan_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_allowed_ipv4(v4),
        IpAddr::V6(v6) => is_allowed_ipv6(v6),
    }
}

fn is_valid_domain_label(label: &str) -> bool {
    if label.is_empty() || label.len() > 63 {
        return false;
    }
    if label.starts_with('-') || label.ends_with('-') {
        return false;
    }
    label
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn validate_lan_host(raw: &str) -> Result<ValidatedHost, IpcError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 253 {
        return Err(IpcError::validation("device host is required"));
    }
    if trimmed
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '@' | '/' | '?' | '#' | '\\'))
    {
        return Err(IpcError::validation(
            "device host contains invalid characters",
        ));
    }

    // Geklammerte IPv6-Literale ([::1]) direkt als IP prüfen.
    let ip_candidate = trimmed
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(trimmed);

    if let Ok(ip) = ip_candidate.parse::<IpAddr>() {
        if !is_allowed_lan_ip(ip) {
            return Err(IpcError::validation(
                "only private RFC1918/ULA or loopback LAN addresses are permitted",
            ));
        }
        return Ok(ValidatedHost::Ip(ip));
    }

    if trimmed.contains(':') || trimmed.contains('[') || trimmed.contains(']') {
        return Err(IpcError::validation("invalid device host syntax"));
    }

    let normalized = trimmed.trim_end_matches('.').to_ascii_lowercase();
    if normalized.is_empty() || normalized.contains("..") {
        return Err(IpcError::validation("invalid device hostname"));
    }

    let is_allowed_name = normalized == "localhost"
        || normalized.ends_with(".localhost")
        || normalized.ends_with(".local");
    if !is_allowed_name {
        return Err(IpcError::validation(
            "only private/loopback IP addresses, localhost, or .local mDNS hostnames are permitted",
        ));
    }

    let labels: Vec<&str> = normalized.split('.').collect();
    if labels.is_empty() || !labels.iter().all(|label| is_valid_domain_label(label)) {
        return Err(IpcError::validation("invalid device hostname"));
    }

    Ok(ValidatedHost::Domain(normalized))
}

fn validate_scheme(scheme: Option<&str>) -> Result<&'static str, IpcError> {
    match scheme.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        None | Some("") | Some("http") => Ok("http"),
        Some("https") => Ok("https"),
        Some(_) => Err(IpcError::validation(
            "only http and https schemes are supported",
        )),
    }
}

fn validate_port(port: u16) -> Result<u16, IpcError> {
    if port == 0 {
        return Err(IpcError::validation(
            "device port must be between 1 and 65535",
        ));
    }
    Ok(port)
}

async fn resolve_and_build_client(
    host: &ValidatedHost,
    port: u16,
) -> Result<reqwest::Client, IpcError> {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(HTTP_TIMEOUT);

    if let ValidatedHost::Domain(domain) = host {
        let lookup = tokio::time::timeout(
            DNS_TIMEOUT,
            tokio::net::lookup_host((domain.as_str(), port)),
        )
        .await
        .map_err(|_| IpcError::timeout("DNS lookup timed out for local device"))?
        .map_err(|err| IpcError::io(format!("DNS lookup failed: {err}")))?;

        let addrs: Vec<SocketAddr> = lookup.collect();
        if addrs.is_empty() {
            return Err(IpcError::io("device hostname resolved to no addresses"));
        }
        if let Some(bad) = addrs.iter().find(|addr| !is_allowed_lan_ip(addr.ip())) {
            return Err(IpcError::validation(format!(
                "resolved address {} is outside permitted LAN ranges",
                bad.ip()
            )));
        }
        builder = builder.resolve_to_addrs(domain, &addrs);
    }

    builder
        .build()
        .map_err(|err| IpcError::io(format!("could not build LAN HTTP client: {err}")))
}

async fn execute_lan_request(
    host_raw: &str,
    port_raw: u16,
    scheme_raw: Option<&str>,
    path: &str,
    method: Method,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, IpcError> {
    let host = validate_lan_host(host_raw)?;
    let port = validate_port(port_raw)?;
    let scheme = validate_scheme(scheme_raw)?;

    let client = resolve_and_build_client(&host, port).await?;
    let url = format!("{scheme}://{}{path}", host.url_authority(port));

    let mut request = client.request(method, &url);
    if let Some(payload) = body {
        request = request.json(&payload);
    }

    let response = request.send().await.map_err(|err| {
        if err.is_timeout() {
            IpcError::timeout(format!("device request timed out: {err}"))
        } else {
            IpcError::io(format!("device unreachable: {err}"))
        }
    })?;

    let status = response.status();
    if status.is_redirection() {
        return Err(IpcError::validation(
            "redirects from LAN devices are rejected",
        ));
    }

    if response
        .content_length()
        .is_some_and(|len| len > MAX_DEVICE_RESPONSE_BYTES as u64)
    {
        return Err(IpcError::validation("device response too large"));
    }
    // Stückweise lesen: Eine Antwort ohne Content-Length (chunked) wird sonst erst nach dem Lesen als zu groß erkannt.
    let mut response = response;
    let mut raw_bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| IpcError::io(format!("failed reading device response: {err}")))?
    {
        if raw_bytes.len() + chunk.len() > MAX_DEVICE_RESPONSE_BYTES {
            return Err(IpcError::validation("device response too large"));
        }
        raw_bytes.extend_from_slice(&chunk);
    }

    if !status.is_success() {
        return Err(IpcError::provider(format!(
            "device returned HTTP {}",
            status.as_u16()
        )));
    }

    if raw_bytes.is_empty() {
        return Ok(serde_json::json!({ "ok": true, "status": status.as_u16() }));
    }

    match serde_json::from_slice::<serde_json::Value>(&raw_bytes) {
        Ok(value) => Ok(value),
        Err(_) => {
            let text = String::from_utf8_lossy(&raw_bytes).into_owned();
            Ok(serde_json::json!({
                "ok": true,
                "status": status.as_u16(),
                "text": text,
            }))
        }
    }
}

#[tauri::command]
pub async fn device_keylight_request(
    host: String,
    port: u16,
    path: String,
    method: String,
    scheme: Option<String>,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, IpcError> {
    if path != "/elgato/lights" {
        return Err(IpcError::validation("unsupported Key Light API path"));
    }
    let http_method = match method.trim().to_ascii_uppercase().as_str() {
        "GET" => Method::GET,
        "PUT" => Method::PUT,
        _ => return Err(IpcError::validation("Key Light only supports GET and PUT")),
    };
    execute_lan_request(&host, port, scheme.as_deref(), &path, http_method, body).await
}

#[tauri::command]
pub async fn device_ulanzi_request(
    host: String,
    port: u16,
    path: String,
    method: String,
    scheme: Option<String>,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, IpcError> {
    let http_method = match (path.as_str(), method.trim().to_ascii_uppercase().as_str()) {
        ("/api/stats", "GET") => Method::GET,
        ("/api/notify", "POST") => Method::POST,
        ("/api/stats", _) | ("/api/notify", _) => {
            return Err(IpcError::validation(
                "method does not match allowed Ulanzi endpoint",
            ));
        }
        _ => return Err(IpcError::validation("unsupported Ulanzi API path")),
    };
    execute_lan_request(&host, port, scheme.as_deref(), &path, http_method, body).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn ssrf_host_validation_accepts_only_lan_and_rejects_public_or_metadata() {
        assert!(validate_lan_host("127.0.0.1").is_ok());
        assert!(validate_lan_host("192.168.178.42").is_ok());
        assert!(validate_lan_host("10.0.0.5").is_ok());
        assert!(validate_lan_host("172.16.0.10").is_ok());
        assert!(validate_lan_host("::1").is_ok());
        assert!(validate_lan_host("[::1]").is_ok());
        assert!(validate_lan_host("[fd12:3456:789a::1]").is_ok());
        assert!(validate_lan_host("localhost").is_ok());
        assert!(validate_lan_host("keylight-left.local").is_ok());
        assert!(validate_lan_host("awtrix.local.").is_ok());

        for blocked in [
            "",
            "8.8.8.8",
            "1.1.1.1",
            "169.254.169.254",
            "0.0.0.0",
            "100.64.0.1",
            "224.0.0.1",
            "[::ffff:169.254.169.254]",
            "[::ffff:8.8.8.8]",
            "[fe80::1]",
            "[2001:db8::1]",
            "evil.com",
            "metadata.google.internal",
            "127.0.0.1@evil.com",
            "192.168.1.1/admin",
            "localhost?x=1",
            "bad host.local",
        ] {
            assert!(
                validate_lan_host(blocked).is_err(),
                "host must be rejected: {blocked}"
            );
        }
    }

    #[tokio::test]
    async fn device_commands_reject_disallowed_paths_and_methods() {
        let bad_keylight_path = device_keylight_request(
            "127.0.0.1".into(),
            9123,
            "/elgato/lights/../admin".into(),
            "GET".into(),
            None,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(
            bad_keylight_path.kind,
            crate::error::IpcErrorKind::Validation
        );

        let bad_keylight_method = device_keylight_request(
            "127.0.0.1".into(),
            9123,
            "/elgato/lights".into(),
            "DELETE".into(),
            None,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(
            bad_keylight_method.kind,
            crate::error::IpcErrorKind::Validation
        );

        let bad_ulanzi_path = device_ulanzi_request(
            "127.0.0.1".into(),
            80,
            "/api/power".into(),
            "POST".into(),
            None,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(bad_ulanzi_path.kind, crate::error::IpcErrorKind::Validation);

        let bad_ulanzi_method = device_ulanzi_request(
            "127.0.0.1".into(),
            80,
            "/api/stats".into(),
            "POST".into(),
            None,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(
            bad_ulanzi_method.kind,
            crate::error::IpcErrorKind::Validation
        );

        let bad_scheme = device_keylight_request(
            "127.0.0.1".into(),
            9123,
            "/elgato/lights".into(),
            "GET".into(),
            Some("file".into()),
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(bad_scheme.kind, crate::error::IpcErrorKind::Validation);

        let bad_port = device_keylight_request(
            "127.0.0.1".into(),
            0,
            "/elgato/lights".into(),
            "GET".into(),
            None,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(bad_port.kind, crate::error::IpcErrorKind::Validation);
    }

    async fn spawn_mock_http_server(
        responses: Vec<(&'static str, &'static str, &'static str)>,
    ) -> (u16, tokio::task::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = tokio::spawn(async move {
            let mut requests = Vec::new();
            for (status, content_type, body) in responses {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap();
                requests.push(String::from_utf8_lossy(&buf[..n]).into_owned());
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
                let _ = sock.shutdown().await;
            }
            requests
        });
        (port, handle)
    }

    #[tokio::test]
    async fn device_commands_proxy_valid_loopback_requests_and_reject_redirects() {
        let (port, handle) = spawn_mock_http_server(vec![
            (
                "200 OK",
                "application/json",
                r#"{"numberOfLights":1,"lights":[{"on":1,"brightness":42,"temperature":210}]}"#,
            ),
            ("200 OK", "text/plain", "OK"),
            ("302 Found", "text/plain", ""),
        ])
        .await;

        let kl = device_keylight_request(
            "127.0.0.1".into(),
            port,
            "/elgato/lights".into(),
            "GET".into(),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(kl["lights"][0]["brightness"], 42);

        let ul = device_ulanzi_request(
            "localhost".into(),
            port,
            "/api/notify".into(),
            "POST".into(),
            None,
            Some(serde_json::json!({ "text": "Live!" })),
        )
        .await
        .unwrap();
        assert_eq!(ul["ok"], true);
        assert_eq!(ul["text"], "OK");

        let redirect_err = device_ulanzi_request(
            "127.0.0.1".into(),
            port,
            "/api/stats".into(),
            "GET".into(),
            None,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(redirect_err.kind, crate::error::IpcErrorKind::Validation);

        let captured = handle.await.unwrap();
        assert!(captured[0].starts_with("GET /elgato/lights HTTP/1.1"));
        assert!(captured[1].starts_with("POST /api/notify HTTP/1.1"));
        assert!(captured[2].starts_with("GET /api/stats HTTP/1.1"));
    }

    /// Antwortet auf jede Verbindung mit dem nächsten fertigen Rohtext (Kopfzeilen frei wählbar).
    async fn spawn_raw_http_server(responses: Vec<Vec<u8>>) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            for response in responses {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 4096];
                let _ = sock.read(&mut buf).await;
                // Der Client darf mittendrin abbrechen: Fehler beim Schreiben sind hier erwartet.
                let _ = sock.write_all(&response).await;
                let _ = sock.shutdown().await;
            }
        });
        port
    }

    fn json_with_length(body: &[u8]) -> Vec<u8> {
        let mut out = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        )
        .into_bytes();
        out.extend_from_slice(body);
        out
    }

    fn json_chunked(body: &[u8]) -> Vec<u8> {
        let mut out = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n".to_vec();
        for piece in body.chunks(8 * 1024) {
            out.extend_from_slice(format!("{:x}\r\n", piece.len()).as_bytes());
            out.extend_from_slice(piece);
            out.extend_from_slice(b"\r\n");
        }
        out.extend_from_slice(b"0\r\n\r\n");
        out
    }

    fn padded_json(size: usize) -> Vec<u8> {
        format!(r#"{{"pad":"{}"}}"#, "x".repeat(size)).into_bytes()
    }

    async fn ask(port: u16) -> Result<serde_json::Value, IpcError> {
        device_keylight_request(
            "127.0.0.1".into(),
            port,
            "/elgato/lights".into(),
            "GET".into(),
            None,
            None,
        )
        .await
    }

    #[tokio::test]
    async fn small_device_responses_are_read_with_and_without_content_length() {
        let port = spawn_raw_http_server(vec![
            json_with_length(&padded_json(1024)),
            json_chunked(&padded_json(1024)),
        ])
        .await;
        for _ in 0..2 {
            let value = ask(port).await.unwrap();
            assert_eq!(value["pad"].as_str().map(str::len), Some(1024));
        }
    }

    #[tokio::test]
    async fn oversized_device_responses_are_rejected_with_and_without_content_length() {
        let big = padded_json(128 * 1024);
        let port = spawn_raw_http_server(vec![json_with_length(&big), json_chunked(&big)]).await;
        for _ in 0..2 {
            let error = ask(port).await.unwrap_err();
            assert_eq!(error.kind, crate::error::IpcErrorKind::Validation);
            assert!(error.message.contains("too large"), "{}", error.message);
        }
    }
}
