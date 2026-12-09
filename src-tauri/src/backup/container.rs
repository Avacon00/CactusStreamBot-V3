//! Backup-Container-Format (§20, CONVENTIONS §4.6).
//!
//! Dateilayout: `{ "content": <BackupContent als JSON-Value>, "sha256": "<hex>",
//! "origin"?: { "alg": "hmac-sha256", "keyId": "<hex>", "mac": "<hex>" } }`.
//! Der Checksumme liegt `serde_json::to_vec(&content_value)` zugrunde — dieselbe
//! Value-Serialisierung wird beim Verifizieren erneut gehasht (deterministisch
//! in beide Richtungen, keine Re-Serialisierungs-Falle).
//!
//! Herkunft (Befund 13.11.): Die Selbst-SHA256 allein beweist nur Integrität,
//! nicht Herkunft — eine fremde Datei mit passender Prüfsumme wurde akzeptiert.
//! `origin` bindet den Container an einen Installationsschlüssel (HMAC-SHA256
//! über dieselben Content-Bytes). Der Schlüssel liegt in `secret_meta` unter
//! einem UNregistrierten Key (die Backup-Tabellen enthalten secret_meta nicht,
//! er reist also nie mit). Altbackups ohne `origin` bleiben importierbar, das
//! Ergebnis sagt aber ehrlich „Herkunft ungeprüft".
//!
//! Medien-Manifest (Befund 13.11., Review R08): `content.media` listet die
//! Sound-/Mediendateien mit Pfad + SHA-256. Die Dateien selbst reisen NICHT
//! mit (kein Medientransport) — der Import prüft Existenz + Prüfsumme und
//! meldet fehlende/geänderte Dateien sichtbar im RestoreReport.
//!
//! Secrets: werden NIE als exportierter Ciphertext weitergereicht, sondern mit
//! dem Backup-Passwort NEU abgeleitet (Argon2id, frische Salts/Nonces je Eintrag,
//! Verifier-Bundle im Container). Restore importiert sie nur nach
//! Passwortprüfung und verschlüsselt sie mit dem AKTUELLEN Vault-Schlüssel neu
//! (oder stuft ehrlich auf unverschlüsselt ab, wenn die App-Sicherheit aus ist).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::sqlite::SqliteRow;
use sqlx::{Column, Row, TypeInfo};
use subtle::ConstantTimeEq;

pub const FORMAT_VERSION: u32 = 1;
pub const APP_ID: &str = "cactus-stream-bot";
pub const FILE_PREFIX: &str = "cactus-backup-";
pub const FILE_SUFFIX: &str = ".json";

