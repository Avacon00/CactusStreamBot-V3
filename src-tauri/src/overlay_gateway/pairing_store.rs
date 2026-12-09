//! Dauerhafte Overlay-Pairings (16.11.2026).
//!
//! Vorher lagen Pairings nur im Speicher und die Instanz-ID wurde bei jedem
//! Start neu gewürfelt: Nach JEDEM App-Neustart waren alle OBS-URLs (Musik,
//! Alerts, …) ungültig und mussten neu gekoppelt und in OBS eingetragen werden.
//! Für einen Livebetrieb ist das untragbar.
//!
//! Jetzt stehen Instanz-ID und Pairings in `overlay-pairings.json` im
//! App-Config-Verzeichnis (neben `cactus.db`):
//! - Gespeichert wird NUR der sha256-hex des Tokens (wie im Speicher) — der
//!   Klartext existiert weiterhin nur im Rückgabewert von `gateway_pair` und in
//!   der Overlay-URL. Wer die Datei liest, kann damit keine URL bauen.
//! - Capabilities werden beim Laden aus der AKTUELLEN Routen-Matrix abgeleitet,
//!   nie aus der Datei — eine geänderte Matrix wirkt so auch auf alte Pairings.
//! - Unbekannte Routen und kaputte Einträge werden beim Laden verworfen.
//! - Geschrieben wird atomar (temporäre Datei + rename).
//!
//! Eigene Datei statt SQLite-Migration: Der Gateway startet in `setup()`, bevor
//! plugin-sql die Migrationen ausführt (das passiert erst beim ersten
//! Datenbankzugriff des Frontends) — eine neue Tabelle gäbe es dann noch nicht.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};

use super::{gateway, lock_or_recover, routes, TokenEntry};

pub const STORE_FILE: &str = "overlay-pairings.json";
const STORE_VERSION: u32 = 1;

static STORE_PATH: OnceLock<PathBuf> = OnceLock::new();
static INSTANCE_ID: OnceLock<String> = OnceLock::new();
/// Serialisiert Schreibvorgänge: der zuletzt geschriebene Stand ist immer der
/// zuletzt aufgenommene.
static SAVE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct StoredPairing {
    token_hash: String,
    overlay_id: String,
    route: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoreFile {
    version: u32,
    instance_id: String,
    pairings: Vec<StoredPairing>,
}

fn valid_hash(value: &str) -> bool {
    value.len() == 64 && value.chars().all(|c| c.is_ascii_hexdigit())
}

fn valid_overlay_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn entry_for(route: &str, overlay_id: &str) -> TokenEntry {
    TokenEntry {
        overlay_id: overlay_id.to_string(),
        route: route.to_string(),
        capabilities: routes::capabilities(route)
            .iter()
            .map(|s| s.to_string())
            .collect(),
    }
}

/// Liest die Datei und füllt `tokens`. Rückgabe: gespeicherte Instanz-ID
/// (None = keine/kaputte Datei) und Anzahl übernommener Pairings.
fn load_into(path: &Path, tokens: &mut HashMap<String, TokenEntry>) -> (Option<String>, usize) {
    let raw = match std::fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return (None, 0),
        Err(err) => {
            tracing::warn!(error = %err, "overlay_gateway: Pairing-Datei nicht lesbar — starte ohne Pairings");
            return (None, 0);
        }
    };
    let file: StoreFile = match serde_json::from_str(&raw) {
        Ok(file) => file,
        Err(err) => {
            tracing::warn!(error = %err, "overlay_gateway: Pairing-Datei beschädigt — starte ohne Pairings");
            return (None, 0);
        }
    };
    let mut loaded = 0;
    for pairing in file.pairings {
        if !valid_hash(&pairing.token_hash)
            || !valid_overlay_id(&pairing.overlay_id)
            || !routes::is_known_route(&pairing.route)
            || tokens.len() >= super::MAX_PAIRINGS
        {
            continue;
        }
        tokens.insert(
            pairing.token_hash.to_ascii_lowercase(),
            entry_for(&pairing.route, &pairing.overlay_id),
        );
        loaded += 1;
    }
    let instance = Some(file.instance_id).filter(|id| valid_overlay_id(id));
    (instance, loaded)
}

/// Schreibt die Datei nur für den Nutzer lesbar (unix: 0600); sie enthält die Hashes aller Overlay-Tokens.
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(bytes)
}

/// Schreibt den Stand atomar (tmp + rename).
fn write_to(
    path: &Path,
    instance_id: &str,
    tokens: &HashMap<String, TokenEntry>,
) -> std::io::Result<()> {
    let mut pairings: Vec<StoredPairing> = tokens
        .iter()
        .map(|(hash, entry)| StoredPairing {
            token_hash: hash.clone(),
            overlay_id: entry.overlay_id.clone(),
            route: entry.route.clone(),
        })
        .collect();
    // Deterministische Datei (diff-freundlich, testbar).
    pairings.sort_by(|a, b| a.route.cmp(&b.route).then(a.overlay_id.cmp(&b.overlay_id)));
    let file = StoreFile {
        version: STORE_VERSION,
        instance_id: instance_id.to_string(),
        pairings,
    };
    let json = serde_json::to_vec_pretty(&file).map_err(std::io::Error::other)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    write_private(&tmp, &json)?;
    std::fs::rename(&tmp, path)
}

