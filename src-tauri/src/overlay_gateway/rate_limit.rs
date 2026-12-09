//! Brute-Force-Schutz am Overlay-Gateway (Befund 13.11., V2-Abgleich
//! rebuild/10:59 — dort 10 Fehlversuche/60 s).
//!
//! Übernahme des Vault-Musters (`security/rate_limit.rs`): nach
//! `MAX_FAILED_ATTEMPTS` Fehlversuchen Sperre für `LOCKOUT`, Erfolg setzt
//! zurück. Bewusst DIESELBE Schwelle/Dauer wie der Vault statt einer zweiten
//! Erfindung — die V2-Zahlen sind [DOKU], das Projekt hat sich auf 5/30 s
//! festgelegt und beide Sperren teilen sich jetzt eine Implementierung.
//!
//! Warum eine Sperre am localhost-Gateway trotzdem sinnvoll ist:
//! - Das Gateway bindet nur 127.0.0.1, aber JEDER lokale Prozess darf es
//!   erreichen — ein fremdes Programm oder ein fehlkonfigurierter Client
//!   kann Token raten. 256-bit-Zufallswerte machen Treffer unwahrscheinlich,
//!   die Sperre begrenzt zusätzlich die Rate (DoS über Auth-Versuche) und
//!   macht fehlerhafte Clients sichtbar (429 statt endloser 401-Schleife).
//! - Legitime Overlays werden nicht ausgesperrt: gezählt wird je
//!   (Quell-IP, Token-Hash). Ein gültiges Token hat einen eigenen Zähler und
//!   wird durch Fremdversuche mit anderen/falschen Token nie berührt; ein
//!   erfolgreiches Polling setzt den eigenen Zähler zurück. Die OBS-Overlays
//!   pollen mit Backoff (1s→15s) und werten 429 wie jeden Fehler aus —
//!   sichtbare Meldung, kein stiller Erfolg.
//!
//! Zähleinheit (Entscheidung): Quell-IP allein würde alle lokalen Clients
//! (App-WebView, OBS, Remote-Browser) in EINEN Topf werfen — ein einziger
//! kaputter Client sperrte dann die legitimen Overlays aus. Token-Hash allein
//! wäre wirkungslos gegen Raten (jeder Versuch nutzt einen neuen Hash). Die
//! Kombination trifft genau den Angreifer: viele Fehlversuche von derselben
//! Quelle mit demselben geratenen Token. Ein Angreifer, der pro Versuch das
//! Token wechselt, umgeht die Sperre — bei 256 bit Entropie ist das aber kein
//! realistischer Pfad zum Treffer, und die IP-seitige Obergrenze unten fängt
//! die Masse ab.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::overlay_gateway::lock_or_recover;
use crate::security::rate_limit::{GuardedRateLimit, LOCKOUT};

/// Schlüssel: (Quell-IP, sha256-hex des präsentierten Tokens). Fehlendes
/// Token zählt unter einem festen Platzhalter — auch „gar kein Token" ist
/// ein Fehlversuch, sonst wäre die Sperre durch Weglassen umgehbar.
type Key = (IpAddr, String);

/// Obergrenze für die Quellen-Tabelle (Muster `MAX_PAIRINGS`): ehrliche
/// Begrenzung statt unbegrenztem Speicherwachstum durch wechselnde IPs.
/// Beim Überlauf werden zuerst abgelaufene Einträge entfernt; reicht das
/// nicht, wird der älteste Eintrag verdrängt (ein Angreifer kann so keine
/// Dauersperre gegen eine fremde Quelle erzwingen, weil verdrängte Einträge
/// einfach neu zählen).
const MAX_TRACKED_SOURCES: usize = 1024;

/// Platzhalter für Anfragen ohne Token (Query und Header leer).
const NO_TOKEN: &str = "<missing>";

#[derive(Default)]
struct Sources {
    entries: HashMap<Key, Entry>,
}

struct Entry {
    rate: GuardedRateLimit,
    last_seen: Instant,
}