/// Fachdaten-Tabellen aus `migrations/001_initial.sql`.
/// `secret_meta`/`security_meta` gehören bewusst NICHT dazu (Secrets nur via
/// includeSecrets + Backup-Passwort, Sicherheitskonfiguration ist lokal).
pub const BACKUP_TABLES: &[&str] = &[
    "settings",
    "dashboard_layout",
    "commands",
    "command_aliases",
    "sounds",
    "reward_mappings",
    "songrequests",
    "session_recap",
    "events",
    "viewer_samples",
    "loyalty_accounts",
    "loyalty_ledger",
    "giveaways",
    "giveaway_entries",
    "polls",
    "poll_options",
    "poll_votes",
    "predictions",
    "prediction_outcomes",
    "tts_history",
    "mod_log",
    "quotes",
    "actions",
    "counters",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupMeta {
    pub format_version: u32,
    pub app: String,
    pub app_version: String,
    pub created_at: String,
    pub include_secrets: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSecretEntry {
    pub key: String,
    pub ciphertext: String,
    pub nonce: String,
    pub salt: String,
    pub version: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSecrets {
    pub kdf: String,
    pub m_kib: u32,
    pub t_cost: u32,
    pub p_cost: u32,
    /// JSON-serialisiertes `VerifierBundle` (PHC + Salt) für die Passwortprüfung.
    pub verifier: String,
    pub entries: Vec<BackupSecretEntry>,
}

/// Ein Medien-Eintrag im Manifest (Befund 13.11., Review R08). `path` ist der
/// absolute Pfad zum Exportzeitpunkt; `sha256` die Prüfsumme der Datei.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaEntry {
    pub path: String,
    pub sha256: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupContent {
    pub meta: BackupMeta,
    pub tables: BTreeMap<String, Vec<serde_json::Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secrets: Option<BackupSecrets>,
    /// Medien-Manifest (Befund 13.11.): fehlt bei Altbackups → `None`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<Vec<MediaEntry>>,
}

/// Herkunftsbindung (Befund 13.11.): HMAC-SHA256 über die Content-Bytes mit
/// einem Installationsschlüssel. `key_id` = sha256-hex des Schlüssels (damit
/// der Import erkennt, ob der Container von DIESER Installation stammt, ohne
/// den Schlüssel preiszugeben). Kein eigener Krypto-Algorithmus — HMAC ist
/// eine Standardkonstruktion über das bereits vorhandene sha2.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupOrigin {
    pub alg: String,
    pub key_id: String,
    pub mac: String,
}

pub const ORIGIN_ALG: &str = "hmac-sha256";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupFile {
    pub content: serde_json::Value,
    pub sha256: String,
    /// Fehlt bei Altbackups (vor Befund 13.11.) → Herkunft ungeprüft.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<BackupOrigin>,
}

/// HMAC-SHA256 (RFC 2104) über `message` mit `key` — Standardkonstruktion aus
/// dem vorhandenen sha2, KEIN Eigenprotokoll und keine neue Dependency (die
/// Dep-Liste ist eingefroren, CONVENTIONS §4.7.1). Blockgröße 64 Byte; ein
/// längerer Schlüssel wird gehasht, ein kürzerer mit Nullen aufgefüllt.
pub fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut key_block = [0u8; BLOCK];
    if key.len() > BLOCK {
        key_block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; BLOCK];
    let mut opad = [0x5cu8; BLOCK];
    for i in 0..BLOCK {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(message);
    let inner_hash = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    outer.finalize().into()
}

/// Herkunfts-MAC über die Content-Bytes (dieselbe Serialisierung wie sha256).
pub fn origin_mac(
    key: &[u8],
    content: &serde_json::Value,
) -> Result<String, crate::error::IpcError> {
    let bytes = serde_json::to_vec(content)
        .map_err(|e| crate::error::IpcError::unknown(format!("re-serialization failed: {e}")))?;
    Ok(hex::encode(hmac_sha256(key, &bytes)))
}

/// Schlüssel-Identität: sha256-hex des Installationsschlüssels.
pub fn origin_key_id(key: &[u8]) -> String {
    hex::encode(Sha256::digest(key))
}

/// Ergebnis der Herkunftsprüfung — ehrlich, nie „geprüft" ohne Nachweis.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OriginStatus {
    /// MAC vorhanden und gültig für DIESE Installation.
    Verified,
    /// MAC vorhanden, aber fremder Schlüssel oder ungültig → nicht vertrauenswürdig.
    Invalid,
    /// Kein MAC (Altbackup) → Herkunft ungeprüft, Import bleibt erlaubt.
    Absent,
    /// MAC gültig für den abgelösten Schlüssel dieser Installation (er konnte in Sicherungen mitreisen) →
    /// Herkunft nicht mehr beweisbar, Import wie bei `Absent` eingeschränkt.
    Legacy,
}

impl OriginStatus {
    /// DTO-Wert (camelCase-Vertrag `BackupOriginStatus` in backup.ts).
    pub fn as_str(self) -> &'static str {
        match self {
            OriginStatus::Verified => "verified",
            OriginStatus::Invalid => "invalid",
            OriginStatus::Absent => "absent",
            OriginStatus::Legacy => "legacy",
        }
    }
}

