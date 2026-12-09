//! Handy-Fernsteuerung: reine Logik ohne Netzwerk (Adressprüfung, Kopplungscode, Sitzungen, Ratenbegrenzung,
//! Protokoll). Alles Zeitabhängige bekommt `now` von außen, damit die Tests ohne Warten laufen.

use crate::security::crypto::{random_bytes, sha256_hex};
use crate::security::rate_limit::GuardedRateLimit;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::time::{Duration, Instant};

/// Eigener Portbereich direkt hinter dem Overlay-Gateway (18455 bis 18484), damit Firewall-Regeln planbar bleiben.
pub const PORT_START: u16 = 18485;
pub const PORT_END: u16 = 18494;
pub const COOKIE_NAME: &str = "cactus_remote";
pub const CODE_TTL: Duration = Duration::from_secs(300);
pub const CODE_MAX_ATTEMPTS: u8 = 5;
pub const SESSION_MAX_AGE: Duration = Duration::from_secs(8 * 3600);
pub const SESSION_IDLE: Duration = Duration::from_secs(2 * 3600);
pub const MAX_SESSIONS: usize = 5;
pub const COMMAND_WINDOW: Duration = Duration::from_secs(10);
pub const COMMAND_MAX: usize = 10;
pub const LOG_MAX: usize = 100;
/// Obergrenze für gemerkte Quell-Adressen (Schutz gegen Speicherwachstum).
const LIMIT_TRACK_MAX: usize = 256;

/// Nur private IPv4-Adressen des Heimnetzes (und Tailscale/CGNAT). Nie `0.0.0.0`, nie öffentlich, nie Loopback.
pub fn is_allowed_bind_ip(ip: IpAddr) -> bool {
    let IpAddr::V4(v4) = ip else { return false };
    let o = v4.octets();
    let private =
        o[0] == 10 || (o[0] == 172 && (16..=31).contains(&o[1])) || (o[0] == 192 && o[1] == 168);
    let cgnat = o[0] == 100 && (64..=127).contains(&o[1]);
    (private || cgnat) && !v4.is_unspecified() && !v4.is_loopback()
}

/// Die vom System bevorzugte Heimnetz-Adresse (ein UDP-Socket „verbindet“ nur, es wird nichts gesendet).
pub fn detect_lan_ip() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(v4) if is_allowed_bind_ip(IpAddr::V4(v4)) => Some(v4),
        _ => None,
    }
}

pub fn expected_host(addr: SocketAddr) -> String {
    format!("{}:{}", addr.ip(), addr.port())
}

/// `Host` muss genau Adresse und Port des Listeners sein (schützt vor DNS-Rebinding); fehlend ist nicht erlaubt.
pub fn host_ok(host: Option<&str>, expected: &str) -> bool {
    host == Some(expected)
}

/// Ein `Origin`-Header (Browser, bei POST) muss genau die eigene Seite sein; ohne Header ist es kein Browser-Aufruf.
pub fn origin_ok(origin: Option<&str>, expected: &str) -> bool {
    match origin {
        None => true,
        Some(value) => value == format!("http://{expected}"),
    }
}

/// `Sec-Fetch-Site` (falls der Browser es sendet) darf nur „same-origin“ oder „none“ sein.
pub fn fetch_site_ok(value: Option<&str>) -> bool {
    matches!(value, None | Some("same-origin") | Some("none"))
}

pub fn cookie_token(header: Option<&str>) -> Option<&str> {
    header?.split(';').find_map(|part| {
        let (name, value) = part.trim().split_once('=')?;
        (name == COOKIE_NAME && !value.is_empty() && value.len() <= 128).then_some(value)
    })
}

pub fn new_token() -> String {
    hex::encode(random_bytes::<32>())
}

/// Kopplungscode `ABCD-EFGH` (ohne verwechselbare Zeichen).
pub fn new_code() -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let raw: String = random_bytes::<8>()
        .iter()
        .map(|n| ALPHABET[usize::from(*n) % ALPHABET.len()] as char)
        .collect();
    format!("{}-{}", &raw[..4], &raw[4..])
}

/// Einmaliger Code: 5 Minuten gültig, höchstens 5 Fehlversuche, nur einmal einlösbar.
pub struct PairCode {
    hash: String,
    expires: Instant,
    attempts: u8,
    used: bool,
}

