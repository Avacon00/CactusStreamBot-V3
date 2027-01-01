//! IPC-Commands des Security-Moduls (Namen + Pfade verbindlich, §4.6).
//!
//! Semantik (§10, ehrlich — keine Scheinverschlüsselung):
//! - App-Sicherheit DEAKTIVIERT: Secrets werden UNVERSCHLÜSSELT gespeichert
//!   (`version = 0`, Base64-Klartext in `secret_meta.ciphertext`). Die UI weist
//!   das aus („Secrets werden unverschlüsselt gespeichert").
//! - AKTIVIERT + entsperrt: `version = 1` — Argon2id(master_key, Secret-Salt)
//!   → AES-256-GCM. Master-Key nur im Speicher (vault.rs).
//! - AKTIVIERT + gesperrt: Secret-Operationen → `locked`-Fehler.
//! - `enable` rüstet vorhandene v0-Secrets auf v1 hoch, `disable` (mit
//!   Passwortprüfung) stuft auf v0 ab — jeweils transaktional, keine
//!   Datenverluste.
//! - Fehler-Marken für das TS-Mapping: `wrong-password`, `rate-limited`,
//!   `password-too-short`, `security-not-enabled`, `security-already-enabled`,
//!   `unregistered-secret-key`.

use serde::Serialize;
use sqlx::{Row, SqlitePool};
use zeroize::Zeroizing;

use crate::db;
use crate::error::IpcError;
use crate::security::crypto::{self, VerifierBundle, SECRET_VERSION_AES_GCM, SECRET_VERSION_PLAIN};
use crate::security::{
    registry,
    vault::{vault, VAULT_OPERATIONS},
};