/// Prüft die Herkunftsbindung gegen den Installationsschlüssel und den
/// abgelösten Vorgänger. Die Selbst-Checksumme wird hier NICHT geprüft (das
/// macht `checksum_ok`).
pub fn check_origin(
    file: &BackupFile,
    current: &[u8],
    legacy: Option<&[u8]>,
) -> Result<OriginStatus, crate::error::IpcError> {
    let Some(origin) = &file.origin else {
        return Ok(OriginStatus::Absent);
    };
    if origin.alg != ORIGIN_ALG {
        return Ok(OriginStatus::Invalid);
    }
    if signed_by(origin, &file.content, current)? {
        return Ok(OriginStatus::Verified);
    }
    match legacy {
        Some(key) if signed_by(origin, &file.content, key)? => Ok(OriginStatus::Legacy),
        _ => Ok(OriginStatus::Invalid),
    }
}

/// Erst die Schlüssel-Identität vergleichen (verrät nichts über den MAC), dann
/// den MAC konstantzeit. Beides muss passen (Hex case-insensitiv).
fn signed_by(
    origin: &BackupOrigin,
    content: &serde_json::Value,
    key: &[u8],
) -> Result<bool, crate::error::IpcError> {
    let expected_key_id = origin_key_id(key);
    let actual_key_id = origin.key_id.trim().to_ascii_lowercase();
    let key_matches: bool = actual_key_id
        .as_bytes()
        .ct_eq(expected_key_id.as_bytes())
        .into();
    if !key_matches {
        return Ok(false);
    }
    let expected_mac = origin_mac(key, content)?;
    let actual_mac = origin.mac.trim().to_ascii_lowercase();
    Ok(actual_mac.as_bytes().ct_eq(expected_mac.as_bytes()).into())
}