static SOURCES: OnceLock<Mutex<Sources>> = OnceLock::new();

fn sources() -> &'static Mutex<Sources> {
    SOURCES.get_or_init(|| Mutex::new(Sources::default()))
}

/// Vor jeder Auth-Prüfung: läuft für diese Quelle+Token eine Sperre?
/// Rückgabe = Restdauer (für `Retry-After`).
pub fn locked_for(ip: IpAddr, token_hash: &str) -> Option<Duration> {
    let mut map = lock_or_recover(sources());
    let entry = map.entries.get_mut(&(ip, token_hash.to_string()))?;
    entry.last_seen = Instant::now();
    entry.rate.locked_for()
}

/// Fehlversuch verbuchen (nach abgeschlossener Auth-Prüfung, damit ein
/// Request mit mehreren Schreib-Capabilities nicht mehrfach zählt).
pub fn record_failure(ip: IpAddr, token_hash: &str) {
    let mut map = lock_or_recover(sources());
    evict_if_full(&mut map);
    let entry = map
        .entries
        .entry((ip, token_hash.to_string()))
        .or_insert_with(|| Entry {
            rate: GuardedRateLimit::scoped("overlay-gateway: Token-Fehlversuche"),
            last_seen: Instant::now(),
        });
    entry.last_seen = Instant::now();
    entry.rate.record_failure();
}

/// Erfolg setzt Zähler UND Sperre dieser Quelle+Token zurück.
pub fn record_success(ip: IpAddr, token_hash: &str) {
    let mut map = lock_or_recover(sources());
    if let Some(entry) = map.entries.get_mut(&(ip, token_hash.to_string())) {
        entry.last_seen = Instant::now();
        entry.rate.record_success();
    }
}

/// Nur für Tests: Sperre dieser Quelle+Token ablaufen lassen (echte Zeitlogik).
#[cfg(test)]
pub fn expire_for_test(ip: IpAddr, token_hash: &str) {
    let mut map = lock_or_recover(sources());
    if let Some(entry) = map.entries.get_mut(&(ip, token_hash.to_string())) {
        entry.rate.expire_for_test();
    }
}

/// Token-Hash für die Zähleinheit — identisch zur Auth-Map (sha256-hex),
/// Klartext-Token verlassen diese Funktion nie Richtung Log/Antwort.
pub fn token_key(raw: Option<&str>) -> String {
    match raw {
        Some(token) => crate::security::crypto::sha256_hex(token.as_bytes()),
        None => NO_TOKEN.to_string(),
    }
}

