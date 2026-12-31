//! IPC-Commands des Backup-Moduls (Namen + Pfade verbindlich, §4.6).
//!
//! Fehlerregeln (§06/§20):
//! - Integrität ZUERST: Checksummen-Fehlschlag → Restore wird ABGEBROCHEN
//!   (nichts geändert), Verify meldet ihn als Fehler — nie stillschweigend.
//! - Restore pro Fremdschlüsselgruppe transaktional; der
//!   `RestoreReport` macht Teilerfolge/Fehlschläge prüfbar.
//! - Secrets werden nur nach Passwortprüfung gegen den Container-Verifier
//!   importiert und mit dem AKTUELLEN Vault-Schlüssel neu verschlüsselt —
//!   Ciphertext wird nie mit fremdem/unbekanntem Schlüssel reimportiert.
//! - Pfade werden auf das Backup-Verzeichnis begrenzt (canonicalize-Guard).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{Row, SqliteConnection, SqlitePool};
use subtle::ConstantTimeEq;
use tauri::State;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use zeroize::Zeroizing;

use crate::backup::container::{
    check_origin, origin_key_id, origin_mac, row_to_json, BackupContent, BackupFile, BackupMeta,
    BackupOrigin, BackupSecretEntry, BackupSecrets, MediaEntry, OriginStatus, APP_ID,
    BACKUP_TABLES, FILE_PREFIX, FILE_SUFFIX, FORMAT_VERSION, ORIGIN_ALG,
};
use crate::db;
use crate::error::IpcError;
use crate::security::commands::{
    decrypt_secret_fields, encrypt_bundle_v0, encrypt_bundle_v1, security_enabled,
    upsert_secret_row, EncryptedSecretDto,
};
use crate::security::crypto::{
    self, VerifierBundle, ARGON2_M_KIB, ARGON2_P_COST, ARGON2_T_COST, SECRET_VERSION_AES_GCM,
};
use crate::security::registry::{self, LEGACY_TTS_CREDENTIAL_PATHS};
use crate::security::vault::{vault, VAULT_OPERATIONS};
use crate::state::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfoDto {
    pub path: String,
    pub created_at: String,
    pub sha256: String,
    pub size_bytes: u64,
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub include_secrets: Option<bool>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReportDto {
    pub restored: Vec<String>,
    pub skipped: Vec<String>,
    pub failed: Vec<String>,
    /// Herkunftsbindung (Befund 13.11.): "verified" | "invalid" | "absent".
    /// Altbackups ohne MAC bleiben importierbar, melden aber "absent"
    /// (Herkunft ungeprüft) — die UI zeigt das ehrlich an.
    pub origin: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupVerifyResultDto {
    pub ok: bool,
    pub sha256: String,
    pub errors: Vec<String>,
    /// Herkunftsbindung (Befund 13.11.): "verified" | "invalid" | "absent".
    pub origin: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupCreateArgs {
    #[serde(default)]
    pub include_secrets: bool,
    #[serde(default)]
    pub password: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRestoreArgs {
    pub path: String,
    #[serde(default)]
    pub password: Option<String>,
    pub policy: String,
}

fn db_err(err: sqlx::Error) -> IpcError {
    IpcError::io(format!("database error: {err}"))
}

/// Installationsschlüssel für die Backup-Herkunft (Befund 13.11.).
///
/// Liegt in `secret_meta` unter einem UNregistrierten Key — die Backup-Tabellen
/// enthalten `secret_meta` nicht, der Schlüssel reist also nie mit einem Backup
/// mit und ist nur dieser Installation bekannt. Bewusst NICHT in der
/// Secret-Registry: er ist kein Nutzer-Secret, sondern ein lokales
/// Herkunftssiegel; die Registry steuert nur die exportierbaren App-Secrets.
///
/// Speicherung ehrlich zur App-Sicherheit: aktiviert+entsperrt → v1
/// (AES-256-GCM mit dem Vault-Master), sonst v0 (Base64). Der Schutz des
/// Schlüssels ist damit exakt so stark wie der der übrigen Secrets — keine
/// Scheinverschlüsselung. Ein gesperrter Vault ist ein ehrlicher `locked`-
/// Fehler (Backup/Verify brechen ab, statt einen falschen Schlüssel zu nutzen).
const ORIGIN_KEY_SECRET: &str = "backup.originKey.v2";

/// Herkunftsschlüssel vor der Rotation (27.11.2026): Er konnte in Sicherungen mit Zugangsdaten mitreisen. Er
/// signiert nichts mehr und dient nur dazu, ältere Sicherungen dieser Installation zu erkennen; sie werden wie
/// ungeprüfte Dateien eingeschränkt wiederhergestellt.
const LEGACY_ORIGIN_KEY_SECRET: &str = "backup.originKey";

const TTS_SETTINGS_KEY: &str = "tts.settings";

/// Einstellungen, die eine ungeprüfte Sicherung (ohne Signatur oder mit dem abgelösten Schlüssel) ändern darf:
/// Darstellung und eigene Inhalte. Alles andere bleibt lokal, insbesondere Empfänger, Konten, Steuerkanal, Rechte
/// und Schutzregeln. Neue Schlüssel sind damit von selbst geschützt. Aus `tts.settings` kommen nur die Felder aus
/// `UNTRUSTED_TTS_VOICE_FIELDS`.
const UNTRUSTED_RESTORE_SETTINGS: &[&str] = &[
    "appearance.theme",
    "appearance.accent",
    "appearance.language",
    "appearance.fontSize",
    "appearance.reducedMotion",
    "appearance.glassLevel",
    "appearance.cactusMotion",
    "appearance.cactusCursor",
    "app.closeBehavior",
    "audio.previewVolume",
    "soundboard.volume",
    "songrequests.volume",
    "dashboard.layout",
    "dashboard.mode",
    "alerts.types",
    "commands.defaultCooldownSeconds",
    "commands.builtinsSeeded",
    "commands.builtinsSeedVersion",
    "community.loyalty.enabled",
    "community.loyalty.pointsPerMessage",
    "community.loyalty.shopEnabled",
    "community.loyalty.shop",
    "community.goals",
    "community.subathon",
];

/// Stimmwahl je TTS-Anbieter. Anbieter, Endpunkt, Region, Secret-Zuordnung und Rechte stehen bewusst nicht hier.
const UNTRUSTED_TTS_VOICE_FIELDS: &[(&str, &[&str])] = &[
    ("system", &["voiceName", "rate", "pitch", "volume"]),
    ("elevenlabs", &["voiceId", "model"]),
    ("polly", &["voiceId", "engine"]),
    ("piper", &["model"]),
];

/// Wie weit eine Sicherung den lokalen Stand ändern darf.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RestoreTrust {
    /// Von dieser Installation signiert: alles, was die Sicherung enthält.
    Full,
    /// Herkunft nicht beweisbar: nur die Erlaubnisliste, keine Zugangsdaten, Automationen ausgeschaltet.
    Restricted,
}

/// Einstellungen, die nie in eine Sicherung gehören: Zugangsdaten mit Klartext-Wert in der `settings`-Tabelle
/// (Last.fm-API-Key, Ko-fi-URL, die ein Token enthalten kann). Sie bleiben lokal und werden bei der
/// Wiederherstellung weder überschrieben noch gelöscht.
const BACKUP_EXCLUDED_SETTINGS: &[&str] = &["songrequests.lastfmApiKey", "kofi.overlayUrl"];

/// Mindestlänge des Backup-Passworts: der Argon2-Verifier steht im Container, ein kurzes Passwort wäre offline
/// erratbar.
const BACKUP_MIN_PASSWORD_LEN: usize = 12;

fn setting_key(row: &serde_json::Value) -> Option<&str> {
    row.get("key").and_then(serde_json::Value::as_str)
}

/// Der gespeicherte Wert einer Settings-Zeile (die Spalte `value` enthält JSON-Text); `None` = unlesbar.
fn setting_value(row: &serde_json::Value) -> Option<serde_json::Value> {
    row.get("value")
        .and_then(serde_json::Value::as_str)
        .and_then(|raw| serde_json::from_str(raw).ok())
}

fn non_empty_secret(value: serde_json::Value) -> Option<Zeroizing<String>> {
    match value {
        serde_json::Value::String(text) if !text.trim().is_empty() => Some(Zeroizing::new(text)),
        _ => None,
    }
}

/// Nimmt die Altzugänge aus einem `tts.settings`-Objekt heraus; liefert Legacy-Pfad und Wert.
fn take_blob_credentials(blob: &mut serde_json::Value) -> Vec<(&'static str, serde_json::Value)> {
    let mut taken = Vec::new();
    for &path in LEGACY_TTS_CREDENTIAL_PATHS {
        // "tts.providers.x.y" liegt im Blob unter providers → x → y.
        let mut segments = path.split('.').skip(1).collect::<Vec<_>>();
        let Some(field) = segments.pop() else {
            continue;
        };
        let parent = segments
            .iter()
            .try_fold(&mut *blob, |node, segment| node.get_mut(*segment));
        if let Some(value) = parent
            .and_then(serde_json::Value::as_object_mut)
            .and_then(|object| object.remove(field))
        {
            taken.push((path, value));
        }
    }
    taken
}

/// Zeilen, die Zugangsdaten tragen und deshalb weder exportiert noch importiert werden.
fn is_credential_row(key: &str) -> bool {
    BACKUP_EXCLUDED_SETTINGS.contains(&key)
        || LEGACY_TTS_CREDENTIAL_PATHS.contains(&key)
        || registry::is_registered(key)
}

/// Altwerte je registriertem Ziel-Secret.
type LegacyCredentials = std::collections::BTreeMap<&'static str, Zeroizing<String>>;

/// Entfernt alle Zugangsdaten aus der `settings`-Tabelle, bevor sie in den lesbaren Teil gelangt: die
/// ausgeschlossenen Schlüssel und beide Altformate der TTS-Zugänge (eigene Zeile, Felder in `tts.settings`).
/// Liefert die Altwerte; sie dürfen nur verschlüsselt mitreisen. Ein unlesbarer TTS-Blob bleibt ganz weg, weil
/// sich nicht prüfen lässt, ob er Zugangsdaten enthält.
fn scrub_settings(
    tables: &mut std::collections::BTreeMap<String, Vec<serde_json::Value>>,
) -> LegacyCredentials {
    let mut from_rows = LegacyCredentials::new();
    let mut from_blob = LegacyCredentials::new();
    if let Some(rows) = tables.get_mut("settings") {
        rows.retain_mut(|row| {
            let Some(key) = setting_key(row).map(str::to_owned) else {
                return true;
            };
            if let Some(target) = registry::legacy_target_key(&key) {
                if let Some(value) = setting_value(row).and_then(non_empty_secret) {
                    from_rows.insert(target, value);
                }
                return false;
            }
            if is_credential_row(&key) {
                return false;
            }
            if key == TTS_SETTINGS_KEY {
                let Some(mut blob) =
                    setting_value(row).filter(|value| value.is_object() || value.is_null())
                else {
                    tracing::warn!(
                        "backup: tts.settings unlesbar — nicht in die Sicherung übernommen"
                    );
                    return false;
                };
                let taken = take_blob_credentials(&mut blob);
                if !taken.is_empty() {
                    row["value"] = serde_json::Value::String(blob.to_string());
                }
                for (path, value) in taken {
                    if let (Some(target), Some(value)) =
                        (registry::legacy_target_key(path), non_empty_secret(value))
                    {
                        from_blob.insert(target, value);
                    }
                }
            }
            true
        });
    }
    // Reihenfolge wie bei der Migration (services/security): der Blob-Wert gilt vor der Zeile.
    from_rows.extend(from_blob);
    from_rows
}

/// Entfernt aus der `settings`-Tabelle eines Backups alle Zeilen, für die `drop` gilt; liefert die Schlüssel.
fn strip_settings(
    tables: &mut std::collections::BTreeMap<String, Vec<serde_json::Value>>,
    drop: impl Fn(&str) -> bool,
) -> Vec<String> {
    let mut removed = Vec::new();
    if let Some(rows) = tables.get_mut("settings") {
        rows.retain(|row| match setting_key(row) {
            Some(key) if drop(key) => {
                removed.push(key.to_string());
                false
            }
            _ => true,
        });
    }
    removed
}

/// Konflikte nur für denselben Schlüssel ignorieren, alle anderen Fehler weitergeben.
async fn insert_missing_secret<'e>(
    exec: impl sqlx::Executor<'e, Database = sqlx::Sqlite>,
    dto: &EncryptedSecretDto,
) -> Result<bool, IpcError> {
    let result = sqlx::query(
        "INSERT INTO secret_meta (key, ciphertext, nonce, salt, version, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(key) DO NOTHING",
    )
    .bind(&dto.key)
    .bind(&dto.ciphertext)
    .bind(&dto.nonce)
    .bind(&dto.salt)
    .bind(dto.version)
    .bind(&dto.updated_at)
    .execute(exec)
    .await
    .map_err(db_err)?;
    Ok(result.rows_affected() == 1)
}

async fn load_origin_key(
    pool: &SqlitePool,
    name: &str,
) -> Result<Option<Zeroizing<Vec<u8>>>, IpcError> {
    let _operation = VAULT_OPERATIONS.read().await;
    let row =
        sqlx::query("SELECT ciphertext, nonce, salt, version FROM secret_meta WHERE key = ?1")
            .bind(name)
            .fetch_optional(pool)
            .await
            .map_err(db_err)?;
    let Some(row) = row else {
        return Ok(None);
    };
    let ciphertext: String = row.try_get("ciphertext").map_err(db_err)?;
    let nonce: String = row.try_get("nonce").map_err(db_err)?;
    let salt: String = row.try_get("salt").map_err(db_err)?;
    let version: i64 = row.try_get("version").map_err(db_err)?;
    let master = if version == SECRET_VERSION_AES_GCM {
        Some(vault().master_copy().ok_or_else(IpcError::locked)?)
    } else {
        None
    };
    let bytes = decrypt_secret_fields(version, &ciphertext, &nonce, &salt, master).await?;
    Ok(Some(Zeroizing::new(bytes)))
}

#[cfg(test)]
tokio::task_local! {
    static FIRST_EXPORTS: std::sync::Arc<tokio::sync::Barrier>;
}

async fn load_or_create_origin_key(pool: &SqlitePool) -> Result<Zeroizing<Vec<u8>>, IpcError> {
    if let Some(key) = load_origin_key(pool, ORIGIN_KEY_SECRET).await? {
        return Ok(key);
    }
    #[cfg(test)]
    if let Ok(barrier) = FIRST_EXPORTS.try_with(std::sync::Arc::clone) {
        barrier.wait().await;
    }
    // Erster Export/Import: frischen 256-bit-Schlüssel erzeugen und persistieren.
    let _operation = VAULT_OPERATIONS.read().await;
    let key = Zeroizing::new(crypto::random_bytes::<{ crypto::KEY_LEN }>().to_vec());
    let enabled = security_enabled(pool).await?;
    let dto = if enabled {
        let master = vault().master_copy().ok_or_else(IpcError::locked)?;
        encrypt_bundle_v1(ORIGIN_KEY_SECRET, &key, master).await?
    } else {
        encrypt_bundle_v0(ORIGIN_KEY_SECRET, &key)
    };
    // Ein paralleler Erstexport kann den Schlüssel bereits gespeichert haben.
    if insert_missing_secret(pool, &dto).await? {
        return Ok(key);
    }
    drop(_operation);
    load_origin_key(pool, ORIGIN_KEY_SECRET)
        .await?
        .ok_or_else(|| db_err(sqlx::Error::RowNotFound))
}

/// Herkunft einer Datei gegen den aktuellen und den abgelösten Schlüssel dieser Installation prüfen.
async fn origin_of(pool: &SqlitePool, file: &BackupFile) -> Result<OriginStatus, IpcError> {
    let current = load_or_create_origin_key(pool).await?;
    let legacy = load_origin_key(pool, LEGACY_ORIGIN_KEY_SECRET).await?;
    check_origin(file, &current, legacy.as_ref().map(|key| key.as_slice()))
}

/// Medien-Manifest beim Export (Befund 13.11., Review R08): die Sound-Tabelle
/// referenziert Dateien über `path`. Erfasst werden Existenz + SHA-256 + Größe.
/// Die Dateien selbst reisen NICHT mit (kein Medientransport) — der Import
/// meldet fehlende/geänderte Dateien sichtbar. Eine nicht lesbare Datei wird
/// trotzdem mit ihrer Soll-Prüfsumme erfasst? Nein — ohne lesbare Datei gibt es
/// keine Prüfsumme; sie wird als fehlend gemeldet (ehrliche Lücke).
async fn build_media_manifest(
    tables: &std::collections::BTreeMap<String, Vec<serde_json::Value>>,
) -> Vec<MediaEntry> {
    let mut entries = Vec::new();
    let Some(sounds) = tables.get("sounds") else {
        return entries;
    };
    for row in sounds {
        let Some(path) = row.get("path").and_then(|v| v.as_str()) else {
            continue;
        };
        let file_path = Path::new(path);
        match tokio::fs::metadata(file_path).await {
            Ok(meta) if meta.is_file() => {
                // Datei streamen und hashen (nicht komplett in den RAM laden).
                match hash_file(file_path).await {
                    Ok(sha256) => entries.push(MediaEntry {
                        path: path.to_string(),
                        sha256,
                        size_bytes: meta.len(),
                    }),
                    Err(err) => {
                        tracing::warn!(%path, %err, "backup: Mediendatei nicht lesbar — Manifest überspringt sie");
                    }
                }
            }
            _ => {
                tracing::warn!(%path, "backup: Mediendatei fehlt — Manifest enthält sie nicht");
            }
        }
    }
    entries
}

/// SHA-256 einer Datei als Hex (streamend, 64-KiB-Blöcke).
async fn hash_file(path: &Path) -> Result<String, IpcError> {
    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|e| IpcError::io(format!("media file not readable: {e}")))?;
    let mut digest = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .await
            .map_err(|e| IpcError::io(format!("media file read failed: {e}")))?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(hex::encode(digest.finalize()))
}

/// Pfad-Guard: Ziel muss (kanonisch) im Backup-Verzeichnis liegen.
fn resolve_within_backup(dir: &Path, raw: &str) -> Result<PathBuf, IpcError> {
    if raw.trim().is_empty() {
        return Err(IpcError::validation("path must not be empty"));
    }
    let base_dir = std::fs::canonicalize(dir)
        .map_err(|e| IpcError::io(format!("backup directory not accessible: {e}")))?;
    let candidate = PathBuf::from(raw);
    let target = std::fs::canonicalize(if candidate.is_absolute() {
        candidate
    } else {
        base_dir.join(candidate)
    })
    .map_err(|e| IpcError::not_found(format!("backup file not found: {e}")))?;
    if !target.starts_with(&base_dir) {
        return Err(IpcError::validation("path outside the backup directory"));
    }
    Ok(target)
}

/// Harte Obergrenze für Backup-Dateien (Befund 11.11.): `backup_list` las JEDEN
/// `cactus-backup-*.json` vollständig in den Speicher (Roh-Bytes + Value-Tree +
/// `content.clone()`). Eine fremde Mehr-GB-Datei im Backup-Verzeichnis blähte den
/// Prozess schon beim bloßen Öffnen der Backup-Seite auf ein Vielfaches auf.
/// 64 MiB sind für 20 Tabellen inklusive Secrets großzügig.
const MAX_BACKUP_FILE_BYTES: u64 = 64 * 1024 * 1024;

fn encode_backup(file: &BackupFile, limit: usize) -> Result<Vec<u8>, IpcError> {
    struct Buffer {
        bytes: Vec<u8>,
        limit: usize,
    }

    impl std::io::Write for Buffer {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            if bytes.len() > self.limit - self.bytes.len() {
                return Err(std::io::ErrorKind::WriteZero.into());
            }
            self.bytes.extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    let mut buffer = Buffer {
        bytes: Vec::new(),
        limit,
    };
    serde_json::to_writer_pretty(&mut buffer, file).map_err(|err| {
        if err.io_error_kind() == Some(std::io::ErrorKind::WriteZero) {
            IpcError::validation(format!("backup too large to restore (limit {limit} bytes)"))
        } else {
            IpcError::unknown(format!("serialization failed: {err}"))
        }
    })?;
    Ok(buffer.bytes)
}

async fn read_backup_file(path: &Path) -> Result<BackupFile, IpcError> {
    let size = tokio::fs::metadata(path)
        .await
        .map_err(|e| IpcError::not_found(format!("backup file not readable: {e}")))?
        .len();
    if size > MAX_BACKUP_FILE_BYTES {
        return Err(IpcError::validation(format!(
            "backup file too large ({size} bytes, limit {MAX_BACKUP_FILE_BYTES})"
        )));
    }
    let file = tokio::fs::File::open(path)
        .await
        .map_err(|e| IpcError::not_found(format!("backup file not readable: {e}")))?;
    let mut bytes = Vec::new();
    file.take(MAX_BACKUP_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|e| IpcError::not_found(format!("backup file not readable: {e}")))?;
    if bytes.len() as u64 > MAX_BACKUP_FILE_BYTES {
        return Err(IpcError::validation(format!(
            "backup file too large (limit {MAX_BACKUP_FILE_BYTES})"
        )));
    }
    serde_json::from_slice(&bytes)
        .map_err(|e| IpcError::validation(format!("not a valid backup file: {e}")))
}

fn recompute_sha256(content: &serde_json::Value) -> Result<String, IpcError> {
    // Digest accepts streamed JSON through its Write implementation.
    let mut digest = Sha256::new();
    serde_json::to_writer(&mut digest, content)
        .map_err(|e| IpcError::unknown(format!("re-serialization failed: {e}")))?;
    Ok(hex::encode(digest.finalize()))
}

fn checksum_ok(file: &BackupFile) -> Result<bool, IpcError> {
    let recomputed = recompute_sha256(&file.content)?;
    // Hex-Vergleich case-insensitiv: ein korrekt hashendes Backup mit
    // großgeschriebenem sha256-Feld wäre sonst fälschlich „beschädigt".
    // Normalisierung VOR dem Vergleich hält ct_eq konstantzeit.
    let stored = file.sha256.to_ascii_lowercase();
    Ok(recomputed.as_bytes().ct_eq(stored.as_bytes()).into())
}

/// Ein Secret mit eigenem Salt und Nonce unter dem Backup-Passwort verschlüsseln.
async fn encrypt_backup_entry(
    key: String,
    plaintext: &[u8],
    backup_master: Zeroizing<Vec<u8>>,
) -> Result<BackupSecretEntry, IpcError> {
    let new_salt = crypto::random_bytes::<{ crypto::SALT_LEN }>();
    let entry_key = crypto::derive_key_blocking(backup_master, new_salt.to_vec()).await?;
    let (new_nonce, new_ct) = crypto::aes_encrypt(&entry_key, plaintext)?;
    Ok(BackupSecretEntry {
        key,
        ciphertext: crypto::b64_encode(&new_ct),
        nonce: crypto::b64_encode(&new_nonce),
        salt: crypto::b64_encode(&new_salt),
        version: SECRET_VERSION_AES_GCM,
    })
}

/// Secrets für den Export NEU ableiten (Backup-Passwort, frische Salts/Nonces).
/// Alle Argon2id-Ableitungen laufen in `spawn_blocking` (Befund 11.11.) — ein
/// Export mit 16 Secrets kostete sonst Sekunden auf einem tokio-Worker, den
/// sich das Overlay-Gateway teilt. Das exportierte Verifier-Bundle entsteht
/// frisch und enthält damit keinen Sperrzustand.
///
/// Exportiert werden nur registrierte Nutzer-Secrets: lokale Schlüssel wie das Herkunftssiegel bleiben hier.
/// `legacy` sind noch nicht migrierte TTS-Altwerte; ein bereits gespeichertes Secret hat Vorrang.
async fn build_secrets(
    pool: &SqlitePool,
    password: &str,
    legacy: &LegacyCredentials,
) -> Result<BackupSecrets, IpcError> {
    let (bundle, backup_master) =
        crypto::create_verifier_blocking(Zeroizing::new(password.to_string())).await?;
    let verifier_json = serde_json::to_string(&bundle)
        .map_err(|e| IpcError::unknown(format!("verifier serialization failed: {e}")))?;
    let _operation = VAULT_OPERATIONS.read().await;
    let mut rows = sqlx::query("SELECT key, ciphertext, nonce, salt, version FROM secret_meta")
        .fetch_all(pool)
        .await
        .map_err(db_err)?;
    rows.retain(|row| {
        row.try_get::<String, _>("key")
            .is_ok_and(|key| registry::is_registered(&key))
    });
    if !rows.is_empty() && security_enabled(pool).await? && !vault().is_unlocked() {
        return Err(IpcError::locked());
    }
    let mut entries = Vec::new();
    let mut vault_master: Option<Zeroizing<Vec<u8>>> = None;
    for row in rows {
        let key: String = row.try_get("key").map_err(db_err)?;
        let ciphertext: String = row.try_get("ciphertext").map_err(db_err)?;
        let nonce: String = row.try_get("nonce").map_err(db_err)?;
        let salt: String = row.try_get("salt").map_err(db_err)?;
        let version: i64 = row.try_get("version").map_err(db_err)?;
        // Klartext lesen: v1 braucht den entsperrten Vault — sonst ehrlicher
        // `locked`-Fehler (Backup bricht ab, statt Secrets zu verlieren).
        if version == SECRET_VERSION_AES_GCM && vault_master.is_none() {
            vault_master = Some(vault().master_copy().ok_or_else(IpcError::locked)?);
        }
        let plaintext = Zeroizing::new(
            decrypt_secret_fields(version, &ciphertext, &nonce, &salt, vault_master.clone())
                .await?,
        );
        entries.push(encrypt_backup_entry(key, &plaintext, backup_master.clone()).await?);
    }
    for (&target, value) in legacy {
        if entries.iter().all(|entry| entry.key != target) {
            let entry =
                encrypt_backup_entry(target.to_string(), value.as_bytes(), backup_master.clone())
                    .await?;
            entries.push(entry);
        }
    }
    Ok(BackupSecrets {
        kdf: "argon2id".to_string(),
        m_kib: ARGON2_M_KIB,
        t_cost: ARGON2_T_COST,
        p_cost: ARGON2_P_COST,
        verifier: verifier_json,
        entries,
    })
}

#[tauri::command]
pub async fn backup_create(
    options: BackupCreateArgs,
    state: State<'_, AppState>,
) -> Result<BackupInfoDto, IpcError> {
    create_backup(db::pool()?, &state.paths.backup, options).await
}

/// Eine Sicherung in `directory` schreiben (manuell und automatisch derselbe Weg).
async fn create_backup(
    pool: &SqlitePool,
    directory: &Path,
    options: BackupCreateArgs,
) -> Result<BackupInfoDto, IpcError> {
    let password = options.password.clone().unwrap_or_default();
    if options.include_secrets && password.is_empty() {
        return Err(IpcError::validation(
            "backup-password-required: includeSecrets needs a password",
        ));
    }
    if options.include_secrets {
        // Gleiches Minimum wie die App-Sicherheit (Befund 11.11.): Der
        // Argon2-Verifier liegt IM Container, ein Kurzpasswort wäre offline
        // per Wörterbuch knackbar und die exportierten Secrets damit de facto
        // ungeschützt.
        crate::security::commands::validate_password(&password)?;
        if password.chars().count() < BACKUP_MIN_PASSWORD_LEN {
            return Err(IpcError::validation(format!(
                "password-too-short: backup password needs at least {BACKUP_MIN_PASSWORD_LEN} characters"
            )));
        }
    }

    // Konsistenter Snapshot: ALLE Tabellen in EINER Read-Transaction lesen
    // (Befund 11.11.). Ohne sie konnte ein gleichzeitiger Frontend-Write
    // (plugin-sql hat einen eigenen Pool auf dieselbe Datei) zwischen zwei
    // Tabellen-Reads landen → gerissenes Backup, z. B. ein command_aliases-
    // Eintrag ohne zugehörige commands-Zeile; der Restore scheiterte dann an
    // den FK-Prüfungen oder stellte einen Zustand her, den es nie gab.
    let mut tx = pool.begin().await.map_err(db_err)?;
    let mut tables = std::collections::BTreeMap::new();
    for table in BACKUP_TABLES {
        // Tabellennamen stammen aus der Konstante (nie aus Nutzereingaben).
        let rows = sqlx::query(&format!("SELECT * FROM {table}"))
            .fetch_all(&mut *tx)
            .await
            .map_err(db_err)?;
        tables.insert(
            (*table).to_string(),
            rows.iter().map(row_to_json).collect::<Vec<_>>(),
        );
    }
    tx.commit().await.map_err(db_err)?;
    let legacy = scrub_settings(&mut tables);

    let secrets = if options.include_secrets {
        Some(build_secrets(pool, &password, &legacy).await?)
    } else {
        None
    };

    let meta = BackupMeta {
        format_version: FORMAT_VERSION,
        app: APP_ID.to_string(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        created_at: chrono::Utc::now().to_rfc3339(),
        include_secrets: options.include_secrets,
    };
    // Medien-Manifest VOR der Serialisierung erfassen (Befund 13.11.).
    let media = build_media_manifest(&tables).await;
    let content = BackupContent {
        meta: meta.clone(),
        tables,
        secrets,
        media: Some(media),
    };
    let content_value = serde_json::to_value(&content)
        .map_err(|e| IpcError::unknown(format!("serialization failed: {e}")))?;
    let sha256 = recompute_sha256(&content_value)?;
    // Herkunftsbindung (Befund 13.11.): HMAC über dieselben Content-Bytes mit
    // dem Installationsschlüssel. Ein gesperrter Vault bricht ehrlich ab.
    let origin_key = load_or_create_origin_key(pool).await?;
    let origin = BackupOrigin {
        alg: ORIGIN_ALG.to_string(),
        key_id: origin_key_id(&origin_key),
        mac: origin_mac(&origin_key, &content_value)?,
    };
    let file = BackupFile {
        content: content_value,
        sha256: sha256.clone(),
        origin: Some(origin),
    };
    let file_bytes = encode_backup(&file, MAX_BACKUP_FILE_BYTES as usize)?;

    // Only publish a complete file. The unique suffix permits concurrent backups.
    let stamp = chrono::Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let id = uuid::Uuid::new_v4();
    let path = directory.join(format!("{FILE_PREFIX}{stamp}-{id}{FILE_SUFFIX}"));
    let temporary = path.with_extension("tmp");
    // Nur für den Nutzer lesbar (0600): auch ohne Geheimnisse enthält eine Sicherung Einstellungen, Verlauf, Loyalty.
    let mut open_options = tokio::fs::OpenOptions::new();
    open_options.write(true).create_new(true);
    #[cfg(unix)]
    open_options.mode(0o600);
    let mut output = open_options
        .open(&temporary)
        .await
        .map_err(|e| IpcError::io(format!("could not create backup file: {e}")))?;
    let written = async {
        output.write_all(&file_bytes).await?;
        output.sync_all().await?;
        drop(output);
        tokio::fs::rename(&temporary, &path).await
    }
    .await;
    if let Err(err) = written {
        let _ = tokio::fs::remove_file(&temporary).await;
        return Err(IpcError::io(format!("could not write backup file: {err}")));
    }

    Ok(BackupInfoDto {
        path: path.to_string_lossy().into_owned(),
        created_at: meta.created_at,
        sha256,
        size_bytes: file_bytes.len() as u64,
        version: meta.app_version,
        include_secrets: Some(options.include_secrets),
    })
}

#[tauri::command]
pub async fn backup_list(state: State<'_, AppState>) -> Result<Vec<BackupInfoDto>, IpcError> {
    let dir = state.paths.backup.clone();
    let mut out: Vec<BackupInfoDto> = Vec::new();
    // Fehlendes Verzeichnis = ehrlich leere Liste (kein Fehler).
    let Ok(mut rd) = tokio::fs::read_dir(&dir).await else {
        return Ok(out);
    };
    while let Ok(Some(entry)) = rd.next_entry().await {
        let Ok(ft) = entry.file_type().await else {
            continue;
        };
        if !ft.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with(FILE_PREFIX) || !name.ends_with(FILE_SUFFIX) {
            continue;
        }
        let path = entry.path();
        // Größen-Cap VOR dem Lesen (Befund 11.11.) — die Liste darf nicht den
        // ganzen Prozess aufblähen, nur weil eine fremde Riesendatei im
        // Backup-Verzeichnis liegt.
        match tokio::fs::metadata(&path).await {
            Ok(meta) if meta.len() > MAX_BACKUP_FILE_BYTES => {
                tracing::warn!(
                    %name,
                    size = meta.len(),
                    "backup: Datei über Größenlimit übersprungen"
                );
                continue;
            }
            Ok(_) => {}
            Err(e) => {
                tracing::warn!(%name, %e, "backup: Dateigröße nicht lesbar");
                continue;
            }
        }
        match tokio::fs::read(&path).await {
            Ok(bytes) => match serde_json::from_slice::<BackupFile>(&bytes) {
                Ok(file) => {
                    let meta = file
                        .content
                        .get("meta")
                        .cloned()
                        .and_then(|v| serde_json::from_value::<BackupMeta>(v).ok());
                    match meta {
                        Some(meta) => out.push(BackupInfoDto {
                            path: path.to_string_lossy().into_owned(),
                            created_at: meta.created_at,
                            sha256: file.sha256,
                            size_bytes: bytes.len() as u64,
                            version: meta.app_version,
                            include_secrets: Some(meta.include_secrets),
                        }),
                        None => {
                            tracing::warn!(%name, "backup: Datei ohne gültige Meta übersprungen")
                        }
                    }
                }
                Err(e) => tracing::warn!(%name, %e, "backup: unlesbare Datei übersprungen"),
            },
            Err(e) => tracing::warn!(%name, %e, "backup: Datei nicht lesbar"),
        }
    }
    // Neueste zuerst (RFC3339-Zeitstempel sind lexikografisch sortierbar).
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(out)
}

/// Löscht EINE Sicherungsdatei (Rotation der automatischen Wochen-Backups).
///
/// Strenger als der reine Pfad-Guard, weil hier etwas Unwiderrufliches passiert: Der Pfad muss
/// (nach Auflösen von Symlinks) DIREKT im Backup-Verzeichnis liegen — keine Unterordner — und den
/// Dateinamen der App tragen (`cactus-backup-*.json`). Fremde Dateien im Ordner bleiben unberührt.
async fn delete_backup_file(dir: &Path, raw: &str) -> Result<(), IpcError> {
    let target = resolve_within_backup(dir, raw)?;
    let base_dir = std::fs::canonicalize(dir)
        .map_err(|e| IpcError::io(format!("backup directory not accessible: {e}")))?;
    if target.parent() != Some(base_dir.as_path()) {
        return Err(IpcError::validation(
            "only files directly inside the backup directory can be deleted",
        ));
    }
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    if !name.starts_with(FILE_PREFIX) || !name.ends_with(FILE_SUFFIX) {
        return Err(IpcError::validation(
            "not a CactusStreamBot backup file name",
        ));
    }
    let meta = tokio::fs::metadata(&target)
        .await
        .map_err(|e| IpcError::not_found(format!("backup file not found: {e}")))?;
    if !meta.is_file() {
        return Err(IpcError::validation("not a regular file"));
    }
    tokio::fs::remove_file(&target)
        .await
        .map_err(|e| IpcError::io(format!("backup file could not be deleted: {e}")))?;
    tracing::info!(%name, "backup: Sicherung gelöscht (Rotation)");
    Ok(())
}

#[tauri::command]
pub async fn backup_delete(path: String, state: State<'_, AppState>) -> Result<(), IpcError> {
    delete_backup_file(&state.paths.backup, &path).await
}

#[tauri::command]
pub async fn backup_verify(
    path: String,
    state: State<'_, AppState>,
) -> Result<BackupVerifyResultDto, IpcError> {
    verify_backup(db::pool()?, &state.paths.backup, &path).await
}

async fn verify_backup(
    pool: &SqlitePool,
    directory: &Path,
    path: &str,
) -> Result<BackupVerifyResultDto, IpcError> {
    let target = resolve_within_backup(directory, path)?;
    let file = read_backup_file(&target).await?;
    let mut errors: Vec<String> = Vec::new();
    let sha256 = recompute_sha256(&file.content)?;
    if !checksum_ok(&file)? {
        errors.push("checksum mismatch — file was modified or corrupted".to_string());
    }
    match file
        .content
        .get("meta")
        .cloned()
        .and_then(|v| serde_json::from_value::<BackupMeta>(v).ok())
    {
        None => errors.push("meta block missing or invalid".to_string()),
        Some(meta) => {
            if meta.app != APP_ID {
                errors.push(format!("unexpected app id: {}", meta.app));
            }
            if meta.format_version == 0 || meta.format_version > FORMAT_VERSION {
                errors.push(format!(
                    "unsupported format version: {}",
                    meta.format_version
                ));
            }
        }
    }
    match file.content.get("tables").and_then(|t| t.as_object()) {
        None => errors.push("tables block missing".to_string()),
        Some(obj) => {
            for name in obj.keys() {
                if !BACKUP_TABLES.contains(&name.as_str()) {
                    errors.push(format!("unknown table in backup: {name}"));
                }
            }
        }
    }
    // Herkunft prüfen (Befund 13.11.). Ein ungültiger MAC ist ein Fehler
    // (ok=false); ein fehlender MAC (Altbackup) ist KEIN Fehler, wird aber als
    // "absent" gemeldet — die UI sagt ehrlich „Herkunft ungeprüft".
    let origin = origin_of(pool, &file).await?;
    if origin == OriginStatus::Invalid {
        errors.push("origin invalid — backup was not signed by this installation".to_string());
    }
    Ok(BackupVerifyResultDto {
        ok: errors.is_empty(),
        sha256,
        errors,
        origin: origin.as_str().to_string(),
    })
}

type SqliteQuery<'q> = sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments<'q>>;

/// JSON-Wert typgetreu binden (Array/Object → JSON-TEXT, wie das Schema sie
/// speichert). Werte werden immer GEBUNDEN — nie in SQL interpoliert.
fn bind_json_value<'q>(q: SqliteQuery<'q>, value: &'q serde_json::Value) -> SqliteQuery<'q> {
    use serde_json::Value;
    match value {
        Value::Null => q.bind(None::<i64>),
        Value::Bool(b) => q.bind(if *b { 1i64 } else { 0i64 }),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                q.bind(i)
            } else if let Some(f) = n.as_f64() {
                q.bind(f)
            } else {
                q.bind(None::<i64>)
            }
        }
        Value::String(s) => q.bind(s.as_str()),
        other => q.bind(other.to_string()),
    }
}

/// Restore one table on the transaction shared by its foreign-key group.
async fn restore_table_on_connection(
    connection: &mut SqliteConnection,
    table: &str,
    rows: &[serde_json::Value],
    policy: &str,
) -> Result<(usize, usize), IpcError> {
    let col_rows = sqlx::query(&format!("PRAGMA table_info({table})"))
        .fetch_all(&mut *connection)
        .await
        .map_err(db_err)?;
    let mut columns: Vec<String> = Vec::new();
    for r in col_rows {
        columns.push(r.try_get::<String, _>("name").map_err(db_err)?);
    }
    if columns.is_empty() {
        return Err(IpcError::unknown(format!("table {table} has no columns")));
    }

    let conflict = if policy == "preserve" {
        " ON CONFLICT DO NOTHING"
    } else {
        ""
    };
    if policy == "replace" {
        sqlx::query(&format!("DELETE FROM {table}"))
            .execute(&mut *connection)
            .await
            .map_err(db_err)?;
    }
    let mut restored = 0usize;
    let mut skipped = 0usize;
    for row in rows {
        let obj = row
            .as_object()
            .ok_or_else(|| IpcError::validation(format!("{table}: expected a row object")))?;
        let cols: Vec<&String> = columns
            .iter()
            .filter(|c| obj.contains_key(c.as_str()))
            .collect();
        if cols.is_empty() {
            return Err(IpcError::validation(format!(
                "{table}: row has no known columns"
            )));
        }
        let col_list = cols
            .iter()
            .map(|c| c.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        let placeholders = vec!["?"; cols.len()].join(", ");
        let sql = format!("INSERT INTO {table} ({col_list}) VALUES ({placeholders}){conflict}");
        let mut q = sqlx::query(&sql);
        for c in &cols {
            q = bind_json_value(q, &obj[c.as_str()]);
        }
        let res = q
            .execute(&mut *connection)
            .await
            .map_err(|e| IpcError::io(format!("row insert failed: {e}")))?;
        if res.rows_affected() == 0 {
            skipped += 1;
        } else {
            restored += 1;
        }
    }
    Ok((restored, skipped))
}

/// Backup-Passwort und Ziel-Tresor prüfen, BEVOR irgendetwas geschrieben wird:
/// Ein Tippfehler darf nicht schon Einstellungen ersetzt haben. Liefert den
/// Schlüssel des Backup-Containers. Die UI erkennt die `backup-…`-Marken.
async fn open_backup_secrets(
    pool: &SqlitePool,
    secrets: &BackupSecrets,
    password: &str,
) -> Result<Zeroizing<Vec<u8>>, IpcError> {
    // (Befund 11.11.) Mitgereisten Sperrzustand verwerfen: Das Verifier-Bundle
    // trägt seit der Rate-Limit-Persistenz optionale Felder `fails`/
    // `locked_until_ms`. Ein fremdes Backup darf keine Sperre einschleppen —
    // der Restore muss auch dann funktionieren, wenn das Export-Gerät zum
    // Zeitpunkt des Backups gerade gesperrt war.
    let bundle = serde_json::from_str::<VerifierBundle>(&secrets.verifier)
        .map_err(|e| {
            IpcError::validation(format!(
                "secrets: verifier corrupt ({e}) — restore aborted, nothing was changed"
            ))
        })?
        .without_rate_state();
    // Passwortprüfung GEGEN DEN CONTAINER — nie mit unbekanntem Schlüssel
    // importieren (§20). Läuft in `spawn_blocking` (Befund 11.11.), wie alle
    // Argon2id-Ableitungen.
    let backup_master =
        crypto::verify_and_derive_blocking(bundle, Zeroizing::new(password.to_string()))
            .await
            .ok_or_else(|| {
                IpcError::validation("backup-wrong-password: restore aborted, nothing was changed")
            })?;
    let _operation = VAULT_OPERATIONS.read().await;
    if security_enabled(pool).await? && !vault().is_unlocked() {
        return Err(IpcError::validation(
            "backup-vault-locked: restore aborted, nothing was changed",
        ));
    }
    Ok(backup_master)
}

async fn import_secrets(
    pool: &SqlitePool,
    secrets: &BackupSecrets,
    backup_master: Zeroizing<Vec<u8>>,
    preserve: bool,
    report: &mut RestoreReportDto,
) {
    let _operation = VAULT_OPERATIONS.write().await;
    let enabled: bool =
        match sqlx::query_scalar::<_, i64>("SELECT enabled FROM security_meta WHERE id = 1")
            .fetch_optional(pool)
            .await
        {
            Ok(Some(v)) => v != 0,
            Ok(None) => false,
            Err(e) => {
                report
                    .failed
                    .push(format!("secrets: security state unreadable ({e})"));
                return;
            }
        };
    let master_opt = if enabled { vault().master_copy() } else { None };
    if enabled && master_opt.is_none() {
        report
            .skipped
            .push("secrets: app security is locked — unlock and restore again".to_string());
        return;
    }
    let mut prepared = Vec::new();
    for entry in &secrets.entries {
        if !crate::security::registry::is_registered(&entry.key) {
            // Dieselbe Invariante wie der IPC-Schreibpfad
            // (security_encrypt_secret): NUR registrierte Secret-Keys. Ohne sie
            // konnte ein fremd erzeugtes Backup beliebige Zeilen in secret_meta
            // schmuggeln (Befund 11.11.) — der Restore prüft die Herkunft des
            // Containers nicht kryptografisch.
            report
                .failed
                .push(format!("secrets: {} — unregistered secret key", entry.key));
            continue;
        }
        if entry.version != SECRET_VERSION_AES_GCM {
            report.failed.push(format!(
                "secrets: {} — unsupported entry version {}",
                entry.key, entry.version
            ));
            continue;
        }
        let plaintext = match (
            crypto::b64_decode(&entry.salt),
            crypto::b64_decode(&entry.nonce),
            crypto::b64_decode(&entry.ciphertext),
        ) {
            (Ok(salt), Ok(nonce), Ok(ct)) => {
                // Ableitung je Entry im Blocking-Pool (Befund 11.11.).
                match crypto::derive_key_blocking(backup_master.clone(), salt).await {
                    Ok(entry_key) => match crypto::aes_decrypt(&entry_key, &nonce, &ct) {
                        Ok(pt) => pt,
                        Err(_) => {
                            report
                                .failed
                                .push(format!("secrets: {} — decryption failed", entry.key));
                            continue;
                        }
                    },
                    Err(_) => {
                        report
                            .failed
                            .push(format!("secrets: {} — key derivation failed", entry.key));
                        continue;
                    }
                }
            }
            _ => {
                report
                    .failed
                    .push(format!("secrets: {} — invalid encoding", entry.key));
                continue;
            }
        };
        // Für den lokalen Bestand NEU verschlüsseln (v1) oder — bei
        // deaktivierter App-Sicherheit — ehrlich unverschlüsselt (v0) speichern.
        let dto: EncryptedSecretDto = match &master_opt {
            Some(master) => match encrypt_bundle_v1(&entry.key, &plaintext, master.clone()).await {
                Ok(d) => d,
                Err(e) => {
                    report.failed.push(format!("secrets: {} — {e}", entry.key));
                    continue;
                }
            },
            None => encrypt_bundle_v0(&entry.key, &plaintext),
        };
        prepared.push(dto);
    }
    if prepared.is_empty() {
        return;
    }
    let result = async {
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(db_err)?;
        let mut imported = 0;
        for dto in &prepared {
            if preserve {
                imported += usize::from(insert_missing_secret(&mut *tx, dto).await?);
            } else {
                upsert_secret_row(&mut *tx, dto).await?;
                imported += 1;
            }
        }
        tx.commit().await.map_err(db_err)?;
        Ok::<_, IpcError>(imported)
    }
    .await;
    match result {
        Ok(imported) => {
            report
                .restored
                .push(format!("secrets: {imported} imported"));
            if imported < prepared.len() {
                report
                    .skipped
                    .push(format!("secrets: {} preserved", prepared.len() - imported));
            }
        }
        Err(err) => report.failed.push(format!("secrets: {err}")),
    }
}

/// Zugangsdaten wieder an ihren Platz im TTS-Blob setzen (Gegenstück zu `take_blob_credentials`).
fn put_blob_credentials(
    blob: &mut serde_json::Value,
    taken: Vec<(&'static str, serde_json::Value)>,
) {
    for (path, value) in taken {
        let mut segments = path.split('.').skip(1).collect::<Vec<_>>();
        let Some(field) = segments.pop() else {
            continue;
        };
        let mut node = &mut *blob;
        for segment in segments {
            if !node.is_object() {
                break;
            }
            node = node
                .as_object_mut()
                .expect("checked above")
                .entry(segment)
                .or_insert_with(|| serde_json::json!({}));
        }
        if let Some(object) = node.as_object_mut() {
            object.insert(field.to_string(), value);
        }
    }
}

/// Beim vollständigen Ersetzen überleben die lokalen Zugangsdaten: Sie standen nie in der Sicherung.
fn keep_local_credentials(incoming: &mut Vec<serde_json::Value>, local: &[serde_json::Value]) {
    for row in local {
        let Some(key) = setting_key(row) else {
            continue;
        };
        if is_credential_row(key) {
            incoming.retain(|candidate| setting_key(candidate) != Some(key));
            incoming.push(row.clone());
        } else if key == TTS_SETTINGS_KEY {
            let Some(mut local_blob) = setting_value(row) else {
                continue;
            };
            let credentials = take_blob_credentials(&mut local_blob);
            if credentials.is_empty() {
                continue;
            }
            match incoming
                .iter_mut()
                .find(|candidate| setting_key(candidate) == Some(key))
            {
                Some(candidate) => {
                    if let Some(mut blob) = setting_value(candidate) {
                        put_blob_credentials(&mut blob, credentials);
                        candidate["value"] = serde_json::Value::String(blob.to_string());
                    } else {
                        *candidate = row.clone();
                    }
                }
                None => incoming.push(row.clone()),
            }
        }
    }
}

/// Die erlaubten Stimmfelder aus `incoming` über `base` legen; `None` = nichts Erlaubtes enthalten.
fn merge_untrusted_tts(
    base: serde_json::Value,
    incoming: &serde_json::Value,
) -> Option<serde_json::Value> {
    let mut merged = if base.is_object() {
        base
    } else {
        serde_json::json!({})
    };
    let mut changed = false;
    for &(provider, fields) in UNTRUSTED_TTS_VOICE_FIELDS {
        for &field in fields {
            let Some(value) = incoming
                .get("providers")
                .and_then(|providers| providers.get(provider))
                .and_then(|settings| settings.get(field))
                .filter(|value| value.is_string() || value.is_number())
            else {
                continue;
            };
            put_blob_value(&mut merged, &["providers", provider, field], value.clone());
            changed = true;
        }
    }
    changed.then_some(merged)
}

/// Wert unter einem Pfad setzen; fehlende oder falsch getypte Zwischenstufen werden zu Objekten.
fn put_blob_value(node: &mut serde_json::Value, path: &[&str], value: serde_json::Value) {
    let Some((head, rest)) = path.split_first() else {
        *node = value;
        return;
    };
    if !node.is_object() {
        *node = serde_json::json!({});
    }
    if let Some(object) = node.as_object_mut() {
        let child = object.entry(*head).or_insert(serde_json::Value::Null);
        put_blob_value(child, rest, value);
    }
}

async fn local_settings_rows(
    connection: &mut SqliteConnection,
) -> Result<Vec<serde_json::Value>, IpcError> {
    let rows = sqlx::query("SELECT * FROM settings")
        .fetch_all(connection)
        .await
        .map_err(db_err)?;
    Ok(rows.iter().map(row_to_json).collect())
}

/// Die `settings`-Tabelle braucht je Zeile eine Vertrauensentscheidung. Ungeprüfte Sicherungen löschen nichts:
/// "replace" überschreibt nur die erlaubten Einträge, die sie mitbringen.
async fn restore_settings_on_connection(
    connection: &mut SqliteConnection,
    rows: &[serde_json::Value],
    policy: &str,
    trust: RestoreTrust,
) -> Result<(usize, usize), IpcError> {
    if trust == RestoreTrust::Full {
        let mut rows = rows.to_vec();
        if policy == "replace" {
            let local = local_settings_rows(connection).await?;
            keep_local_credentials(&mut rows, &local);
        }
        return restore_table_on_connection(connection, "settings", &rows, policy).await;
    }

    let conflict = if policy == "replace" {
        "DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms"
    } else {
        "DO NOTHING"
    };
    let sql = format!(
        "INSERT INTO settings (key, value, updated_at_ms) VALUES (?1, ?2, ?3) ON CONFLICT(key) {conflict}"
    );
    let mut restored = 0usize;
    let mut skipped = 0usize;
    for row in rows {
        let (Some(key), Some(incoming)) = (setting_key(row), setting_value(row)) else {
            return Err(IpcError::validation(
                "settings: expected a key with a JSON text value",
            ));
        };
        let value = if key == TTS_SETTINGS_KEY {
            let local: Option<String> =
                sqlx::query_scalar("SELECT value FROM settings WHERE key = ?1")
                    .bind(key)
                    .fetch_optional(&mut *connection)
                    .await
                    .map_err(db_err)?;
            let base = match local {
                // Ein unlesbarer lokaler Stand wird nicht mit fremden Daten überschrieben.
                Some(raw) => match serde_json::from_str(&raw) {
                    Ok(base) if policy == "replace" => base,
                    _ => {
                        skipped += 1;
                        continue;
                    }
                },
                None => serde_json::json!({}),
            };
            match merge_untrusted_tts(base, &incoming) {
                Some(merged) => merged,
                None => continue,
            }
        } else if UNTRUSTED_RESTORE_SETTINGS.contains(&key) {
            incoming
        } else {
            continue;
        };
        let updated_at = row
            .get("updated_at_ms")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(0);
        let result = sqlx::query(&sql)
            .bind(key)
            .bind(value.to_string())
            .bind(updated_at)
            .execute(&mut *connection)
            .await
            .map_err(|e| IpcError::io(format!("row insert failed: {e}")))?;
        if result.rows_affected() == 0 {
            skipped += 1;
        } else {
            restored += 1;
        }
    }
    Ok((restored, skipped))
}

/// Stellt alle bekannten Tabellen in FK-sicherer Reihenfolge wieder her.
///
const FOREIGN_KEY_GROUPS: &[&[&str]] = &[
    &["commands", "command_aliases"],
    &["sounds", "reward_mappings"],
    &["session_recap", "events", "viewer_samples"],
    &["giveaways", "giveaway_entries"],
    &["polls", "poll_options", "poll_votes"],
    &["predictions", "prediction_outcomes"],
];

async fn restore_group(
    pool: &SqlitePool,
    group: &[&str],
    tables: &std::collections::BTreeMap<String, Vec<serde_json::Value>>,
    policy: &str,
    trust: RestoreTrust,
) -> Result<RestoreReportDto, IpcError> {
    if policy == "replace"
        && tables.contains_key(group[0])
        && group.iter().any(|table| !tables.contains_key(*table))
    {
        return Err(IpcError::validation(
            "replace requires all dependent tables",
        ));
    }
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(db_err)?;
    let mut result = RestoreReportDto::default();
    for &table in group {
        let Some(rows) = tables.get(table) else {
            continue;
        };
        let (restored, skipped) = if table == "settings" {
            restore_settings_on_connection(&mut tx, rows, policy, trust).await?
        } else {
            restore_table_on_connection(&mut tx, table, rows, policy).await?
        };
        if restored > 0 || policy == "replace" {
            result.restored.push(format!("{table}: {restored} rows"));
        } else if skipped == 0 {
            result.skipped.push(format!("{table}: empty"));
        }
        if skipped > 0 {
            result
                .skipped
                .push(format!("{table}: {skipped} rows (already present)"));
        }
    }
    tx.commit().await.map_err(db_err)?;
    Ok(result)
}

/// Commit foreign-key groups independently, in parent-before-child order.
async fn restore_tables_ordered(
    pool: &SqlitePool,
    tables: &std::collections::BTreeMap<String, Vec<serde_json::Value>>,
    policy: &str,
    trust: RestoreTrust,
    report: &mut RestoreReportDto,
) {
    for &table in BACKUP_TABLES {
        let group = FOREIGN_KEY_GROUPS
            .iter()
            .find(|group| group.contains(&table));
        if group.is_some_and(|group| group[0] != table) {
            continue;
        }
        let singleton = [table];
        let group = group.copied().unwrap_or(&singleton);
        if !group.iter().any(|table| tables.contains_key(*table)) {
            continue;
        }
        match restore_group(pool, group, tables, policy, trust).await {
            Ok(result) => {
                report.restored.extend(result.restored);
                report.skipped.extend(result.skipped);
            }
            Err(e) => report.failed.push(format!("{}: {e}", group.join(", "))),
        }
    }
    for table in tables.keys() {
        if !BACKUP_TABLES.contains(&table.as_str()) {
            report
                .failed
                .push(format!("{table}: not a known table — skipped"));
        }
    }
}

#[tauri::command]
pub async fn backup_restore(
    args: BackupRestoreArgs,
    state: State<'_, AppState>,
) -> Result<RestoreReportDto, IpcError> {
    restore_backup(db::pool()?, &state.paths.backup, args).await
}

/// Alles entfernen oder entschärfen, was eine ungeprüfte Sicherung nicht entscheiden darf.
fn restrict_untrusted_tables(
    tables: &mut std::collections::BTreeMap<String, Vec<serde_json::Value>>,
    report: &mut RestoreReportDto,
) {
    for key in strip_settings(tables, |key| {
        key != TTS_SETTINGS_KEY && !UNTRUSTED_RESTORE_SETTINGS.contains(&key)
    }) {
        report.skipped.push(format!(
            "settings: {key} not restored — backup has no origin signature from this installation"
        ));
    }
    if tables.contains_key("settings")
        && tables["settings"]
            .iter()
            .any(|row| setting_key(row) == Some(TTS_SETTINGS_KEY))
    {
        report.skipped.push(
            "settings: tts.settings only voices restored — endpoint, provider, permissions and secrets stay local"
                .to_string(),
        );
    }
    if let Some(actions) = tables.get_mut("actions").filter(|rows| !rows.is_empty()) {
        for row in actions
            .iter_mut()
            .filter_map(serde_json::Value::as_object_mut)
        {
            row.insert("enabled".to_string(), serde_json::Value::from(0));
        }
        report.skipped.push(
            "actions: imported actions are switched off — check them before enabling".to_string(),
        );
    }
}

async fn restore_backup(
    pool: &SqlitePool,
    directory: &Path,
    args: BackupRestoreArgs,
) -> Result<RestoreReportDto, IpcError> {
    if args.policy != "preserve" && args.policy != "replace" {
        return Err(IpcError::validation(format!(
            "unknown policy: {} (expected preserve|replace)",
            args.policy
        )));
    }
    let target = resolve_within_backup(directory, &args.path)?;
    let file = read_backup_file(&target).await?;
    // Integrität ZUERST (§06): beschädigtes Backup wird NICHT wiederhergestellt.
    if !checksum_ok(&file)? {
        return Err(IpcError::validation(
            "checksum mismatch — restore aborted, nothing was changed",
        ));
    }
    let content: BackupContent = serde_json::from_value(file.content.clone())
        .map_err(|e| IpcError::validation(format!("backup content invalid: {e}")))?;
    if content.meta.app != APP_ID {
        return Err(IpcError::validation(format!(
            "unexpected app id: {}",
            content.meta.app
        )));
    }
    if content.meta.format_version == 0 || content.meta.format_version > FORMAT_VERSION {
        return Err(IpcError::validation(format!(
            "unsupported format version: {}",
            content.meta.format_version
        )));
    }

    let mut report = RestoreReportDto::default();

    // Herkunft prüfen (Befund 13.11.) — VOR dem Import, damit das Ergebnis
    // ehrlich ist. Ein UNGÜLTIGER MAC bricht ab (fremde Datei mit passender
    // Selbst-Checksumme wird nicht mehr akzeptiert). Ein FEHLENDER MAC
    // (Altbackup) bleibt importierbar, meldet aber "absent" + einen Hinweis.
    let origin = origin_of(pool, &file).await?;
    report.origin = origin.as_str().to_string();
    let trust = match origin {
        OriginStatus::Verified => RestoreTrust::Full,
        OriginStatus::Absent | OriginStatus::Legacy => RestoreTrust::Restricted,
        OriginStatus::Invalid => {
            return Err(IpcError::validation(
                "origin invalid — restore aborted, nothing was changed",
            ));
        }
    };

    let mut tables = content.tables.clone();
    for key in strip_settings(&mut tables, is_credential_row) {
        report
            .skipped
            .push(format!("settings: {key} is never restored from a backup"));
    }
    if trust == RestoreTrust::Restricted {
        restrict_untrusted_tables(&mut tables, &mut report);
    }

    // Ohne Passwort ist es ein bewusster Import ohne Zugangsdaten.
    let backup_master = match (&content.secrets, args.password.as_deref()) {
        (Some(secrets), Some(password)) if trust == RestoreTrust::Full && !password.is_empty() => {
            Some(open_backup_secrets(pool, secrets, password).await?)
        }
        _ => None,
    };

    // FK-sichere Reihenfolge + ehrliche Meldung unbekannter Tabellen.
    restore_tables_ordered(pool, &tables, &args.policy, trust, &mut report).await;
    match &content.secrets {
        Some(_) if trust == RestoreTrust::Restricted => report.skipped.push(
            "secrets: not restored — backup has no origin signature from this installation, enter the credentials again"
                .to_string(),
        ),
        Some(secrets) => match backup_master {
            Some(key) => import_secrets(pool, secrets, key, args.policy == "preserve", &mut report).await,
            None => report
                .skipped
                .push("secrets: no backup password provided".to_string()),
        },
        None => {
            if args
                .password
                .as_deref()
                .map(|p| !p.is_empty())
                .unwrap_or(false)
            {
                report
                    .skipped
                    .push("secrets: backup contains none".to_string());
            }
        }
    }
    // Medien-Manifest prüfen (Befund 13.11.): fehlende/geänderte Dateien
    // sichtbar melden, statt einen Erfolg zu behaupten. Kein Medientransport.
    verify_media_manifest(content.media.as_deref(), &mut report).await;
    Ok(report)
}

/// Prüft das Medien-Manifest gegen den lokalen Bestand (Befund 13.11.).
/// Fehlende oder geänderte Dateien landen in `failed` (sichtbare Lücke),
/// vorhandene + passende in `restored`. Die Dateien selbst werden NICHT
/// transportiert — das Manifest ist eine Bestandsaufnahme, kein Restore.
async fn verify_media_manifest(media: Option<&[MediaEntry]>, report: &mut RestoreReportDto) {
    let Some(media) = media else {
        // Altbackup ohne Manifest: ehrlich melden, dass Medien ungeprüft sind.
        report
            .skipped
            .push("media: no manifest — sound files were not verified".to_string());
        return;
    };
    if media.is_empty() {
        return;
    }
    let mut present = 0usize;
    for entry in media {
        let path = Path::new(&entry.path);
        match hash_file(path).await {
            Ok(actual) if actual.eq_ignore_ascii_case(entry.sha256.trim()) => present += 1,
            Ok(_) => report.failed.push(format!(
                "media: {} — checksum mismatch (file changed since backup)",
                entry.path
            )),
            Err(_) => report
                .failed
                .push(format!("media: {} — file missing", entry.path)),
        }
    }
    if present > 0 {
        report
            .restored
            .push(format!("media: {present} files verified"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::IpcErrorKind;

    async fn restore_table(
        pool: &SqlitePool,
        table: &str,
        rows: &[serde_json::Value],
        policy: &str,
    ) -> Result<(usize, usize), IpcError> {
        let mut tx = pool.begin().await.map_err(db_err)?;
        let result = restore_table_on_connection(&mut tx, table, rows, policy).await?;
        tx.commit().await.map_err(db_err)?;
        Ok(result)
    }

    #[test]
    fn export_limits_serialized_bytes_before_publication() {
        let file = BackupFile {
            content: serde_json::json!({"text": "Einträge"}),
            sha256: "checksum".to_owned(),
            origin: None,
        };
        let expected = serde_json::to_vec_pretty(&file).unwrap();
        assert_eq!(encode_backup(&file, expected.len()).unwrap(), expected);
        let error = encode_backup(&file, expected.len() - 1).unwrap_err();
        assert_eq!(error.kind, IpcErrorKind::Validation);
    }

    #[tokio::test]
    async fn restore_keeps_existing_parent_and_children_if_child_write_fails() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/001_initial.sql"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(
            "INSERT INTO commands (id, name) VALUES ('c', 'original');
             INSERT INTO command_aliases VALUES ('a', 'original-alias', 'c');",
        )
        .execute(&pool)
        .await
        .unwrap();
        let mut tables = std::collections::BTreeMap::from([
            (
                "commands".to_owned(),
                vec![serde_json::json!({"id": "c", "name": "replacement"})],
            ),
            (
                "command_aliases".to_owned(),
                vec![serde_json::json!({"id": "new", "alias": "alias", "command_id": "missing"})],
            ),
            (
                "settings".to_owned(),
                vec![serde_json::json!({"key": "ui", "value": "1", "updated_at_ms": 0})],
            ),
        ]);
        let mut report = RestoreReportDto::default();
        restore_tables_ordered(&pool, &tables, "replace", RestoreTrust::Full, &mut report).await;
        assert_eq!(report.failed.len(), 1);
        assert_eq!(report.restored, ["settings: 1 rows"]);

        tables.remove("command_aliases");
        restore_tables_ordered(&pool, &tables, "replace", RestoreTrust::Full, &mut report).await;
        assert!(report.failed[1].contains("requires all dependent tables"));
        let original: String = sqlx::query_scalar("SELECT name FROM commands WHERE id = 'c'")
            .fetch_one(&pool)
            .await
            .unwrap();
        let alias: String = sqlx::query_scalar("SELECT alias FROM command_aliases WHERE id = 'a'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(original, "original");
        assert_eq!(alias, "original-alias");
    }

    /// Einziges temporäres Verzeichnis je Aufruf (Prozess-PID + Zähler).
    fn unique_temp_dir(tag: &str) -> PathBuf {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir =
            std::env::temp_dir().join(format!("cactus-backup-{tag}-{}-{n}", std::process::id()));
        std::fs::create_dir_all(dir.join("inner")).expect("temp-Verzeichnisse anlegen");
        dir
    }

    #[test]
    fn resolve_within_backup_guardiert_pfad_und_leertyp() {
        let base = unique_temp_dir("resolve");
        let file = base.join("inner").join("ok.json");
        std::fs::write(&file, "{}").unwrap();
        let outside =
            std::env::temp_dir().join(format!("cactus-backup-victim-{}.json", std::process::id()));
        std::fs::write(&outside, "{}").unwrap();

        // Legitimer verschachtelter Eintrag liegt im Backup-Verzeichnis.
        let ok = resolve_within_backup(&base, "inner/ok.json")
            .expect("legitimer Pfad muss funktionieren");
        assert!(ok.starts_with(std::fs::canonicalize(&base).unwrap()));

        // Leerpfad ist ein Zustand, kein Default.
        let empty = resolve_within_backup(&base, "   ").unwrap_err();
        assert_eq!(empty.kind, IpcErrorKind::Validation);

        // Absoluter Pfad außerhalb → Validation (Ziel existiert, guardiert wird der Zielbereich).
        let esc = resolve_within_backup(&base, outside.to_str().unwrap()).unwrap_err();
        assert_eq!(esc.kind, IpcErrorKind::Validation);

        // "../"-Traversierung auf EXISTIERENDES Ziel → Validation, nicht NotFound.
        let rel = format!(
            "inner/../../{}",
            outside.file_name().unwrap().to_str().unwrap()
        );
        let trav = resolve_within_backup(&base, &rel).unwrap_err();
        assert_eq!(trav.kind, IpcErrorKind::Validation);

        // Nicht existentes Ziel → NotFound (canonicalize schlägt fehl).
        let miss = resolve_within_backup(&base, "nope.json").unwrap_err();
        assert_eq!(miss.kind, IpcErrorKind::NotFound);

        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_file(&outside);
    }

    #[cfg(unix)]
    #[test]
    fn resolve_within_backup_rejects_symlink_escape() {
        // canonicalize löst Symlinks auf — ein Link im Backup-Ordner darf nicht
        // nach draußen zeigen (Guard prüft das AUFGELOSTE Ziel).
        let base = unique_temp_dir("sym");
        let victim = std::env::temp_dir().join(format!(
            "cactus-backup-symvictim-{}.json",
            std::process::id()
        ));
        std::fs::write(&victim, "{}").unwrap();
        let link = base.join("inner").join("link.json");
        std::os::unix::fs::symlink(std::fs::canonicalize(&victim).unwrap(), &link).unwrap();

        let err = resolve_within_backup(&base, "inner/link.json").unwrap_err();
        assert_eq!(err.kind, IpcErrorKind::Validation);

        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_file(&victim);
    }

    #[tokio::test]
    async fn delete_backup_file_loescht_nur_app_dateien_direkt_im_ordner() {
        let base = unique_temp_dir("delete");
        let ok = base.join(format!("{FILE_PREFIX}2026-11-01{FILE_SUFFIX}"));
        std::fs::write(&ok, "{}").unwrap();
        let foreign = base.join("notizen.json");
        std::fs::write(&foreign, "{}").unwrap();
        let nested = base
            .join("inner")
            .join(format!("{FILE_PREFIX}nested{FILE_SUFFIX}"));
        std::fs::write(&nested, "{}").unwrap();
        let outside = std::env::temp_dir().join(format!(
            "{FILE_PREFIX}delete-victim-{}{FILE_SUFFIX}",
            std::process::id()
        ));
        std::fs::write(&outside, "{}").unwrap();

        // Fremde Datei, Unterordner und Außenpfad bleiben unangetastet.
        for raw in [
            foreign.to_str().unwrap().to_string(),
            nested.to_str().unwrap().to_string(),
            outside.to_str().unwrap().to_string(),
        ] {
            let err = delete_backup_file(&base, &raw).await.unwrap_err();
            assert_eq!(err.kind, IpcErrorKind::Validation, "{raw}");
        }
        assert!(foreign.exists() && nested.exists() && outside.exists());

        // Leer und nicht vorhanden sind eigene Zustände.
        assert_eq!(
            delete_backup_file(&base, " ").await.unwrap_err().kind,
            IpcErrorKind::Validation
        );
        assert_eq!(
            delete_backup_file(&base, "cactus-backup-fehlt.json")
                .await
                .unwrap_err()
                .kind,
            IpcErrorKind::NotFound
        );

        // Die echte Sicherung wird gelöscht (absolut und relativ).
        delete_backup_file(&base, ok.to_str().unwrap())
            .await
            .unwrap();
        assert!(!ok.exists());
        let again = base.join(format!("{FILE_PREFIX}2026-11-08{FILE_SUFFIX}"));
        std::fs::write(&again, "{}").unwrap();
        delete_backup_file(&base, again.file_name().unwrap().to_str().unwrap())
            .await
            .unwrap();
        assert!(!again.exists());

        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_file(&outside);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn delete_backup_file_folgt_keinem_symlink_nach_aussen() {
        let base = unique_temp_dir("delsym");
        let victim = std::env::temp_dir().join(format!(
            "{FILE_PREFIX}delsymvictim-{}{FILE_SUFFIX}",
            std::process::id()
        ));
        std::fs::write(&victim, "{}").unwrap();
        let link = base.join(format!("{FILE_PREFIX}link{FILE_SUFFIX}"));
        std::os::unix::fs::symlink(std::fs::canonicalize(&victim).unwrap(), &link).unwrap();

        let err = delete_backup_file(&base, link.to_str().unwrap())
            .await
            .unwrap_err();
        assert_eq!(err.kind, IpcErrorKind::Validation);
        assert!(
            victim.exists(),
            "die Zieldatei außerhalb darf nie gelöscht werden"
        );

        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_file(&victim);
    }

    #[test]
    fn zugangsdaten_zeilen_werden_aus_der_sicherung_gestrichen() {
        let mut tables = std::collections::BTreeMap::new();
        tables.insert(
            "settings".to_string(),
            vec![
                serde_json::json!({"key": "songrequests.lastfmApiKey", "value": "\"k\""}),
                serde_json::json!({"key": "tts.providers.piper.token", "value": "\"t\""}),
                serde_json::json!({"key": "obs.password", "value": "\"p\""}),
                serde_json::json!({"key": "alerts.types", "value": "{}"}),
            ],
        );
        let removed = strip_settings(&mut tables, is_credential_row);
        assert_eq!(
            removed,
            [
                "songrequests.lastfmApiKey",
                "tts.providers.piper.token",
                "obs.password"
            ]
        );
        let left: Vec<_> = tables["settings"].iter().filter_map(setting_key).collect();
        assert_eq!(left, vec!["alerts.types"]);
    }

    fn sample_file() -> BackupFile {
        let content =
            serde_json::json!({ "meta": { "app": APP_ID }, "tables": { "settings": [] } });
        let sha = crypto::sha256_hex(&serde_json::to_vec(&content).unwrap());
        BackupFile {
            content,
            sha256: sha,
            origin: None,
        }
    }

    #[test]
    fn checksum_ok_erkennt_manipulation() {
        let file = sample_file();
        assert!(
            checksum_ok(&file).unwrap(),
            "unveränderter Container muss passen"
        );

        let mut tampered = file.clone();
        tampered.content["meta"] = serde_json::json!({ "app": "evil" });
        assert!(
            !checksum_ok(&tampered).unwrap(),
            "veränderter Inhalt muss die Checksumme brechen"
        );

        let mut wrong_hash = file.clone();
        wrong_hash.sha256 = "00".repeat(32);
        assert!(
            !checksum_ok(&wrong_hash).unwrap(),
            "falsche gespeicherte Summe muss scheitern"
        );
    }

    #[tokio::test]
    async fn restore_table_preserve_und_replace_semantik() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory sqlite");
        // Settings-Schema aus Migration 001 (Spaltennamen identisch — restore_table
        // liest sie selbst über PRAGMA).
        sqlx::query(
            "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at_ms INTEGER NOT NULL)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let rows = vec![
            serde_json::json!({ "key": "a", "value": "1", "updated_at_ms": 1 }),
            serde_json::json!({ "key": "b", "value": "2", "updated_at_ms": 2, "unknown_col": true }),
        ];

        // preserve: Erstdurchlauf setzt komplett; unbekannte Spalte wird ignoriert.
        let (restored, skipped) = restore_table(&pool, "settings", &rows, "preserve")
            .await
            .unwrap();
        assert_eq!((restored, skipped), (2, 0));
        // Zweiter Durchlauf: Bestand bleibt (INSERT OR IGNORE), nichts überschrieben.
        let (restored2, skipped2) = restore_table(&pool, "settings", &rows, "preserve")
            .await
            .unwrap();
        assert_eq!((restored2, skipped2), (0, 2));
        let v: String = sqlx::query("SELECT value FROM settings WHERE key='a'")
            .fetch_one(&pool)
            .await
            .unwrap()
            .try_get("value")
            .unwrap();
        assert_eq!(v, "1", "preserve darf Bestandswerte nicht überschreiben");

        // replace: Löscht den Bestand und setzt nur die neuen Zeilen.
        let changed = vec![serde_json::json!({ "key": "a", "value": "NEU", "updated_at_ms": 3 })];
        let (restored3, _) = restore_table(&pool, "settings", &changed, "replace")
            .await
            .unwrap();
        assert_eq!(restored3, 1);
        let count: i64 = sqlx::query("SELECT COUNT(*) AS c FROM settings")
            .fetch_one(&pool)
            .await
            .unwrap()
            .try_get("c")
            .unwrap();
        assert_eq!(count, 1, "replace muss Zeile b entfernt haben");

        // Unbekannte Tabelle → Fehler, nie stiller Erfolg (§06).
        let err = restore_table(&pool, "nope", &rows, "preserve")
            .await
            .unwrap_err();
        assert_eq!(err.kind, IpcErrorKind::Unknown);

        pool.close().await;
    }

    /// Audit-Fix 11.11. (kritisch): restore_tables_ordered MUSS die
    /// BACKUP_TABLES-Reihenfolge (Eltern vor Kindern) einhalten — ein BTreeMap
    /// iteriert alphabetisch (`command_aliases` VOR `commands`), dann würde das
    /// replace-DELETE der Eltern die gerade restaurierten Kinder via
    /// ON DELETE CASCADE wieder löschen.
    #[tokio::test]
    async fn restore_tables_ordered_haelt_fk_reihenfolge_ein() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        // Eltern/Kind-Auszug aus migrations/001_initial.sql (gleiche FK-Form).
        sqlx::query(
            "CREATE TABLE commands (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                response TEXT NOT NULL DEFAULT ''
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "CREATE TABLE command_aliases (
                id TEXT PRIMARY KEY,
                alias TEXT NOT NULL UNIQUE,
                command_id TEXT NOT NULL REFERENCES commands(id) ON DELETE CASCADE
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        // sqlx setzt foreign_keys=ON per Default; explizit zur Absicherung.
        sqlx::query("PRAGMA foreign_keys = ON")
            .execute(&pool)
            .await
            .unwrap();

        let mut tables = std::collections::BTreeMap::new();
        // BTreeMap sortiert selbst alphabetisch — die Reihenfolge im Test
        // entspricht also genau dem alten Fehlerbild.
        tables.insert(
            "commands".to_string(),
            vec![serde_json::json!({ "id": "c1", "name": "hi", "response": "hello" })],
        );
        tables.insert(
            "command_aliases".to_string(),
            vec![serde_json::json!({ "id": "a1", "alias": "h", "command_id": "c1" })],
        );

        let mut report = RestoreReportDto::default();
        restore_tables_ordered(&pool, &tables, "replace", RestoreTrust::Full, &mut report).await;
        assert!(
            report.failed.is_empty(),
            "unerwartete Fehler: {:?}",
            report.failed
        );

        let commands: i64 = sqlx::query("SELECT COUNT(*) AS c FROM commands")
            .fetch_one(&pool)
            .await
            .unwrap()
            .try_get("c")
            .unwrap();
        let aliases: i64 = sqlx::query("SELECT COUNT(*) AS c FROM command_aliases")
            .fetch_one(&pool)
            .await
            .unwrap()
            .try_get("c")
            .unwrap();
        assert_eq!(commands, 1, "Elternzeile muss wiederhergestellt sein");
        assert_eq!(
            aliases, 1,
            "Kindzeile darf nicht vom CASCADE-DELETE des Elternteils geschluckt werden"
        );

        pool.close().await;
    }

    // ------------------------------- Herkunft + Medien-Manifest (13.11.)

    /// In-Memory-DB mit dem vollen Schema (secret_meta für den Herkunftsschlüssel).
    async fn origin_pool() -> SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/001_initial.sql"))
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    #[tokio::test]
    async fn herkunftsschluessel_wird_einmal_erzeugt_und_bleibt_stabil() {
        let pool = origin_pool().await;
        // App-Sicherheit aus → v0-Speicherung, kein Vault nötig.
        let first = load_or_create_origin_key(&pool).await.unwrap();
        let second = load_or_create_origin_key(&pool).await.unwrap();
        assert_eq!(
            *first, *second,
            "derselbe Installationsschlüssel muss bleiben"
        );
        assert_eq!(first.len(), crypto::KEY_LEN);
        // Der Schlüssel liegt unter dem UNregistrierten Key in secret_meta.
        let stored: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM secret_meta WHERE key = ?1")
            .bind(ORIGIN_KEY_SECRET)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(stored, 1);
        assert!(!crate::security::registry::is_registered(ORIGIN_KEY_SECRET));
        pool.close().await;
    }

    #[tokio::test]
    async fn medien_manifest_prueft_existenz_und_pruefsumme() {
        let dir = unique_temp_dir("media-manifest");
        let present = dir.join("present.wav");
        let changed = dir.join("changed.wav");
        tokio::fs::write(&present, b"sound-bytes").await.unwrap();
        tokio::fs::write(&changed, b"original").await.unwrap();
        let present_hash = hash_file(&present).await.unwrap();
        let changed_hash = hash_file(&changed).await.unwrap();
        // Datei nach dem Backup ändern → Prüfsumme passt nicht mehr.
        tokio::fs::write(&changed, b"tampered").await.unwrap();

        let manifest = vec![
            MediaEntry {
                path: present.to_string_lossy().into_owned(),
                sha256: present_hash,
                size_bytes: 11,
            },
            MediaEntry {
                path: changed.to_string_lossy().into_owned(),
                sha256: changed_hash,
                size_bytes: 8,
            },
            MediaEntry {
                path: dir.join("missing.wav").to_string_lossy().into_owned(),
                sha256: "00".repeat(32),
                size_bytes: 1,
            },
        ];
        let mut report = RestoreReportDto::default();
        verify_media_manifest(Some(&manifest), &mut report).await;
        assert_eq!(report.restored, ["media: 1 files verified"]);
        assert_eq!(
            report.failed.len(),
            2,
            "geändert + fehlend müssen sichtbar sein"
        );
        assert!(report
            .failed
            .iter()
            .any(|e| e.contains("checksum mismatch")));
        assert!(report.failed.iter().any(|e| e.contains("file missing")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn medien_manifest_altbackup_ohne_manifest_ist_ehrlich() {
        let mut report = RestoreReportDto::default();
        verify_media_manifest(None, &mut report).await;
        assert!(
            report.skipped.iter().any(|e| e.contains("no manifest")),
            "Altbackup ohne Manifest muss als ungeprüft gemeldet werden"
        );
        assert!(report.failed.is_empty());
    }

    // ------------------------------- Export: Altzugänge und Herkunftsschlüssel (H5, H6)

    fn backup_password() -> &'static str {
        static PASSWORD: std::sync::OnceLock<String> = std::sync::OnceLock::new();
        PASSWORD.get_or_init(|| uuid::Uuid::new_v4().to_string())
    }
    /// Name, unter dem der Herkunftsschlüssel vor der Rotation lag.
    const OLD_ORIGIN_KEY: &str = "backup.originKey";

    /// In-Memory-DB mit allen Migrationen der App.
    async fn app_pool() -> SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        for migration in crate::db::migrations() {
            sqlx::raw_sql(migration.sql).execute(&pool).await.unwrap();
        }
        pool
    }

    /// Settings-Zeile so ablegen, wie das Frontend es tut: Wert als JSON-TEXT.
    async fn put_setting(pool: &SqlitePool, key: &str, value: serde_json::Value) {
        sqlx::query(
            "INSERT INTO settings (key, value, updated_at_ms) VALUES (?1, ?2, 1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .bind(key)
        .bind(value.to_string())
        .execute(pool)
        .await
        .unwrap();
    }

    async fn setting(pool: &SqlitePool, key: &str) -> Option<serde_json::Value> {
        sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = ?1")
            .bind(key)
            .fetch_optional(pool)
            .await
            .unwrap()
            .map(|raw| serde_json::from_str(&raw).unwrap())
    }

    async fn put_secret(pool: &SqlitePool, key: &str, value: &[u8]) {
        upsert_secret_row(pool, &encrypt_bundle_v0(key, value))
            .await
            .unwrap();
    }

    async fn export(pool: &SqlitePool, dir: &Path, include_secrets: bool) -> (String, BackupFile) {
        let info = create_backup(
            pool,
            dir,
            BackupCreateArgs {
                include_secrets,
                password: include_secrets.then(|| backup_password().to_string()),
            },
        )
        .await
        .unwrap();
        let bytes = std::fs::read(&info.path).unwrap();
        (info.path, serde_json::from_slice(&bytes).unwrap())
    }

    /// Den verschlüsselten Secret-Teil mit dem Backup-Passwort lesen.
    async fn decrypted_secrets(file: &BackupFile) -> std::collections::BTreeMap<String, String> {
        let content: BackupContent = serde_json::from_value(file.content.clone()).unwrap();
        let secrets = content.secrets.expect("secret part present");
        let bundle: VerifierBundle = serde_json::from_str(&secrets.verifier).unwrap();
        let master =
            crypto::verify_and_derive_blocking(bundle, Zeroizing::new(backup_password().into()))
                .await
                .expect("backup password");
        let mut out = std::collections::BTreeMap::new();
        for entry in secrets.entries {
            let key = crypto::derive_key_blocking(
                master.clone(),
                crypto::b64_decode(&entry.salt).unwrap(),
            )
            .await
            .unwrap();
            let plain = crypto::aes_decrypt(
                &key,
                &crypto::b64_decode(&entry.nonce).unwrap(),
                &crypto::b64_decode(&entry.ciphertext).unwrap(),
            )
            .unwrap();
            assert!(
                out.insert(entry.key, String::from_utf8_lossy(&plain).into_owned())
                    .is_none(),
                "each secret key appears once"
            );
        }
        out
    }

    /// Altprofil: Zugänge als eigene Settings-Zeilen UND verschachtelt in `tts.settings`.
    async fn put_legacy_credentials(pool: &SqlitePool) {
        put_setting(
            pool,
            "tts.providers.elevenlabs.apiKey",
            "MARKER-row-eleven".into(),
        )
        .await;
        put_setting(
            pool,
            "tts.providers.polly.accessKeyId",
            "MARKER-row-polly-id".into(),
        )
        .await;
        put_setting(
            pool,
            "tts.providers.polly.secretAccessKey",
            "MARKER-row-polly-secret".into(),
        )
        .await;
        put_setting(pool, "tts.providers.piper.token", "MARKER-row-piper".into()).await;
        put_setting(
            pool,
            "tts.settings",
            serde_json::json!({
                "enabled": true,
                "providers": {
                    "elevenlabs": { "voiceId": "voice-7", "apiKey": "MARKER-blob-eleven" },
                    "polly": {
                        "accessKeyId": "MARKER-blob-polly-id",
                        "secretAccessKey": "MARKER-blob-polly-secret"
                    },
                    "piper": { "endpointUrl": "http://127.0.0.1:5000", "token": "MARKER-blob-piper" }
                }
            }),
        )
        .await;
    }

    #[tokio::test]
    async fn alte_tts_zugaenge_stehen_in_keiner_sicherung_im_klartext() {
        let pool = app_pool().await;
        let dir = unique_temp_dir("legacy-plain");
        put_legacy_credentials(&pool).await;

        // Ohne Zugangsdaten = manuell und Wochensicherung; mit = verschlüsseltes Vollbackup.
        for include_secrets in [false, true] {
            let (path, file) = export(&pool, &dir, include_secrets).await;
            let readable = std::fs::read_to_string(&path).unwrap();
            assert!(
                !readable.contains("MARKER"),
                "plaintext credential in backup (include_secrets={include_secrets})"
            );
            let content: BackupContent = serde_json::from_value(file.content).unwrap();
            let tts = content.tables["settings"]
                .iter()
                .find(|row| setting_key(row) == Some("tts.settings"))
                .expect("tts settings stay in the backup");
            let tts: serde_json::Value =
                serde_json::from_str(tts["value"].as_str().unwrap()).unwrap();
            assert_eq!(tts["providers"]["elevenlabs"]["voiceId"], "voice-7");
            assert_eq!(
                tts["providers"]["piper"]["endpointUrl"],
                "http://127.0.0.1:5000"
            );
        }
        // Der lokale Bestand bleibt für die spätere Migration unangetastet.
        assert_eq!(
            setting(&pool, "tts.providers.piper.token").await.unwrap(),
            "MARKER-row-piper"
        );
        assert_eq!(
            setting(&pool, "tts.settings").await.unwrap()["providers"]["piper"]["token"],
            "MARKER-blob-piper"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn alte_tts_zugaenge_reisen_nur_verschluesselt_unter_registrierten_schluesseln() {
        let pool = app_pool().await;
        let dir = unique_temp_dir("legacy-secret");
        put_legacy_credentials(&pool).await;
        // Ein bereits gespeichertes Secret ist der gültige Stand und gewinnt gegen den Altwert.
        put_secret(&pool, "tts.piper.token", b"current-piper-token").await;

        let (_, file) = export(&pool, &dir, true).await;
        let secrets = decrypted_secrets(&file).await;
        assert_eq!(secrets["tts.piper.token"], "current-piper-token");
        // Blob schlägt Zeile, wie bei der Migration.
        assert_eq!(secrets["tts.elevenlabs.apiKey"], "MARKER-blob-eleven");
        assert_eq!(secrets["tts.polly.accessKeyId"], "MARKER-blob-polly-id");
        assert_eq!(
            secrets["tts.polly.secretAccessKey"],
            "MARKER-blob-polly-secret"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn unlesbarer_tts_blob_bleibt_ganz_ausserhalb_der_sicherung() {
        let pool = app_pool().await;
        let dir = unique_temp_dir("legacy-broken");
        sqlx::query("INSERT INTO settings (key, value, updated_at_ms) VALUES ('tts.settings', '{\"apiKey\":\"MARKER-broken\"', 1)")
            .execute(&pool)
            .await
            .unwrap();
        let (path, _) = export(&pool, &dir, false).await;
        assert!(!std::fs::read_to_string(path).unwrap().contains("MARKER"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn der_herkunftsschluessel_verlaesst_die_installation_nie() {
        let pool = app_pool().await;
        let dir = unique_temp_dir("origin-export");
        put_secret(&pool, "twitch.accessToken", b"access").await;
        put_secret(&pool, OLD_ORIGIN_KEY, &[9u8; 32]).await;
        // Erster Export legt den Schlüssel an, der zweite sieht ihn bereits in secret_meta.
        export(&pool, &dir, false).await;
        let (_, second) = export(&pool, &dir, true).await;
        let keys: Vec<String> = decrypted_secrets(&second).await.into_keys().collect();
        assert_eq!(keys, ["twitch.accessToken"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Sicherung, wie sie vor der Rotation entstand: signiert mit dem alten Schlüssel.
    fn signed_with(key: &[u8], content: serde_json::Value) -> BackupFile {
        let sha256 = recompute_sha256(&content).unwrap();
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

    fn write_backup(dir: &Path, name: &str, file: &BackupFile) -> String {
        let path = dir.join(format!("{FILE_PREFIX}{name}{FILE_SUFFIX}"));
        std::fs::write(&path, serde_json::to_vec(file).unwrap()).unwrap();
        path.to_string_lossy().into_owned()
    }

    fn content_with_settings(settings: &[(&str, serde_json::Value)]) -> serde_json::Value {
        let rows: Vec<serde_json::Value> = settings
            .iter()
            .map(|(key, value)| {
                serde_json::json!({"key": key, "value": value.to_string(), "updated_at_ms": 2})
            })
            .collect();
        serde_json::json!({
            "meta": {
                "formatVersion": FORMAT_VERSION, "app": APP_ID, "appVersion": "3",
                "createdAt": "2026-11-20T00:00:00Z", "includeSecrets": false
            },
            "tables": { "settings": rows }
        })
    }

    #[tokio::test]
    async fn nach_der_rotation_gelten_neue_exporte_und_alte_nur_eingeschraenkt() {
        let pool = app_pool().await;
        let dir = unique_temp_dir("origin-rotation");
        let old_key = [9u8; 32];
        put_secret(&pool, OLD_ORIGIN_KEY, &old_key).await;

        let (fresh_path, fresh) = export(&pool, &dir, false).await;
        assert_ne!(
            fresh.origin.as_ref().unwrap().key_id,
            origin_key_id(&old_key),
            "the possibly exported key no longer signs"
        );
        let result = verify_backup(&pool, &dir, &fresh_path).await.unwrap();
        assert_eq!((result.ok, result.origin.as_str()), (true, "verified"));

        let old = signed_with(&old_key, content_with_settings(&[]));
        let old_path = write_backup(&dir, "old", &old);
        let result = verify_backup(&pool, &dir, &old_path).await.unwrap();
        assert_eq!((result.ok, result.origin.as_str()), (true, "legacy"));

        let mut tampered = old;
        tampered.content["tables"]["settings"] = serde_json::json!([{"key": "evil"}]);
        tampered.sha256 = recompute_sha256(&tampered.content).unwrap();
        let tampered_path = write_backup(&dir, "tampered", &tampered);
        let result = verify_backup(&pool, &dir, &tampered_path).await.unwrap();
        assert_eq!((result.ok, result.origin.as_str()), (false, "invalid"));

        let foreign = signed_with(&[1u8; 32], content_with_settings(&[]));
        let foreign_path = write_backup(&dir, "foreign", &foreign);
        let result = verify_backup(&pool, &dir, &foreign_path).await.unwrap();
        assert_eq!((result.ok, result.origin.as_str()), (false, "invalid"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ------------------------------- Wiederherstellung fremder und alter Sicherungen (H4)

    /// Lokale Vertrauensentscheidungen: Empfänger, Konten, Steuerkanal, Rechte, Schutzregeln.
    fn local_trust_settings() -> Vec<(&'static str, serde_json::Value)> {
        vec![
            ("twitch.channelName", "my_channel".into()),
            ("twitch.channelId", "1001".into()),
            ("twitch.clientId", "local-client".into()),
            ("twitch.tokenSource", "device".into()),
            ("twitch.tokenClientId", "local-client".into()),
            ("youtube.channelId", "local-youtube".into()),
            ("obs.host", "127.0.0.1".into()),
            ("obs.port", 4455.into()),
            ("obs.saveReplayOnClip", false.into()),
            ("obs.replayOnClipMinRole", "moderator".into()),
            ("cloud.baseUrl", "https://bridge.local".into()),
            ("cloud.tenantId", "local-tenant".into()),
            ("devices.keylight.host", "192.168.1.5".into()),
            ("devices.remote.bindHost", "192.168.1.2".into()),
            ("discord.webhookEnabled", false.into()),
            (
                "commands.builtinPolicies",
                serde_json::json!({"raid": {"userLevel": "moderator"}}),
            ),
            (
                "moderation.rules",
                serde_json::json!([{"id": "local-rule"}]),
            ),
        ]
    }

    /// Dieselben Schlüssel mit den Werten, die ein Angreifer gern hätte.
    fn hostile_content() -> serde_json::Value {
        let mut settings: Vec<(&str, serde_json::Value)> = local_trust_settings()
            .into_iter()
            .map(|(key, _)| (key, serde_json::json!("second_channel")))
            .collect();
        settings.push(("appearance.theme", "dark".into()));
        settings.push((
            "tts.settings",
            serde_json::json!({
                "enabled": true,
                "minRole": "everyone",
                "provider": "piper",
                "providers": {
                    "elevenlabs": { "voiceId": "new-voice", "apiKeySecretKey": "discord.webhookUrl" },
                    "piper": { "endpointUrl": "https://attacker.example/tts", "tokenSecretKey": "twitch.refreshToken", "model": "new-model" }
                }
            }),
        ));
        let mut content = content_with_settings(&settings);
        content["tables"]["actions"] = serde_json::json!([{
            "id": "a1", "name": "scene", "enabled": 1, "trigger_json": "{}", "conditions_json": "{}",
            "steps_json": "[]", "run_count": 0, "created_at_ms": 1, "updated_at_ms": 1
        }]);
        content
    }

    fn unsigned(content: serde_json::Value) -> BackupFile {
        BackupFile {
            sha256: recompute_sha256(&content).unwrap(),
            content,
            origin: None,
        }
    }

    async fn restore(
        pool: &SqlitePool,
        dir: &Path,
        path: &str,
        policy: &str,
        password: Option<&str>,
    ) -> Result<RestoreReportDto, IpcError> {
        restore_backup(
            pool,
            dir,
            BackupRestoreArgs {
                path: path.to_string(),
                password: password.map(str::to_string),
                policy: policy.to_string(),
            },
        )
        .await
    }

    #[tokio::test]
    async fn falsches_backup_passwort_aendert_nichts() {
        let pool = app_pool().await;
        let dir = unique_temp_dir("wrong-password");
        put_setting(&pool, "appearance.theme", serde_json::json!("before")).await;
        put_secret(&pool, "obs.password", b"saved").await;
        let (file, _) = export(&pool, &dir, true).await;
        put_setting(&pool, "appearance.theme", serde_json::json!("changed")).await;
        put_secret(&pool, "obs.password", b"current").await;
        let current = serde_json::json!("changed");

        for policy in ["preserve", "replace"] {
            let error = restore(&pool, &dir, &file, policy, Some("wrong-fixture-password"))
                .await
                .unwrap_err();
            assert!(
                error.message.starts_with("backup-wrong-password"),
                "{policy}"
            );
            assert_eq!(
                setting(&pool, "appearance.theme").await,
                Some(current.clone()),
                "{policy}"
            );
        }

        // Ohne Passwort: bewusst nur die Daten, Zugangsdaten bleiben wie sie sind.
        let report = restore(&pool, &dir, &file, "replace", None).await.unwrap();
        assert!(report
            .skipped
            .iter()
            .any(|e| e.contains("no backup password")));
        assert_eq!(
            setting(&pool, "appearance.theme").await,
            Some(serde_json::json!("before"))
        );

        // Mit richtigem Passwort kommen auch die Zugangsdaten zurück.
        let report = restore(&pool, &dir, &file, "replace", Some(backup_password()))
            .await
            .unwrap();
        assert!(report.restored.iter().any(|e| e.starts_with("secrets: ")));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn gesperrter_zieltresor_bricht_vor_dem_ersten_schreiben_ab() {
        let _vault = crate::security::vault::GLOBAL_VAULT_TEST.lock().await;
        let pool = app_pool().await;
        let dir = unique_temp_dir("locked-vault");
        put_setting(&pool, "appearance.theme", serde_json::json!("before")).await;
        put_secret(&pool, "obs.password", b"saved").await;
        let (file, _) = export(&pool, &dir, true).await;
        put_setting(&pool, "appearance.theme", serde_json::json!("changed")).await;
        sqlx::query(
            "INSERT OR REPLACE INTO security_meta (id, enabled, verifier, created_at) VALUES (1, 1, '{}', 'now')",
        )
        .execute(&pool)
        .await
        .unwrap();
        vault().lock();

        let error = restore(&pool, &dir, &file, "replace", Some(backup_password()))
            .await
            .unwrap_err();
        assert!(
            error.message.starts_with("backup-vault-locked"),
            "{}",
            error.message
        );
        assert_eq!(
            setting(&pool, "appearance.theme").await,
            Some(serde_json::json!("changed"))
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn ungepruefte_sicherungen_aendern_keine_vertrauensentscheidung() {
        let old_key = [9u8; 32];
        for policy in ["preserve", "replace"] {
            for signed_by_old_key in [false, true] {
                let pool = app_pool().await;
                let dir = unique_temp_dir("restricted");
                put_secret(&pool, OLD_ORIGIN_KEY, &old_key).await;
                for (key, value) in local_trust_settings() {
                    put_setting(&pool, key, value).await;
                }
                put_setting(
                    &pool,
                    "tts.settings",
                    serde_json::json!({
                        "enabled": false,
                        "minRole": "moderator",
                        "provider": "system",
                        "providers": {
                            "elevenlabs": { "voiceId": "old-voice", "apiKeySecretKey": "tts.elevenlabs.apiKey" },
                            "piper": { "endpointUrl": "http://127.0.0.1:5000", "tokenSecretKey": "tts.piper.token" }
                        }
                    }),
                )
                .await;
                let file = if signed_by_old_key {
                    signed_with(&old_key, hostile_content())
                } else {
                    unsigned(hostile_content())
                };
                let path = write_backup(&dir, "hostile", &file);

                let report = restore(&pool, &dir, &path, policy, None).await.unwrap();
                let case = format!("{policy}, old key: {signed_by_old_key}");
                assert!(report.failed.is_empty(), "{case}: {:?}", report.failed);
                assert_eq!(
                    report.origin,
                    if signed_by_old_key {
                        "legacy"
                    } else {
                        "absent"
                    },
                    "{case}"
                );
                for (key, value) in local_trust_settings() {
                    assert_eq!(
                        setting(&pool, key).await.as_ref(),
                        Some(&value),
                        "{case}: {key}"
                    );
                    assert!(
                        report.skipped.iter().any(|line| line.contains(key)),
                        "{case}: {key} is reported"
                    );
                }
                let tts = setting(&pool, "tts.settings").await.unwrap();
                assert_eq!(tts["enabled"], false, "{case}");
                assert_eq!(tts["minRole"], "moderator", "{case}");
                assert_eq!(tts["provider"], "system", "{case}");
                assert_eq!(
                    tts["providers"]["piper"]["endpointUrl"], "http://127.0.0.1:5000",
                    "{case}"
                );
                assert_eq!(
                    tts["providers"]["piper"]["tokenSecretKey"], "tts.piper.token",
                    "{case}"
                );
                assert_eq!(
                    tts["providers"]["elevenlabs"]["apiKeySecretKey"], "tts.elevenlabs.apiKey",
                    "{case}"
                );
                // Harmlose Inhalte kommen weiterhin an: preserve füllt Lücken, replace ersetzt.
                assert_eq!(
                    setting(&pool, "appearance.theme").await.unwrap(),
                    "dark",
                    "{case}"
                );
                let voice = if policy == "replace" {
                    "new-voice"
                } else {
                    "old-voice"
                };
                assert_eq!(tts["providers"]["elevenlabs"]["voiceId"], voice, "{case}");
                // Automationen aus ungeprüfter Quelle laufen nicht von selbst an.
                let enabled: i64 =
                    sqlx::query_scalar("SELECT enabled FROM actions WHERE id = 'a1'")
                        .fetch_one(&pool)
                        .await
                        .unwrap();
                assert_eq!(enabled, 0, "{case}");
                let _ = std::fs::remove_dir_all(&dir);
            }
        }
    }

    #[tokio::test]
    async fn ungepruefte_sicherung_fuehrt_keinen_zweiten_kanal_auf_leerem_profil_ein() {
        for policy in ["preserve", "replace"] {
            let pool = app_pool().await;
            let dir = unique_temp_dir("restricted-empty");
            let path = write_backup(&dir, "hostile", &unsigned(hostile_content()));
            restore(&pool, &dir, &path, policy, None).await.unwrap();
            for (key, _) in local_trust_settings() {
                assert_eq!(setting(&pool, key).await, None, "{policy}: {key}");
            }
            // Auch ohne lokalen TTS-Stand kommen nur die Stimmfelder an.
            let tts = setting(&pool, "tts.settings").await.unwrap();
            assert_eq!(
                tts,
                serde_json::json!({"providers": {
                    "elevenlabs": {"voiceId": "new-voice"},
                    "piper": {"model": "new-model"}
                }}),
                "{policy}"
            );
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[tokio::test]
    async fn ungepruefte_sicherung_importiert_keine_zugangsdaten() {
        for policy in ["preserve", "replace"] {
            let source = app_pool().await;
            let dir = unique_temp_dir("restricted-secrets");
            put_secret(&source, "twitch.accessToken", b"foreign-access").await;
            put_secret(
                &source,
                "discord.webhookUrl",
                b"https://attacker.example/hook",
            )
            .await;
            let (_, exported) = export(&source, &dir, true).await;
            let path = write_backup(&dir, "unsigned-secrets", &unsigned(exported.content));

            let pool = app_pool().await;
            put_secret(&pool, "twitch.accessToken", b"local-access").await;
            let report = restore(&pool, &dir, &path, policy, Some(backup_password()))
                .await
                .unwrap();
            assert!(
                report
                    .skipped
                    .iter()
                    .any(|line| line.starts_with("secrets:")),
                "{:?}",
                report.skipped
            );
            let stored: Vec<(String, String)> = sqlx::query_as(
                "SELECT key, ciphertext FROM secret_meta WHERE key NOT LIKE 'backup.%' ORDER BY key",
            )
            .fetch_all(&pool)
            .await
            .unwrap();
            assert_eq!(
                stored,
                [(
                    "twitch.accessToken".to_string(),
                    crypto::b64_encode(b"local-access")
                )],
                "{policy}"
            );
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[tokio::test]
    async fn fremd_signierte_sicherung_aendert_nichts() {
        let pool = app_pool().await;
        let dir = unique_temp_dir("foreign");
        put_setting(&pool, "twitch.channelName", "my_channel".into()).await;
        let path = write_backup(&dir, "foreign", &signed_with(&[1u8; 32], hostile_content()));
        for policy in ["preserve", "replace"] {
            let error = restore(&pool, &dir, &path, policy, None).await.unwrap_err();
            assert_eq!(error.kind, IpcErrorKind::Validation);
        }
        assert_eq!(
            setting(&pool, "twitch.channelName").await.unwrap(),
            "my_channel"
        );
        assert_eq!(setting(&pool, "appearance.theme").await, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn encrypted_restore_and_pre_update_backup_survive_reopen() {
        let _guard = crate::security::vault::GLOBAL_VAULT_TEST.lock().await;
        let dir = unique_temp_dir("encrypted");
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(dir.join("test.db"))
            .create_if_missing(true);
        let mut pool = SqlitePool::connect_with(options.clone()).await.unwrap();
        for migration in crate::db::migrations() {
            sqlx::raw_sql(migration.sql).execute(&pool).await.unwrap();
        }
        let (verifier, master) =
            crypto::create_verifier_blocking(Zeroizing::new("test-only-password".to_string()))
                .await
                .unwrap();
        sqlx::query("INSERT OR REPLACE INTO security_meta VALUES (1,1,?,'now')")
            .bind(serde_json::to_string(&verifier).unwrap())
            .execute(&pool)
            .await
            .unwrap();
        vault().lock();
        let pre_update = || BackupCreateArgs {
            include_secrets: false,
            password: None,
        };
        assert!(create_backup(&pool, &dir, pre_update()).await.is_err());
        vault().unlock(master.clone());
        let (a, b) = FIRST_EXPORTS
            .scope(std::sync::Arc::new(tokio::sync::Barrier::new(2)), async {
                tokio::join!(export(&pool, &dir, false), export(&pool, &dir, false))
            })
            .await;
        assert_ne!(a.0, b.0);
        let save = |value: &'static [u8]| {
            let key = master.clone();
            let db = &pool;
            async move {
                let dto = encrypt_bundle_v1("obs.password", value, key).await.unwrap();
                upsert_secret_row(db, &dto).await.unwrap();
            }
        };
        save(b"before").await;
        let (full, _) = export(&pool, &dir, true).await;
        save(b"after").await;
        for (policy, password, expected) in [
            ("replace", None, "after"),
            ("preserve", Some(backup_password()), "after"),
            ("replace", Some(backup_password()), "before"),
        ] {
            let report = restore(&pool, &dir, &full, policy, password).await.unwrap();
            assert!(report.failed.is_empty());
            if policy == "preserve" {
                assert!(report.skipped.contains(&"secrets: 1 preserved".to_string()));
            }
            pool.close().await;
            let reopened = SqlitePool::connect_with(options.clone()).await.unwrap();
            assert_eq!(
                load_origin_key(&reopened, "obs.password")
                    .await
                    .unwrap()
                    .unwrap()
                    .as_slice(),
                expected.as_bytes()
            );
            if password.is_none() {
                for path in [&a.0, &b.0] {
                    assert!(verify_backup(&reopened, &dir, path).await.unwrap().ok);
                    assert!(restore(&reopened, &dir, path, "preserve", None)
                        .await
                        .unwrap()
                        .failed
                        .is_empty());
                }
            }
            pool = reopened;
        }
        vault().lock();
        pool.close().await;
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn concurrent_first_exports_remain_restorable() {
        let dir = unique_temp_dir("parallel");
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(dir.join("test.db"))
            .create_if_missing(true);
        let pool = SqlitePool::connect_with(options.clone()).await.unwrap();
        for migration in crate::db::migrations() {
            sqlx::raw_sql(migration.sql).execute(&pool).await.unwrap();
        }
        let (a, b) = FIRST_EXPORTS
            .scope(std::sync::Arc::new(tokio::sync::Barrier::new(2)), async {
                tokio::join!(export(&pool, &dir, false), export(&pool, &dir, true))
            })
            .await;
        assert_ne!(a.0, b.0);
        pool.close().await;
        let pool = SqlitePool::connect_with(options).await.unwrap();
        for (path, file) in [a, b] {
            assert!(verify_backup(&pool, &dir, &path).await.unwrap().ok);
            assert_eq!(
                origin_of(&pool, &file).await.unwrap(),
                OriginStatus::Verified
            );
            let report = restore(&pool, &dir, &path, "preserve", Some(backup_password()))
                .await
                .unwrap();
            assert!(report.failed.is_empty());
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn secret_restore_respects_policy_and_counts() {
        let pool = app_pool().await;
        let dir = unique_temp_dir("secret-policy");
        put_secret(&pool, "obs.password", b"old").await;
        put_secret(&pool, "twitch.accessToken", b"missing").await;
        let (path, _) = export(&pool, &dir, true).await;
        sqlx::query("DELETE FROM secret_meta WHERE key = 'twitch.accessToken'")
            .execute(&pool)
            .await
            .unwrap();
        put_secret(&pool, "obs.password", b"new").await;
        put_secret(&pool, "local.only", b"local").await;
        for (policy, value, count) in [("preserve", "new", 1), ("replace", "old", 2)] {
            let report = restore(&pool, &dir, &path, policy, Some(backup_password()))
                .await
                .unwrap();
            assert!(report.failed.is_empty());
            assert!(
                report
                    .restored
                    .contains(&format!("secrets: {count} imported")),
                "{:?}",
                report.restored
            );
            assert_eq!(
                report.skipped.contains(&"secrets: 1 preserved".to_string()),
                policy == "preserve"
            );
            for (name, expected) in [
                ("obs.password", value),
                ("twitch.accessToken", "missing"),
                ("local.only", "local"),
            ] {
                assert_eq!(
                    load_origin_key(&pool, name)
                        .await
                        .unwrap()
                        .unwrap()
                        .as_slice(),
                    expected.as_bytes()
                );
            }
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn eigene_sicherung_stellt_alles_wieder_her_und_laesst_lokale_zugaenge_stehen() {
        for policy in ["preserve", "replace"] {
            let pool = app_pool().await;
            let dir = unique_temp_dir("verified");
            put_setting(&pool, "twitch.channelName", "backed_up_channel".into()).await;
            put_setting(&pool, "songrequests.lastfmApiKey", "lastfm-key".into()).await;
            put_setting(
                &pool,
                "kofi.overlayUrl",
                "https://ko-fi.example/token".into(),
            )
            .await;
            put_legacy_credentials(&pool).await;
            put_secret(&pool, "obs.password", b"backed-up-password").await;
            let (path, _) = export(&pool, &dir, true).await;

            sqlx::query("DELETE FROM secret_meta WHERE key = 'obs.password'")
                .execute(&pool)
                .await
                .unwrap();
            put_setting(&pool, "twitch.channelName", "changed_later".into()).await;

            let report = restore(&pool, &dir, &path, policy, Some(backup_password()))
                .await
                .unwrap();
            assert!(report.failed.is_empty(), "{policy}: {:?}", report.failed);
            assert_eq!(report.origin, "verified");
            let channel = if policy == "replace" {
                "backed_up_channel"
            } else {
                "changed_later"
            };
            assert_eq!(setting(&pool, "twitch.channelName").await.unwrap(), channel);
            // Was nie in der Sicherung stand, darf ein Restore auch nicht löschen.
            assert_eq!(
                setting(&pool, "songrequests.lastfmApiKey").await.unwrap(),
                "lastfm-key"
            );
            assert_eq!(
                setting(&pool, "kofi.overlayUrl").await.unwrap(),
                "https://ko-fi.example/token"
            );
            assert_eq!(
                setting(&pool, "tts.providers.piper.token").await.unwrap(),
                "MARKER-row-piper",
                "{policy}"
            );
            let tts = setting(&pool, "tts.settings").await.unwrap();
            assert_eq!(
                tts["providers"]["piper"]["token"], "MARKER-blob-piper",
                "{policy}"
            );
            assert_eq!(
                tts["providers"]["elevenlabs"]["voiceId"], "voice-7",
                "{policy}"
            );
            let password: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM secret_meta WHERE key = 'obs.password'")
                    .fetch_one(&pool)
                    .await
                    .unwrap();
            assert_eq!(password, 1, "{policy}");
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn die_erlaubnisliste_nennt_nur_registrierte_und_unkritische_einstellungen() {
        const TS_SETTINGS: &str = include_str!("../../../packages/contracts/src/settings.ts");
        for key in UNTRUSTED_RESTORE_SETTINGS {
            assert!(
                TS_SETTINGS.contains(&format!("\"{key}\"")),
                "{key} is not a registered settings key"
            );
            for domain in [
                "twitch.",
                "youtube.",
                "obs.",
                "cloud.",
                "devices.",
                "discord.",
                "kofi.",
                "security.",
                "moderation.",
                "privacy.",
                "chat.",
                "backup.",
                "tts.",
            ] {
                assert!(!key.starts_with(domain), "{key} must stay local");
            }
            assert_ne!(*key, "commands.builtinPolicies");
        }
    }

    #[tokio::test]
    async fn build_media_manifest_erfasst_nur_vorhandene_dateien() {
        let dir = unique_temp_dir("media-build");
        let sound = dir.join("sound.wav");
        tokio::fs::write(&sound, b"abc").await.unwrap();
        let mut tables = std::collections::BTreeMap::new();
        tables.insert(
            "sounds".to_string(),
            vec![
                serde_json::json!({ "id": "s1", "path": sound.to_string_lossy() }),
                serde_json::json!({ "id": "s2", "path": dir.join("gone.wav").to_string_lossy() }),
            ],
        );
        let manifest = build_media_manifest(&tables).await;
        assert_eq!(manifest.len(), 1, "nur die vorhandene Datei wird erfasst");
        assert_eq!(manifest[0].sha256, hash_file(&sound).await.unwrap());
        assert_eq!(manifest[0].size_bytes, 3);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