impl PairCode {
    pub fn new(code: &str, now: Instant) -> Self {
        Self {
            hash: sha256_hex(code.to_ascii_uppercase().as_bytes()),
            expires: now + CODE_TTL,
            attempts: 0,
            used: false,
        }
    }
    pub fn redeem(&mut self, code: &str, now: Instant) -> bool {
        if self.used || now >= self.expires || self.attempts >= CODE_MAX_ATTEMPTS {
            return false;
        }
        self.attempts += 1;
        self.used = self.hash == sha256_hex(code.trim().to_ascii_uppercase().as_bytes());
        self.used
    }
    pub fn expires_in(&self, now: Instant) -> Duration {
        self.expires.saturating_duration_since(now)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Permissions {
    pub sound: bool,
    pub clip_marker: bool,
}

pub struct Session {
    pub id: String,
    hash: String,
    created: Instant,
    last_used: Instant,
    pub ip: IpAddr,
    recent: VecDeque<Instant>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: String,
    pub ip: String,
    pub age_secs: u64,
    pub idle_secs: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub at_ms: i64,
    /// pair, pair-failed, pair-locked, action, action-failed, logout, revoked, start, stop
    pub kind: String,
    pub detail: String,
    pub ip: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PairError {
    /// Code falsch, abgelaufen oder verbraucht.
    Invalid,
    /// Diese Quelle ist gesperrt (Restsekunden).
    Locked(u64),
    /// Es sind schon `MAX_SESSIONS` Geräte gekoppelt.
    TooManySessions,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Reject {
    /// Aktion unbekannt oder Ziel ungültig (400).
    Invalid(&'static str),
    /// Aktion bekannt, aber in den Einstellungen nicht freigegeben (403).
    NotAllowed(&'static str),
}

/// Prüft eine Handy-Aktion. Erlaubt sind nur `sound` (mit Sound-ID), `clip` und `marker` (ohne Ziel).
pub fn validate_phone_action(value: &Value, perms: Permissions) -> Result<(), Reject> {
    let action = value["action"]
        .as_str()
        .ok_or(Reject::Invalid("missing action"))?;
    match action {
        "sound" => {
            let target = value["target"]
                .as_str()
                .ok_or(Reject::Invalid("missing sound id"))?;
            let valid = !target.is_empty()
                && target.len() <= 80
                && target
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_');
            if !valid {
                return Err(Reject::Invalid("invalid sound id"));
            }
            if perms.sound {
                Ok(())
            } else {
                Err(Reject::NotAllowed(
                    "sounds are not enabled for the phone remote",
                ))
            }
        }
        "clip" | "marker" => {
            if value.get("target").is_some_and(|t| !t.is_null()) {
                return Err(Reject::Invalid("this action takes no target"));
            }
            if perms.clip_marker {
                Ok(())
            } else {
                Err(Reject::NotAllowed(
                    "clips and markers are not enabled for the phone remote",
                ))
            }
        }
        _ => Err(Reject::Invalid("unknown action")),
    }
}

#[derive(Default)]
pub struct Inner {
    pub addr: Option<SocketAddr>,
    pub perms: Permissions,
    code: Option<PairCode>,
    sessions: Vec<Session>,
    limits: HashMap<IpAddr, GuardedRateLimit>,
    log: VecDeque<LogEntry>,
}

impl Inner {
    pub fn push_log(&mut self, kind: &str, detail: impl Into<String>, ip: Option<IpAddr>) {
        if self.log.len() >= LOG_MAX {
            self.log.pop_front();
        }
        self.log.push_back(LogEntry {
            at_ms: chrono::Utc::now().timestamp_millis(),
            kind: kind.into(),
            detail: detail.into(),
            ip: ip.map(|i| i.to_string()).unwrap_or_default(),
        });
    }
    pub fn log_entries(&self) -> Vec<LogEntry> {
        self.log.iter().rev().cloned().collect()
    }

    pub fn start_code(&mut self, now: Instant) -> (String, Duration) {
        let code = new_code();
        self.code = Some(PairCode::new(&code, now));
        (code, CODE_TTL)
    }
    pub fn code_active(&self, now: Instant) -> bool {
        self.code
            .as_ref()
            .is_some_and(|c| !c.used && c.expires_in(now) > Duration::ZERO)
    }

    fn limiter(&mut self, ip: IpAddr) -> &GuardedRateLimit {
        if !self.limits.contains_key(&ip) && self.limits.len() >= LIMIT_TRACK_MAX {
            // Platz schaffen: nur ungesperrte Einträge verdrängen, nie eine laufende Sperre.
            let victim = self
                .limits
                .iter()
                .find(|(_, l)| l.locked_for().is_none())
                .map(|(k, _)| *k);
            if let Some(key) = victim {
                self.limits.remove(&key);
            }
        }
        self.limits
            .entry(ip)
            .or_insert_with(|| GuardedRateLimit::scoped("remote-control: Kopplungscode"))
    }

    /// Code einlösen und eine Sitzung anlegen. Liefert das Klartext-Token für das Cookie (nur der Hash wird gemerkt).
    pub fn pair(&mut self, ip: IpAddr, code: &str, now: Instant) -> Result<String, PairError> {
        if let Some(wait) = self.limiter(ip).locked_for() {
            return Err(PairError::Locked(wait.as_secs().max(1)));
        }
        self.expire_sessions(now);
        if self.sessions.len() >= MAX_SESSIONS {
            // Vor dem Einlösen prüfen: ein gültiger Code geht dabei nicht verloren.
            return Err(PairError::TooManySessions);
        }
        let ok = self.code.as_mut().is_some_and(|c| c.redeem(code, now));
        if !ok {
            self.limiter(ip).record_failure();
            return Err(PairError::Invalid);
        }
        self.limiter(ip).record_success();
        self.code = None;
        let token = new_token();
        let hash = sha256_hex(token.as_bytes());
        self.sessions.push(Session {
            id: hash[..8].to_string(),
            hash,
            created: now,
            last_used: now,
            ip,
            recent: VecDeque::new(),
        });
        Ok(token)
    }

    fn expire_sessions(&mut self, now: Instant) {
        self.sessions.retain(|s| {
            now.saturating_duration_since(s.created) < SESSION_MAX_AGE
                && now.saturating_duration_since(s.last_used) < SESSION_IDLE
        });
    }

    /// Gültige Sitzung zum Cookie-Token (aktualisiert die letzte Nutzung); liefert die Sitzungs-ID.
    pub fn authenticate(&mut self, token: &str, now: Instant) -> Option<String> {
        self.expire_sessions(now);
        let hash = sha256_hex(token.as_bytes());
        let session = self.sessions.iter_mut().find(|s| s.hash == hash)?;
        session.last_used = now;
        Some(session.id.clone())
    }

    /// Befehlsrate je Sitzung: höchstens `COMMAND_MAX` im Fenster `COMMAND_WINDOW`.
    pub fn allow_command(&mut self, session_id: &str, now: Instant) -> bool {
        let Some(session) = self.sessions.iter_mut().find(|s| s.id == session_id) else {
            return false;
        };
        while session
            .recent
            .front()
            .is_some_and(|t| now.saturating_duration_since(*t) >= COMMAND_WINDOW)
        {
            session.recent.pop_front();
        }
        if session.recent.len() >= COMMAND_MAX {
            return false;
        }
        session.recent.push_back(now);
        true
    }

    pub fn sessions(&mut self, now: Instant) -> Vec<SessionInfo> {
        self.expire_sessions(now);
        self.sessions
            .iter()
            .map(|s| SessionInfo {
                id: s.id.clone(),
                ip: s.ip.to_string(),
                age_secs: now.saturating_duration_since(s.created).as_secs(),
                idle_secs: now.saturating_duration_since(s.last_used).as_secs(),
            })
            .collect()
    }
    pub fn session_count(&self) -> usize {
        self.sessions.len()
    }

    /// Eine Sitzung beenden (`Some(id)`) oder alle (`None`); liefert, wie viele entfernt wurden.
    pub fn revoke(&mut self, id: Option<&str>) -> usize {
        let before = self.sessions.len();
        match id {
            Some(id) => self.sessions.retain(|s| s.id != id),
            None => self.sessions.clear(),
        }
        before - self.sessions.len()
    }
    pub fn revoke_by_token(&mut self, token: &str) -> bool {
        let hash = sha256_hex(token.as_bytes());
        let before = self.sessions.len();
        self.sessions.retain(|s| s.hash != hash);
        before != self.sessions.len()
    }

    /// Alles zurücksetzen, wenn die Fernsteuerung ausgeschaltet wird.
    pub fn reset_for_stop(&mut self) {
        self.sessions.clear();
        self.code = None;
        self.limits.clear();
        self.addr = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn nur_private_ipv4_adressen_sind_erlaubt() {
        for ok in [
            "192.168.1.20",
            "10.0.0.5",
            "172.16.0.1",
            "172.31.255.1",
            "100.64.0.9",
            "100.127.1.1",
        ] {
            assert!(is_allowed_bind_ip(ip(ok)), "{ok}");
        }
        for bad in [
            "0.0.0.0",
            "127.0.0.1",
            "8.8.8.8",
            "172.32.0.1",
            "172.15.0.1",
            "100.63.0.1",
            "100.128.0.1",
            "169.254.1.1",
            "::1",
            "::",
            "fd00::1",
            "192.169.0.1",
        ] {
            assert!(!is_allowed_bind_ip(ip(bad)), "{bad}");
        }
    }

    #[test]
    fn host_origin_und_fetch_site_sind_streng() {
        let expected = "192.168.1.20:18485";
        assert!(host_ok(Some(expected), expected));
        assert!(!host_ok(None, expected));
        assert!(!host_ok(Some("evil.example:18485"), expected));
        assert!(!host_ok(Some("192.168.1.20"), expected));
        assert!(!host_ok(Some("localhost:18485"), expected));
        assert!(origin_ok(None, expected));
        assert!(origin_ok(Some("http://192.168.1.20:18485"), expected));
        assert!(!origin_ok(Some("http://evil.example"), expected));
        assert!(!origin_ok(Some("null"), expected));
        assert!(
            fetch_site_ok(None)
                && fetch_site_ok(Some("same-origin"))
                && fetch_site_ok(Some("none"))
        );
        assert!(!fetch_site_ok(Some("cross-site")) && !fetch_site_ok(Some("same-site")));
    }

    #[test]
    fn cookie_wird_nur_unter_dem_richtigen_namen_gelesen() {
        assert_eq!(
            cookie_token(Some("a=1; cactus_remote=abc123; b=2")),
            Some("abc123")
        );
        assert_eq!(cookie_token(Some("other=abc")), None);
        assert_eq!(cookie_token(Some("cactus_remote=")), None);
        assert_eq!(cookie_token(None), None);
        assert_eq!(
            cookie_token(Some(&format!("cactus_remote={}", "x".repeat(200)))),
            None
        );
    }

    #[test]
    fn code_ist_einmalig_laeuft_ab_und_sperrt_nach_fuenf_fehlversuchen() {
        let now = Instant::now();
        let mut code = PairCode::new("ABCD-EFGH", now);
        assert!(!code.redeem("wrong", now));
        assert!(code.redeem("abcd-efgh", now)); // Groß-/Kleinschreibung egal
        assert!(!code.redeem("ABCD-EFGH", now)); // verbraucht
        let mut code = PairCode::new("ABCD-EFGH", now);
        assert!(!code.redeem("ABCD-EFGH", now + CODE_TTL));
        let mut code = PairCode::new("ABCD-EFGH", now);
        for _ in 0..5 {
            assert!(!code.redeem("wrong", now));
        }
        assert!(!code.redeem("ABCD-EFGH", now));
    }

    #[test]
    fn neue_codes_und_tokens_haben_die_erwartete_form() {
        let code = new_code();
        assert_eq!(code.len(), 9);
        assert_eq!(&code[4..5], "-");
        assert!(code
            .bytes()
            .all(|c| c == b'-' || c.is_ascii_uppercase() || c.is_ascii_digit()));
        let token = new_token();
        assert_eq!(token.len(), 64);
        assert_ne!(token, new_token());
    }

    #[test]
    fn kopplung_sitzung_ablauf_und_widerruf() {
        let now = Instant::now();
        let mut inner = Inner::default();
        let (code, _) = inner.start_code(now);
        assert!(inner.code_active(now));
        let token = inner.pair(ip("192.168.1.50"), &code, now).unwrap();
        assert!(!inner.code_active(now), "Code ist verbraucht");
        assert_eq!(
            inner.pair(ip("192.168.1.50"), &code, now),
            Err(PairError::Invalid)
        );
        let id = inner.authenticate(&token, now).unwrap();
        assert_eq!(inner.authenticate("falsch", now), None);
        assert_eq!(inner.sessions(now).len(), 1);
        // Leerlauf: nach 2 Stunden ohne Nutzung ungültig
        assert_eq!(
            inner.authenticate(&token, now + SESSION_IDLE + Duration::from_secs(1)),
            None
        );
        assert_eq!(inner.session_count(), 0);
        // Höchstalter auch bei dauernder Nutzung
        let (code, _) = inner.start_code(now);
        let token = inner.pair(ip("192.168.1.50"), &code, now).unwrap();
        let mut t = now;
        for _ in 0..8 {
            t += Duration::from_secs(3600);
            let _ = inner.authenticate(&token, t);
        }
        assert_eq!(
            inner.authenticate(&token, now + SESSION_MAX_AGE + Duration::from_secs(1)),
            None
        );
        // Widerruf
        let (code, _) = inner.start_code(now);
        let token = inner.pair(ip("192.168.1.50"), &code, now).unwrap();
        let id2 = inner.authenticate(&token, now).unwrap();
        assert_ne!(id, id2);
        assert_eq!(inner.revoke(Some(&id2)), 1);
        assert_eq!(inner.authenticate(&token, now), None);
    }

    #[test]
    fn falsche_codes_sperren_nur_die_quelle_und_nur_zeitweise() {
        let now = Instant::now();
        let mut inner = Inner::default();
        inner.start_code(now);
        let attacker = ip("192.168.1.66");
        for _ in 0..5 {
            assert_eq!(inner.pair(attacker, "WRONG", now), Err(PairError::Invalid));
        }
        assert!(matches!(
            inner.pair(attacker, "WRONG", now),
            Err(PairError::Locked(_))
        ));
        // eine andere Quelle wird nicht gesperrt (der Code selbst ist nach 5 Fehlversuchen allerdings verbraucht)
        assert_eq!(
            inner.pair(ip("192.168.1.67"), "WRONG", now),
            Err(PairError::Invalid)
        );
    }

    #[test]
    fn hoechstens_fuenf_geraete() {
        let now = Instant::now();
        let mut inner = Inner::default();
        for i in 0..MAX_SESSIONS {
            let (code, _) = inner.start_code(now);
            inner
                .pair(ip("192.168.1.50"), &code, now)
                .unwrap_or_else(|e| panic!("{i}: {e:?}"));
        }
        let (code, _) = inner.start_code(now);
        assert_eq!(
            inner.pair(ip("192.168.1.50"), &code, now),
            Err(PairError::TooManySessions)
        );
        assert_eq!(inner.revoke(None), MAX_SESSIONS);
    }

    #[test]
    fn befehlsrate_je_sitzung() {
        let now = Instant::now();
        let mut inner = Inner::default();
        let (code, _) = inner.start_code(now);
        let token = inner.pair(ip("192.168.1.50"), &code, now).unwrap();
        let id = inner.authenticate(&token, now).unwrap();
        for _ in 0..COMMAND_MAX {
            assert!(inner.allow_command(&id, now));
        }
        assert!(!inner.allow_command(&id, now));
        assert!(inner.allow_command(&id, now + COMMAND_WINDOW));
        assert!(!inner.allow_command("unbekannt", now));
    }

    #[test]
    fn handy_aktionen_sind_auf_sound_clip_marker_begrenzt() {
        let all = Permissions {
            sound: true,
            clip_marker: true,
        };
        let none = Permissions::default();
        assert!(
            validate_phone_action(&json!({"action":"sound","target":"abc-123_x"}), all).is_ok()
        );
        assert!(validate_phone_action(&json!({"action":"clip"}), all).is_ok());
        assert!(validate_phone_action(&json!({"action":"marker"}), all).is_ok());
        for bad in [
            json!({"action":"scene","target":"Intro"}),
            json!({"action":"action","target":"0f8fad5b"}),
            json!({"action":"shoutout","target":"x"}),
            json!({"action":"exec"}),
            json!({"action":"sound"}),
            json!({"action":"sound","target":"../x"}),
            json!({"action":"sound","target":"a b"}),
            json!({"action":"sound","target":"x".repeat(81)}),
            json!({"action":"clip","target":"text"}),
            json!({"action":"marker","target":"text"}),
            json!({}),
        ] {
            assert!(
                matches!(validate_phone_action(&bad, all), Err(Reject::Invalid(_))),
                "{bad}"
            );
        }
        assert!(matches!(
            validate_phone_action(&json!({"action":"sound","target":"id"}), none),
            Err(Reject::NotAllowed(_))
        ));
        assert!(matches!(
            validate_phone_action(&json!({"action":"clip"}), none),
            Err(Reject::NotAllowed(_))
        ));
        let only_sound = Permissions {
            sound: true,
            clip_marker: false,
        };
        assert!(
            validate_phone_action(&json!({"action":"sound","target":"id"}), only_sound).is_ok()
        );
        assert!(matches!(
            validate_phone_action(&json!({"action":"marker"}), only_sound),
            Err(Reject::NotAllowed(_))
        ));
    }

    #[test]
    fn protokoll_ist_begrenzt_und_neueste_zuerst() {
        let mut inner = Inner::default();
        for i in 0..(LOG_MAX + 20) {
            inner.push_log("action", format!("n{i}"), None);
        }
        let entries = inner.log_entries();
        assert_eq!(entries.len(), LOG_MAX);
        assert_eq!(entries[0].detail, format!("n{}", LOG_MAX + 19));
    }
}