fn evict_if_full(map: &mut Sources) {
    if map.entries.len() < MAX_TRACKED_SOURCES {
        return;
    }
    // Abgelaufene Sperren UND lange unbenutzte Einträge zuerst entfernen.
    let now = Instant::now();
    map.entries.retain(|_, entry| {
        entry.rate.locked_for().is_some() || now.duration_since(entry.last_seen) < LOCKOUT * 2
    });
    if map.entries.len() < MAX_TRACKED_SOURCES {
        return;
    }
    // Härtester Fall: alles frisch — den ältesten Eintrag verdrängen.
    if let Some(oldest) = map
        .entries
        .iter()
        .min_by_key(|(_, entry)| entry.last_seen)
        .map(|(key, _)| key.clone())
    {
        map.entries.remove(&oldest);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::rate_limit::MAX_FAILED_ATTEMPTS;
    use std::net::Ipv4Addr;

    fn ip(last: u8) -> IpAddr {
        IpAddr::V4(Ipv4Addr::new(127, 0, 0, last))
    }

    #[test]
    fn schwelle_sperrt_nach_fuenf_fehlversuchen() {
        let source = ip(10);
        let hash = token_key(Some("rate-test-token-a"));
        for _ in 0..MAX_FAILED_ATTEMPTS - 1 {
            record_failure(source, &hash);
            assert!(locked_for(source, &hash).is_none());
        }
        record_failure(source, &hash);
        let remaining = locked_for(source, &hash).expect("Schwelle muss sperren");
        assert!(remaining <= LOCKOUT && remaining > Duration::ZERO);
    }

    #[test]
    fn erfolg_setzt_zaehler_zurueck() {
        let source = ip(11);
        let hash = token_key(Some("rate-test-token-b"));
        for _ in 0..MAX_FAILED_ATTEMPTS - 1 {
            record_failure(source, &hash);
        }
        record_success(source, &hash);
        // Nach dem Reset müssen wieder volle MAX_FAILED_ATTEMPTS nötig sein.
        for _ in 0..MAX_FAILED_ATTEMPTS - 1 {
            record_failure(source, &hash);
            assert!(locked_for(source, &hash).is_none());
        }
        record_failure(source, &hash);
        assert!(locked_for(source, &hash).is_some());
    }

    #[test]
    fn fremdversuche_sperren_gueltiges_token_nicht_aus() {
        let source = ip(12);
        let victim = token_key(Some("rate-test-victim"));
        let attacker = token_key(Some("rate-test-attacker"));
        // Angreifer rät mit eigenem (falschem) Token bis zur Sperre.
        for _ in 0..MAX_FAILED_ATTEMPTS {
            record_failure(source, &attacker);
        }
        assert!(locked_for(source, &attacker).is_some());
        // Das gültige Token derselben Quelle bleibt frei — eigener Zähler.
        assert!(
            locked_for(source, &victim).is_none(),
            "Fremdversuche dürfen ein gültiges Token nicht aussperren"
        );
        record_success(source, &victim);
        assert!(locked_for(source, &victim).is_none());
    }

    #[test]
    fn andere_quelle_bleibt_frei() {
        let hash = token_key(Some("rate-test-token-c"));
        for _ in 0..MAX_FAILED_ATTEMPTS {
            record_failure(ip(13), &hash);
        }
        assert!(locked_for(ip(13), &hash).is_some());
        assert!(
            locked_for(ip(14), &hash).is_none(),
            "eine andere Quelle darf nicht mitgesperrt werden"
        );
    }

    #[test]
    fn fehlendes_token_zaehlt_eigenen_topf() {
        let source = ip(15);
        let missing = token_key(None);
        for _ in 0..MAX_FAILED_ATTEMPTS {
            record_failure(source, &missing);
        }
        assert!(locked_for(source, &missing).is_some());
        // Ein echtes Token derselben Quelle ist davon unberührt.
        assert!(locked_for(source, &token_key(Some("rate-test-token-d"))).is_none());
    }

    #[test]
    fn ablauf_gibt_quelle_wieder_frei() {
        let source = ip(16);
        let hash = token_key(Some("rate-test-token-e"));
        for _ in 0..MAX_FAILED_ATTEMPTS {
            record_failure(source, &hash);
        }
        assert!(locked_for(source, &hash).is_some());
        // Echten Zeitablauf prüfen: Ablauf in die Vergangenheit setzen (kein Sleep).
        expire_for_test(source, &hash);
        assert!(locked_for(source, &hash).is_none());
    }

    #[test]
    fn quellen_tabelle_bleibt_begrenzt() {
        // Die Kapazitätsprobe füllt eine eigene Tabelle. Sie darf keine Zähler
        // aus den parallel laufenden Gateway-Autorisierungstests verdrängen.
        let mut map = Sources::default();
        let hash = token_key(Some("rate-test-token-f"));
        for i in 0..MAX_TRACKED_SOURCES + 50 {
            let source = IpAddr::V4(Ipv4Addr::new(10, (i / 250) as u8, (i % 250) as u8, 1));
            evict_if_full(&mut map);
            map.entries.insert(
                (source, hash.clone()),
                Entry {
                    rate: GuardedRateLimit::default(),
                    last_seen: Instant::now(),
                },
            );
            assert!(map.entries.len() <= MAX_TRACKED_SOURCES);
        }
        assert_eq!(map.entries.len(), MAX_TRACKED_SOURCES);
    }
}