/// SQLite-Row → JSON-Object (TEXT/INTEGER/REAL/BLOB/NULL; BLOB als Base64).
/// Zusammengesetzte Werte liegen bereits als JSON-TEXT im Schema (001_initial.sql).
pub fn row_to_json(row: &SqliteRow) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    for (i, col) in row.columns().iter().enumerate() {
        let value = match col.type_info().name() {
            "TEXT" => row
                .try_get::<Option<String>, _>(i)
                .ok()
                .flatten()
                .map(serde_json::Value::String)
                .unwrap_or(serde_json::Value::Null),
            "INTEGER" => row
                .try_get::<Option<i64>, _>(i)
                .ok()
                .flatten()
                .map(serde_json::Value::from)
                .unwrap_or(serde_json::Value::Null),
            "REAL" => row
                .try_get::<Option<f64>, _>(i)
                .ok()
                .flatten()
                .map(serde_json::Value::from)
                .unwrap_or(serde_json::Value::Null),
            "BLOB" => row
                .try_get::<Option<Vec<u8>>, _>(i)
                .ok()
                .flatten()
                .map(|b| {
                    serde_json::Value::String(base64::Engine::encode(
                        &base64::engine::general_purpose::STANDARD,
                        b,
                    ))
                })
                .unwrap_or(serde_json::Value::Null),
            _ => serde_json::Value::Null,
        };
        map.insert(col.name().to_string(), value);
    }
    serde_json::Value::Object(map)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::Digest;

    #[test]
    fn backup_tables_are_unique_and_known() {
        let mut tables = BACKUP_TABLES.to_vec();
        tables.sort_unstable();
        let before = tables.len();
        tables.dedup();
        assert_eq!(before, tables.len());
        // Security-Tabellen dürfen NICHT im Backup-Tablesatz stehen.
        assert!(!BACKUP_TABLES.contains(&"secret_meta"));
        assert!(!BACKUP_TABLES.contains(&"security_meta"));
    }

    #[test]
    fn container_roundtrip() {
        let content = BackupContent {
            meta: BackupMeta {
                format_version: FORMAT_VERSION,
                app: APP_ID.to_string(),
                app_version: "3.0.0-test".to_string(),
                created_at: "2026-11-09T12:00:00Z".to_string(),
                include_secrets: false,
            },
            tables: BTreeMap::from([(
                "settings".to_string(),
                vec![serde_json::json!({"key": "a"})],
            )]),
            secrets: None,
            media: None,
        };
        let value = serde_json::to_value(&content).unwrap();
        let hash = hex::encode(sha2::Sha256::digest(serde_json::to_vec(&value).unwrap()));
        let file = BackupFile {
            content: value.clone(),
            sha256: hash.clone(),
            origin: None,
        };
        let parsed: BackupFile =
            serde_json::from_slice(&serde_json::to_vec(&file).unwrap()).unwrap();
        let recomputed = hex::encode(sha2::Sha256::digest(
            serde_json::to_vec(&parsed.content).unwrap(),
        ));
        assert_eq!(
            recomputed, hash,
            "Checksumme muss über Value-Roundtrip stabil sein"
        );
        let back: BackupContent = serde_json::from_value(parsed.content).unwrap();
        assert_eq!(back.meta.app_version, "3.0.0-test");
    }

    /// RFC 4231 Test Case 2 — HMAC-SHA256 muss der Standardkonstruktion
    /// entsprechen (kein Eigenprotokoll). Schlüssel "Jefe", Daten "what do ya
    /// want for nothing?".
    #[test]
    fn hmac_sha256_rfc4231_testvektor() {
        let mac = hmac_sha256(b"Jefe", b"what do ya want for nothing?");
        assert_eq!(
            hex::encode(mac),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    /// RFC 4231 Test Case 1 — 20-Byte-Schlüssel 0x0b, Daten "Hi There".
    #[test]
    fn hmac_sha256_rfc4231_kurzer_schluessel() {
        let key = [0x0bu8; 20];
        let mac = hmac_sha256(&key, b"Hi There");
        assert_eq!(
            hex::encode(mac),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
    }

    /// RFC 4231 Test Case 3 — Schlüssel länger als der Block (wird gehasht).
    #[test]
    fn hmac_sha256_rfc4231_langer_schluessel() {
        let key = [0xaau8; 131];
        let mac = hmac_sha256(
            &key,
            b"Test Using Larger Than Block-Size Key - Hash Key First",
        );
        assert_eq!(
            hex::encode(mac),
            "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
        );
    }

    fn sample_content() -> serde_json::Value {
        serde_json::json!({
            "meta": { "app": APP_ID, "formatVersion": FORMAT_VERSION },
            "tables": { "settings": [] }
        })
    }

    fn signed_file(key: &[u8]) -> BackupFile {
        let content = sample_content();
        let sha256 = hex::encode(sha2::Sha256::digest(serde_json::to_vec(&content).unwrap()));
        BackupFile {
            origin: Some(BackupOrigin {
                alg: ORIGIN_ALG.to_string(),
                key_id: origin_key_id(key),
                mac: origin_mac(key, &content).unwrap(),
            }),
            content,
            sha256,
        }
    }

    #[test]
    fn herkunft_verifiziert_mit_eigenem_schluessel() {
        let key = [7u8; 32];
        let file = signed_file(&key);
        assert_eq!(
            check_origin(&file, &key, None).unwrap(),
            OriginStatus::Verified
        );
    }

    #[test]
    fn herkunft_fremder_schluessel_ist_invalid() {
        let file = signed_file(&[7u8; 32]);
        // Gleiche Datei, aber eine ANDERE Installation prüft → fremder Schlüssel.
        assert_eq!(
            check_origin(&file, &[8u8; 32], None).unwrap(),
            OriginStatus::Invalid
        );
    }

    #[test]
    fn herkunft_abgeloester_schluessel_ist_legacy_und_manipulation_bleibt_invalid() {
        let old = [7u8; 32];
        let mut file = signed_file(&old);
        assert_eq!(
            check_origin(&file, &[8u8; 32], Some(&old)).unwrap(),
            OriginStatus::Legacy
        );
        file.content["tables"]["settings"] = serde_json::json!([{"key": "evil"}]);
        assert_eq!(
            check_origin(&file, &[8u8; 32], Some(&old)).unwrap(),
            OriginStatus::Invalid
        );
    }

    #[test]
    fn herkunft_manipulierter_inhalt_ist_invalid() {
        let key = [7u8; 32];
        let mut file = signed_file(&key);
        // Inhalt ändern, MAC bleibt alt → ungültig (Herkunft nicht mehr gedeckt).
        file.content["tables"]["settings"] = serde_json::json!([{"key": "evil"}]);
        assert_eq!(
            check_origin(&file, &key, None).unwrap(),
            OriginStatus::Invalid
        );
    }

    #[test]
    fn herkunft_altbackup_ohne_mac_ist_absent() {
        let content = sample_content();
        let sha256 = hex::encode(sha2::Sha256::digest(serde_json::to_vec(&content).unwrap()));
        let file = BackupFile {
            content,
            sha256,
            origin: None,
        };
        assert_eq!(
            check_origin(&file, &[7u8; 32], None).unwrap(),
            OriginStatus::Absent
        );
        // Altbackup-JSON ohne origin-Feld muss weiter parsen (Migrationsstrategie).
        let legacy = serde_json::json!({ "content": file.content, "sha256": file.sha256 });
        let parsed: BackupFile = serde_json::from_value(legacy).unwrap();
        assert!(parsed.origin.is_none());
    }

    #[test]
    fn herkunft_falscher_alg_ist_invalid() {
        let key = [7u8; 32];
        let mut file = signed_file(&key);
        file.origin.as_mut().unwrap().alg = "sha256".to_string();
        assert_eq!(
            check_origin(&file, &key, None).unwrap(),
            OriginStatus::Invalid
        );
    }

    /// Parität: die drei OriginStatus-Werte müssen EXAKT dem TS-Vertrag
    /// `BackupOriginStatus` in packages/contracts/src/backup.ts entsprechen
    /// (gleicher Ansatz wie security/registry.rs — kein manueller Abgleich).
    #[test]
    fn origin_status_parity_with_contracts() {
        const TS_BACKUP: &str = include_str!("../../../packages/contracts/src/backup.ts");
        let marker = "export type BackupOriginStatus = ";
        let start = TS_BACKUP
            .find(marker)
            .expect("BackupOriginStatus not found in contracts");
        let rest = &TS_BACKUP[start + marker.len()..];
        let end = rest.find(';').expect("type alias end ; not found");
        let ts_values: Vec<String> = rest[..end]
            .split('|')
            .map(|part| part.trim().trim_matches('"').to_string())
            .collect();
        let rust_values = vec![
            OriginStatus::Verified.as_str().to_string(),
            OriginStatus::Invalid.as_str().to_string(),
            OriginStatus::Absent.as_str().to_string(),
            OriginStatus::Legacy.as_str().to_string(),
        ];
        assert_eq!(
            ts_values, rust_values,
            "BackupOriginStatus-Drift zwischen contracts und Rust-Spiegel"
        );
    }

    #[test]
    fn medien_manifest_roundtrip_und_altbackup_ohne_media() {
        let content = BackupContent {
            meta: BackupMeta {
                format_version: FORMAT_VERSION,
                app: APP_ID.to_string(),
                app_version: "3.0.0-test".to_string(),
                created_at: "2026-11-13T12:00:00Z".to_string(),
                include_secrets: false,
            },
            tables: BTreeMap::new(),
            secrets: None,
            media: Some(vec![MediaEntry {
                path: "/media/sound.wav".to_string(),
                sha256: "ab".repeat(32),
                size_bytes: 1234,
            }]),
        };
        let value = serde_json::to_value(&content).unwrap();
        let back: BackupContent = serde_json::from_value(value).unwrap();
        assert_eq!(back.media.as_ref().unwrap().len(), 1);
        assert_eq!(back.media.as_ref().unwrap()[0].path, "/media/sound.wav");

        // Altbackup ohne media-Feld → None (kein Fehler). Meta braucht alle
        // Pflichtfelder (appVersion/createdAt/includeSecrets).
        let legacy = serde_json::json!({
            "meta": {
                "app": APP_ID,
                "formatVersion": FORMAT_VERSION,
                "appVersion": "3.0.0-alt",
                "createdAt": "2026-11-01T00:00:00Z",
                "includeSecrets": false
            },
            "tables": {}
        });
        let parsed: BackupContent = serde_json::from_value(legacy).unwrap();
        assert!(parsed.media.is_none());
    }
}