/// Einmalig in `setup()` VOR dem Gateway-Start: lädt Instanz-ID und Pairings.
pub fn init(config_dir: &Path) {
    let path = config_dir.join(STORE_FILE);
    let (stored_id, loaded) = {
        let mut tokens = lock_or_recover(&gateway().tokens);
        load_into(&path, &mut tokens)
    };
    let fresh = stored_id.is_none();
    let id = stored_id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let _ = INSTANCE_ID.set(id);
    let _ = STORE_PATH.set(path);
    tracing::info!(loaded, "overlay_gateway: gespeicherte Pairings geladen");
    if fresh {
        // Neue Instanz-ID sofort festschreiben, sonst gälte beim nächsten
        // Start wieder eine andere und alle URLs wirkten „veraltet".
        persist();
    }
}

/// Instanz-ID dieses Token-Speichers — über Neustarts stabil, sobald `init`
/// lief (ohne `init`, z. B. in Tests: zufällig je Prozess).
pub fn instance_id() -> String {
    INSTANCE_ID
        .get_or_init(|| uuid::Uuid::new_v4().to_string())
        .clone()
}

/// Aktuellen Stand speichern (nach Koppeln/Entkoppeln). Fehler werden geloggt:
/// das Pairing wirkt bis zum Neustart trotzdem, und die UI erkennt danach
/// ehrlich, dass es fehlt.
pub fn persist() {
    let Some(path) = STORE_PATH.get() else {
        return; // ohne init (Tests) keine Datei
    };
    let _guard = lock_or_recover(&SAVE_LOCK);
    let snapshot = lock_or_recover(&gateway().tokens).clone();
    if let Err(err) = write_to(path, &instance_id(), &snapshot) {
        tracing::warn!(error = %err, "overlay_gateway: Pairings konnten nicht gespeichert werden");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "cactus-pairing-store-{name}-{}",
            uuid::Uuid::new_v4()
        ));
        dir.join(STORE_FILE)
    }

    fn hash(seed: char) -> String {
        std::iter::repeat_n(seed, 64).collect()
    }

    #[test]
    fn roundtrip_restores_pairings_with_current_capabilities() {
        let path = temp_path("roundtrip");
        let mut tokens = HashMap::new();
        tokens.insert(hash('a'), entry_for("music", "ov-music"));
        tokens.insert(hash('b'), entry_for("alerts", "ov-alerts"));
        write_to(&path, "instance-1", &tokens).unwrap();

        let mut restored = HashMap::new();
        let (instance, loaded) = load_into(&path, &mut restored);
        assert_eq!(instance.as_deref(), Some("instance-1"));
        assert_eq!(loaded, 2);
        let music = &restored[&hash('a')];
        assert_eq!(music.route, "music");
        assert_eq!(music.overlay_id, "ov-music");
        assert_eq!(music.capabilities, vec!["read-state", "control", "audio"]);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn deck_token_survives_restart_with_only_deck_capability() {
        let path = temp_path("deck");
        let mut tokens = HashMap::new();
        tokens.insert(hash('d'), entry_for("deck", "stream-deck"));
        write_to(&path, "instance-deck", &tokens).unwrap();
        let mut restored = HashMap::new();
        assert_eq!(
            load_into(&path, &mut restored),
            (Some("instance-deck".into()), 1)
        );
        assert_eq!(restored[&hash('d')].capabilities, vec!["deck-action"]);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn file_contains_only_hashes_never_plaintext_tokens() {
        let path = temp_path("hash-only");
        let plaintext = "f".repeat(64);
        let mut tokens = HashMap::new();
        tokens.insert(
            crate::security::crypto::sha256_hex(plaintext.as_bytes()),
            entry_for("alerts", "ov-alerts"),
        );
        write_to(&path, "instance-1", &tokens).unwrap();
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(!raw.contains(&plaintext));
        assert!(raw.contains(&crate::security::crypto::sha256_hex(plaintext.as_bytes())));
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn missing_file_is_a_fresh_start() {
        let path = temp_path("missing");
        let mut tokens = HashMap::new();
        assert_eq!(load_into(&path, &mut tokens), (None, 0));
        assert!(tokens.is_empty());
    }

    #[test]
    fn corrupt_file_is_ignored_not_fatal() {
        let path = temp_path("corrupt");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "{ not json").unwrap();
        let mut tokens = HashMap::new();
        assert_eq!(load_into(&path, &mut tokens), (None, 0));
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn invalid_entries_and_unknown_routes_are_dropped() {
        let path = temp_path("invalid");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let file = serde_json::json!({
            "version": 1,
            "instanceId": "instance-1",
            "pairings": [
                { "tokenHash": hash('a'), "overlayId": "ov-1", "route": "alerts" },
                { "tokenHash": "short", "overlayId": "ov-2", "route": "alerts" },
                { "tokenHash": hash('c'), "overlayId": "ov-3", "route": "no-such-route" },
                { "tokenHash": hash('d'), "overlayId": "bad id!", "route": "alerts" }
            ]
        });
        std::fs::write(&path, file.to_string()).unwrap();
        let mut tokens = HashMap::new();
        let (_, loaded) = load_into(&path, &mut tokens);
        assert_eq!(loaded, 1);
        assert!(tokens.contains_key(&hash('a')));
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn atomic_write_leaves_no_temp_file() {
        let path = temp_path("atomic");
        write_to(&path, "instance-1", &HashMap::new()).unwrap();
        assert!(path.exists());
        assert!(!path.with_extension("json.tmp").exists());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