pub const MIN_PASSWORD_LEN: usize = 8;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecurityStatusDto {
    pub enabled: bool,
    pub locked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedSecretDto {
    pub key: String,
    pub ciphertext: String,
    pub nonce: String,
    pub salt: String,
    pub version: i64,
    pub updated_at: String,
}

struct MetaRow {
    enabled: bool,
    verifier: Option<String>,
    created_at: Option<String>,
}

fn db_err(err: sqlx::Error) -> IpcError {
    IpcError::io(format!("database error: {err}"))
}

/// Mindestlänge für App- UND Backup-Passwort (Befund 11.11.: Backup kannte
/// bisher nur „nicht leer", ein 1-Zeichen-Passwort machte den Argon2-Verifier
/// im Container per Wörterbuch offline knackbar).
/// Für NEUE Passwörter: Leerzeichen allein zählen nicht. Entsperren und Abschalten prüfen weiter nur die Länge,
/// damit ein früher gesetztes Passwort gültig bleibt.
fn validate_new_password(password: &str) -> Result<(), IpcError> {
    validate_password(password.trim())
}

pub(crate) fn validate_password(password: &str) -> Result<(), IpcError> {
    if password.chars().count() < MIN_PASSWORD_LEN {
        return Err(IpcError::validation(format!(
            "password-too-short: minimum {MIN_PASSWORD_LEN} characters"
        )));
    }
    Ok(())
}

async fn load_meta(pool: &SqlitePool) -> Result<Option<MetaRow>, IpcError> {
    let row = sqlx::query("SELECT enabled, verifier, created_at FROM security_meta WHERE id = 1")
        .fetch_optional(pool)
        .await
        .map_err(db_err)?;
    match row {
        None => Ok(None),
        Some(r) => Ok(Some(MetaRow {
            enabled: r.try_get::<i64, _>("enabled").map_err(db_err)? != 0,
            verifier: r.try_get::<Option<String>, _>("verifier").map_err(db_err)?,
            created_at: r
                .try_get::<Option<String>, _>("created_at")
                .map_err(db_err)?,
        })),
    }
}

pub(crate) async fn security_enabled(pool: &SqlitePool) -> Result<bool, IpcError> {
    Ok(load_meta(pool).await?.is_some_and(|meta| meta.enabled))
}

async fn upgrade_plain_secrets(
    connection: &mut sqlx::SqliteConnection,
    master: &Zeroizing<Vec<u8>>,
) -> Result<(), IpcError> {
    let rows = sqlx::query("SELECT key, ciphertext FROM secret_meta WHERE version = 0")
        .fetch_all(&mut *connection)
        .await
        .map_err(db_err)?;
    for row in rows {
        let key: String = row.try_get("key").map_err(db_err)?;
        let ciphertext: String = row.try_get("ciphertext").map_err(db_err)?;
        let plaintext = Zeroizing::new(crypto::b64_decode(&ciphertext)?);
        let dto = encrypt_bundle_v1(&key, &plaintext, master.clone()).await?;
        upsert_secret_row(&mut *connection, &dto).await?;
    }
    Ok(())
}

fn parse_verifier(meta: &MetaRow) -> Result<VerifierBundle, IpcError> {
    let raw = meta.verifier.as_deref().ok_or_else(|| {
        IpcError::unknown("security verifier missing — disable and re-enable app security")
    })?;
    serde_json::from_str(raw)
        .map_err(|e| IpcError::unknown(format!("security verifier corrupt: {e}")))
}

async fn current_status(pool: &SqlitePool) -> Result<SecurityStatusDto, IpcError> {
    match load_meta(pool).await? {
        None => Ok(SecurityStatusDto {
            enabled: false,
            locked: false,
            created_at: None,
        }),
        Some(m) => Ok(SecurityStatusDto {
            enabled: m.enabled,
            locked: m.enabled && !vault().is_unlocked(),
            created_at: m.created_at,
        }),
    }
}

/// Secret mit dem Vault-Master-Key verschlüsseln (v1): frischer Salt je
/// Secret, Argon2id-Ableitung in `spawn_blocking` (Befund 11.11.) — sonst
/// blockiert jede Ableitung einen tokio-Worker, den sich das Overlay-Gateway
/// teilt. `master` wird als `Zeroizing`-KOPIE übergeben (Blocking-Tasks
/// brauchen `'static`); Aufrufer in Schleifen clonen den Master-Key je Secret.
pub async fn encrypt_bundle_v1(
    key: &str,
    plaintext: &[u8],
    master: Zeroizing<Vec<u8>>,
) -> Result<EncryptedSecretDto, IpcError> {
    let salt = crypto::random_bytes::<{ crypto::SALT_LEN }>();
    // Auch der Klartext ist Secret-Material → zeroize beim Drop der Kopie.
    let plaintext = Zeroizing::new(plaintext.to_vec());
    let secret_key = crypto::derive_key_blocking(master, salt.to_vec()).await?;
    let (nonce, ciphertext) = crypto::aes_encrypt(&secret_key, &plaintext)?;
    Ok(EncryptedSecretDto {
        key: key.to_string(),
        ciphertext: crypto::b64_encode(&ciphertext),
        nonce: crypto::b64_encode(&nonce),
        salt: crypto::b64_encode(&salt),
        version: SECRET_VERSION_AES_GCM,
        updated_at: crate::timestamps::utc_timestamp(),
    })
}

pub fn encrypt_bundle_v0(key: &str, plaintext: &[u8]) -> EncryptedSecretDto {
    EncryptedSecretDto {
        key: key.to_string(),
        ciphertext: crypto::b64_encode(plaintext),
        nonce: String::new(),
        salt: String::new(),
        version: SECRET_VERSION_PLAIN,
        updated_at: crate::timestamps::utc_timestamp(),
    }
}

/// Gespeichertes Secret entschlüsseln. v0 = Base64-Klartext (keine Krypto,
/// ehrlich so ausgewiesen), v1 = Argon2id + AES-256-GCM mit Ableitung in
/// `spawn_blocking` (Befund 11.11.). `master` owned wegen `'static`.
pub async fn decrypt_secret_fields(
    version: i64,
    ciphertext: &str,
    nonce: &str,
    salt: &str,
    master: Option<Zeroizing<Vec<u8>>>,
) -> Result<Vec<u8>, IpcError> {
    match version {
        SECRET_VERSION_PLAIN => crypto::b64_decode(ciphertext),
        SECRET_VERSION_AES_GCM => {
            let master = master.ok_or_else(IpcError::locked)?;
            let salt_bytes = crypto::b64_decode(salt)?;
            let secret_key = crypto::derive_key_blocking(master, salt_bytes).await?;
            let nonce_bytes = crypto::b64_decode(nonce)?;
            let ct = crypto::b64_decode(ciphertext)?;
            crypto::aes_decrypt(&secret_key, &nonce_bytes, &ct)
        }
        other => Err(IpcError::validation(format!(
            "unknown secret version: {other}"
        ))),
    }
}

pub async fn upsert_secret_row<'e, E>(exec: E, dto: &EncryptedSecretDto) -> Result<(), IpcError>
where
    E: sqlx::Executor<'e, Database = sqlx::Sqlite>,
{
    sqlx::query(
        "INSERT INTO secret_meta (key, ciphertext, nonce, salt, version, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(key) DO UPDATE SET
           ciphertext = excluded.ciphertext,
           nonce      = excluded.nonce,
           salt       = excluded.salt,
           version    = excluded.version,
           updated_at = excluded.updated_at",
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
    Ok(())
}

/// Passwort prüfen (Rate-Limit + Verifier) — bei Erfolg Master-Key.
///
/// Befund 11.11.: Der Sperrzustand wird zusätzlich zum In-Memory-Zähler im
/// Verifier-JSON persistiert (`adopt_persisted_rate` VOR der Prüfung,
/// `persist_rate_state` nach jedem Versuch) — ein App-Neustart setzt eine
/// laufende Sperre nicht mehr zurück. Schlägt `parse_verifier` fehl, zählt der
/// Versuch trotzdem (In-Memory), sonst wäre ein beschädigter Verifier ein Weg
/// um das Rate-Limit. Die Argon2id-Prüfung läuft in `spawn_blocking`.
async fn require_password(
    pool: &SqlitePool,
    password: &str,
) -> Result<Zeroizing<Vec<u8>>, IpcError> {
    let meta = load_meta(pool)
        .await?
        .ok_or_else(|| IpcError::validation("security-not-enabled"))?;
    if !meta.enabled {
        return Err(IpcError::validation("security-not-enabled"));
    }
    // Roh-JSON für den Schreib-Guard; `parse_verifier` hat `Some` bereits
    // erzwungen, der Fallback leer ist nur Defensive (kein `unwrap`).
    let stored_verifier = meta.verifier.as_deref().unwrap_or_default();
    let bundle = match parse_verifier(&meta) {
        Ok(bundle) => bundle,
        Err(err) => {
            vault().record_failure();
            return Err(err);
        }
    };
    vault().adopt_persisted_rate(&bundle);
    vault().pre_check_rate()?;
    let password = Zeroizing::new(password.to_string());
    match crypto::verify_and_derive_blocking(bundle, password).await {
        Some(master) => {
            vault().record_success();
            vault().persist_rate_state(pool, stored_verifier).await;
            Ok(master)
        }
        None => {
            vault().record_failure();
            vault().persist_rate_state(pool, stored_verifier).await;
            Err(IpcError::auth("wrong-password"))
        }
    }
}

// ── Commands (§4.6) ─────────────────────────────────────────────────────────

#[tauri::command]
pub async fn security_status() -> Result<SecurityStatusDto, IpcError> {
    let pool = db::pool()?;
    let _operation = VAULT_OPERATIONS.read().await;
    current_status(pool).await
}

#[tauri::command]
pub async fn security_enable(password: String) -> Result<SecurityStatusDto, IpcError> {
    validate_new_password(&password)?;
    let pool = db::pool()?;
    let _operation = VAULT_OPERATIONS.write().await;
    if let Some(m) = load_meta(pool).await? {
        if m.enabled {
            return Err(IpcError::validation("security-already-enabled"));
        }
    }
    let (bundle, master) = crypto::create_verifier_blocking(Zeroizing::new(password)).await?;
    let verifier_json = serde_json::to_string(&bundle)
        .map_err(|e| IpcError::unknown(format!("verifier serialization failed: {e}")))?;
    let now = crate::timestamps::utc_timestamp();

    let mut tx = pool.begin().await.map_err(db_err)?;
    sqlx::query(
        "INSERT INTO security_meta (id, enabled, verifier, created_at)
         VALUES (1, 1, ?1, ?2)
         ON CONFLICT(id) DO UPDATE SET
           enabled = 1, verifier = excluded.verifier, created_at = excluded.created_at",
    )
    .bind(&verifier_json)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(db_err)?;

    upgrade_plain_secrets(&mut tx, &master).await?;
    tx.commit().await.map_err(db_err)?;

    vault().unlock(master);
    tracing::info!("security: App-Sicherheit aktiviert (Vault entsperrt)");
    current_status(pool).await
}

#[tauri::command]
pub async fn security_disable(password: String) -> Result<SecurityStatusDto, IpcError> {
    validate_password(&password)?;
    let pool = db::pool()?;
    let _operation = VAULT_OPERATIONS.write().await;
    let master = require_password(pool, &password).await?;

    // v1 → v0 abstufen: Bei deaktivierter Sicherheit liegen Werte
    // unverschlüsselt vor — die UI sagt das ehrlich (§10).
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(db_err)?;
    let rows = sqlx::query("SELECT key, ciphertext, nonce, salt, version FROM secret_meta")
        .fetch_all(&mut *tx)
        .await
        .map_err(db_err)?;
    for row in rows {
        let key: String = row.try_get("key").map_err(db_err)?;
        let ciphertext: String = row.try_get("ciphertext").map_err(db_err)?;
        let nonce: String = row.try_get("nonce").map_err(db_err)?;
        let salt: String = row.try_get("salt").map_err(db_err)?;
        let version: i64 = row.try_get("version").map_err(db_err)?;
        let plaintext =
            decrypt_secret_fields(version, &ciphertext, &nonce, &salt, Some(master.clone()))
                .await?;
        upsert_secret_row(&mut *tx, &encrypt_bundle_v0(&key, &plaintext)).await?;
    }
    sqlx::query("UPDATE security_meta SET enabled = 0, verifier = NULL WHERE id = 1")
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    tx.commit().await.map_err(db_err)?;

    vault().lock();
    tracing::info!("security: App-Sicherheit deaktiviert (Secrets auf unverschlüsselt abgestuft)");
    current_status(pool).await
}

#[tauri::command]
pub async fn security_unlock(password: String) -> Result<SecurityStatusDto, IpcError> {
    validate_password(&password)?;
    let pool = db::pool()?;
    let _operation = VAULT_OPERATIONS.write().await;
    if vault().is_unlocked() {
        // Bereits entsperrt — die Eingabe wird TROTZDEM verifiziert (Befund
        // 11.11.): vorher meldete unlock JEDES Passwort als richtig (nur die
        // Mindestlänge wurde geprüft), der Dialog log also über den Nachweis und
        // ein Fehlversuch zählte nicht einmal fürs Rate-Limit. Der Vault bleibt
        // unangetastet, es wird nur geprüft.
        require_password(pool, &password).await?;
        return current_status(pool).await;
    }
    let master = require_password(pool, &password).await?;
    // Repair plaintext rows left behind by an older enable operation.
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(db_err)?;
    upgrade_plain_secrets(&mut tx, &master).await?;
    tx.commit().await.map_err(db_err)?;
    vault().unlock(master);
    tracing::info!("security: Vault entsperrt");
    current_status(pool).await
}

#[tauri::command]
pub async fn security_lock() -> Result<SecurityStatusDto, IpcError> {
    let pool = db::pool()?;
    let _operation = VAULT_OPERATIONS.write().await;
    vault().lock();
    current_status(pool).await
}

#[tauri::command]
pub async fn security_change_password(
    current_password: String,
    new_password: String,
) -> Result<(), IpcError> {
    change_password(db::pool()?, &current_password, new_password).await
}

async fn change_password(
    pool: &SqlitePool,
    current_password: &str,
    new_password: String,
) -> Result<(), IpcError> {
    validate_new_password(&new_password)?;
    let _operation = VAULT_OPERATIONS.write().await;
    let old_master = require_password(pool, current_password).await?;
    let (bundle, new_master) =
        crypto::create_verifier_blocking(Zeroizing::new(new_password)).await?;
    let verifier_json = serde_json::to_string(&bundle)
        .map_err(|e| IpcError::unknown(format!("verifier serialization failed: {e}")))?;

    // Transaktional: alle Secrets mit altem Key entschlüsseln, mit neuem
    // Schlüssel (frische Salts/Nonces) wieder verschlüsseln, Verifier tauschen.
    // Schlägt irgendetwas fehl → Rollback, alter Zustand bleibt (§06).
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(db_err)?;
    let rows = sqlx::query("SELECT key, ciphertext, nonce, salt, version FROM secret_meta")
        .fetch_all(&mut *tx)
        .await
        .map_err(db_err)?;
    for row in rows {
        let key: String = row.try_get("key").map_err(db_err)?;
        let ciphertext: String = row.try_get("ciphertext").map_err(db_err)?;
        let nonce: String = row.try_get("nonce").map_err(db_err)?;
        let salt: String = row.try_get("salt").map_err(db_err)?;
        let version: i64 = row.try_get("version").map_err(db_err)?;
        let plaintext = decrypt_secret_fields(
            version,
            &ciphertext,
            &nonce,
            &salt,
            Some(old_master.clone()),
        )
        .await?;
        let dto = encrypt_bundle_v1(&key, &plaintext, new_master.clone()).await?;
        upsert_secret_row(&mut *tx, &dto).await?;
    }
    sqlx::query("UPDATE security_meta SET verifier = ?1 WHERE id = 1")
        .bind(&verifier_json)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    tx.commit().await.map_err(db_err)?;

    vault().unlock(new_master);
    tracing::info!("security: Passwort geändert, alle Secrets neu verschlüsselt");
    Ok(())
}

#[tauri::command]
pub async fn security_encrypt_secret(
    key: String,
    plaintext: String,
) -> Result<EncryptedSecretDto, IpcError> {
    store_secret(db::pool()?, &key, &plaintext).await
}

async fn store_secret(
    pool: &SqlitePool,
    key: &str,
    plaintext: &str,
) -> Result<EncryptedSecretDto, IpcError> {
    if !registry::is_registered(key) {
        return Err(IpcError::validation(format!(
            "unregistered-secret-key: {key}"
        )));
    }
    if plaintext.is_empty() {
        return Err(IpcError::validation("plaintext must not be empty"));
    }
    let _operation = VAULT_OPERATIONS.read().await;
    let enabled = security_enabled(pool).await?;
    let dto = if enabled {
        let master = vault().master_copy().ok_or_else(IpcError::locked)?;
        encrypt_bundle_v1(key, plaintext.as_bytes(), master).await?
    } else {
        // App-Sicherheit deaktiviert → UNVERSCHLÜSSELT (v0). Keine
        // Scheinverschlüsselung; die UI zeigt den Zustand ehrlich an (§10).
        encrypt_bundle_v0(key, plaintext.as_bytes())
    };
    upsert_secret_row(pool, &dto).await?;
    Ok(dto)
}

#[tauri::command]
pub async fn security_decrypt_secret(key: String) -> Result<Option<String>, IpcError> {
    load_secret(db::pool()?, &key).await
}

async fn load_secret(pool: &SqlitePool, key: &str) -> Result<Option<String>, IpcError> {
    if !registry::is_registered(key) {
        return Err(IpcError::validation(format!(
            "unregistered-secret-key: {key}"
        )));
    }
    let _operation = VAULT_OPERATIONS.read().await;
    let row =
        sqlx::query("SELECT ciphertext, nonce, salt, version FROM secret_meta WHERE key = ?1")
            .bind(key)
            .fetch_optional(pool)
            .await
            .map_err(db_err)?;
    let Some(row) = row else { return Ok(None) };
    let ciphertext: String = row.try_get("ciphertext").map_err(db_err)?;
    let nonce: String = row.try_get("nonce").map_err(db_err)?;
    let salt: String = row.try_get("salt").map_err(db_err)?;
    let version: i64 = row.try_get("version").map_err(db_err)?;
    if version == SECRET_VERSION_PLAIN && security_enabled(pool).await? && !vault().is_unlocked() {
        return Err(IpcError::locked());
    }
    let master = if version == SECRET_VERSION_AES_GCM {
        Some(vault().master_copy().ok_or_else(IpcError::locked)?)
    } else {
        None
    };
    let plaintext = decrypt_secret_fields(version, &ciphertext, &nonce, &salt, master).await?;
    let text = String::from_utf8(plaintext)
        .map_err(|_| IpcError::unknown("stored secret is not valid UTF-8"))?;
    Ok(Some(text))
}

#[tauri::command]
pub async fn security_list_secret_keys() -> Result<Vec<String>, IpcError> {
    let pool = db::pool()?;
    let keys: Vec<String> = sqlx::query_scalar("SELECT key FROM secret_meta ORDER BY key")
        .fetch_all(pool)
        .await
        .map_err(db_err)?;
    // Defensive: nur registrierte Keys herausgeben (Schreibpfad validiert ohnehin).
    Ok(keys
        .into_iter()
        .filter(|k| registry::is_registered(k))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spaces_alone_are_not_a_new_password_but_still_open_an_old_vault() {
        let spaces = " ".repeat(MIN_PASSWORD_LEN);
        assert!(validate_new_password(&spaces).is_err());
        assert!(
            validate_new_password(&format!("  {}  ", "a".repeat(MIN_PASSWORD_LEN - 1))).is_err()
        );
        assert!(validate_new_password(&"a".repeat(MIN_PASSWORD_LEN)).is_ok());
        assert!(validate_password(&spaces).is_ok());
    }

    #[tokio::test]
    async fn concurrent_secret_write_uses_rotated_vault_key() {
        let _vault = crate::security::vault::GLOBAL_VAULT_TEST.lock().await;
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/001_initial.sql"))
            .execute(&pool)
            .await
            .unwrap();
        let old = uuid::Uuid::new_v4().to_string();
        let new = uuid::Uuid::new_v4().to_string();
        let (verifier, master) = crypto::create_verifier_blocking(Zeroizing::new(old.clone()))
            .await
            .unwrap();
        sqlx::query("INSERT INTO security_meta VALUES (1, 1, ?, 'now')")
            .bind(serde_json::to_string(&verifier).unwrap())
            .execute(&pool)
            .await
            .unwrap();
        vault().unlock(master);
        store_secret(&pool, "twitch.accessToken", "original-token")
            .await
            .unwrap();

        store_secret(&pool, "obs.password", "unchanged-password")
            .await
            .unwrap();

        let (rotated, written) = tokio::join!(
            biased;
            change_password(&pool, &old, new.clone()),
            store_secret(&pool, "twitch.accessToken", "refreshed-token"),
        );
        rotated.unwrap();
        assert_eq!(written.unwrap().version, SECRET_VERSION_AES_GCM);
        vault().lock();
        let verifier = parse_verifier(&load_meta(&pool).await.unwrap().unwrap()).unwrap();
        let master = crypto::verify_and_derive_blocking(verifier, Zeroizing::new(new))
            .await
            .unwrap();
        vault().unlock(master);
        assert_eq!(
            load_secret(&pool, "twitch.accessToken")
                .await
                .unwrap()
                .as_deref(),
            Some("refreshed-token")
        );
        assert_eq!(
            load_secret(&pool, "obs.password").await.unwrap().as_deref(),
            Some("unchanged-password")
        );
        vault().lock();
        upsert_secret_row(&pool, &encrypt_bundle_v0("obs.password", b"older-row"))
            .await
            .unwrap();
        assert!(matches!(
            load_secret(&pool, "obs.password").await,
            Err(error) if error.kind == crate::error::IpcErrorKind::Locked
        ));
        assert!(matches!(
            store_secret(&pool, "twitch.accessToken", "another-token").await,
            Err(error) if error.kind == crate::error::IpcErrorKind::Locked
        ));
    }
}
