//! Krypto-Primitiven (§10, CONVENTIONS §4.7.2) — Standardkonstruktion, KEIN
//! Eigenprotokoll:
//!
//! - **Argon2id** (Schlüsselableitung, kein Verschlüsselungsverfahren!) mit
//!   OWASP-Vorschlag m=64MiB, t=3, p=1, Output 32 Byte. Salt zufällig je
//!   Ableitung (16 Byte), wird mit dem Ciphertext gespeichert.
//! - **AES-256-GCM** für Secret-Werte. Nonce zufällig je Verschlüsselung
//!   (12 Byte), wird mitgespeichert.
//! - **zeroize** für Schlüsselmaterial im Speicher.
//! - Passwort-Verifier: Argon2id-PHC-String + separater Roh-Salt (Base64) als
//!   JSON-Bundle in `security_meta.verifier` — der Master-Key wird aus
//!   Passwort + Roh-Salt abgeleitet und lebt NUR im Speicher (vault.rs).
//!
//! Begründung der Parameter: docs/SECURITY.md (Etappe E).

use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit, Nonce};
use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Algorithm, Argon2, Params, Version,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::error::IpcError;

pub const ARGON2_M_KIB: u32 = 64 * 1024; // 64 MiB
pub const ARGON2_T_COST: u32 = 3;
pub const ARGON2_P_COST: u32 = 1;
pub const KEY_LEN: usize = 32;
pub const SALT_LEN: usize = 16;
pub const NONCE_LEN: usize = 12;

/// Version 0: unverschlüsselt (Base64-Klartext) — NUR bei deaktivierter
/// App-Sicherheit; die UI weist das ehrlich aus (§10).
pub const SECRET_VERSION_PLAIN: i64 = 0;
/// Version 1: Argon2id → AES-256-GCM.
pub const SECRET_VERSION_AES_GCM: i64 = 1;

/// JSON-Bundle in `security_meta.verifier`: PHC-String zur Passwortprüfung +
/// Roh-Salt (Base64) zur Master-Key-Ableitung.
///
/// `fails`/`locked_until_ms` (Befund 11.11.) tragen den Vault-Sperrzustand über
/// einen App-Neustart: bisher lag das Rate-Limit nur im Mutex, ein Neustart
/// setzte eine laufende Sperre zurück. Persistiert wird er HIER, weil
/// Migration 001 wegen der Backup-Checksummen eingefroren ist und zwei Zähler
/// keine eigene Spalte rechtfertigen. Beide Felder sind optional
/// (`#[serde(default)]`), damit ältere Verifier weiter lesbar bleiben, und
/// werden im Default-Zustand nicht serialisiert — das JSON-Format bleibt für
/// Altbestände (und für Backups) byte-kompatibel.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VerifierBundle {
    pub phc: String,
    pub salt_b64: String,
    /// Gezählte Fehlversuche seit dem letzten Erfolg.
    #[serde(default, skip_serializing_if = "fails_is_default")]
    pub fails: u32,
    /// Ablauf der Sperre als Unix-Zeit (ms); `None` = nicht gesperrt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked_until_ms: Option<i64>,
}

fn fails_is_default(value: &u32) -> bool {
    *value == 0
}

impl VerifierBundle {
    /// Mitgereisten Sperrzustand verwerfen (Befund 11.11.): das Bundle liegt
    /// auch in Backup-Containern (`BackupSecrets.verifier`) — ein Restore darf
    /// keine fremde (oder längst abgelaufene) Sperre in den lokalen Vault
    /// einschleppen. Der Export braucht das nicht, dort entsteht das Bundle
    /// frisch aus `create_verifier` und ist immer ungesperrt.
    pub fn without_rate_state(mut self) -> Self {
        self.fails = 0;
        self.locked_until_ms = None;
        self
    }
}

fn argon2() -> Argon2<'static> {
    let params = Params::new(ARGON2_M_KIB, ARGON2_T_COST, ARGON2_P_COST, Some(KEY_LEN))
        .expect("feste Argon2-Parameter sind gültig");
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
}

/// CSPRNG-Bytes (ThreadRng = ChaCha, OS-geseedet). rand 0.8s `Standard`
/// implementiert `Distribution` nicht für generische `[u8; N]` — `fill_bytes`
/// ist versionsstabil und gleichwertig sicher.
pub fn random_bytes<const N: usize>() -> [u8; N] {
    use rand::RngCore;
    let mut buf = [0u8; N];
    rand::thread_rng().fill_bytes(&mut buf);
    buf
}

pub fn b64_encode(bytes: &[u8]) -> String {
    B64.encode(bytes)
}

pub fn b64_decode(value: &str) -> Result<Vec<u8>, IpcError> {
    B64.decode(value.trim())
        .map_err(|e| IpcError::unknown(format!("stored value is not valid base64: {e}")))
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// Roh-Schlüssel (32 Byte) via Argon2id aus Secret-Material + 16-Byte-Salt.
pub fn derive_key(secret: &[u8], salt: &[u8]) -> Result<Zeroizing<Vec<u8>>, IpcError> {
    if salt.len() != SALT_LEN {
        return Err(IpcError::validation(format!(
            "salt must be exactly {SALT_LEN} bytes"
        )));
    }
    let mut out = Zeroizing::new(vec![0u8; KEY_LEN]);
    argon2()
        .hash_password_into(secret, salt, &mut out)
        .map_err(|e| IpcError::unknown(format!("key derivation failed: {e}")))?;
    Ok(out)
}

/// Neues Verifier-Bundle + daraus abgeleiteter Master-Key (für enable/change).
pub fn create_verifier(password: &str) -> Result<(VerifierBundle, Zeroizing<Vec<u8>>), IpcError> {
    let salt = random_bytes::<SALT_LEN>();
    let salt_b64 = b64_encode(&salt);
    // PHC-Hash (eigenes, im PHC-String eingebettetes Salt) NUR zur Verifikation.
    let phc = argon2()
        .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
        .map_err(|e| IpcError::unknown(format!("password hashing failed: {e}")))?
        .to_string();
    let master = derive_key(password.as_bytes(), &salt)?;
    Ok((
        VerifierBundle {
            phc,
            salt_b64,
            // Frischer Verifier = ungesperrt (Befund 11.11.).
            fails: 0,
            locked_until_ms: None,
        },
        master,
    ))
}

/// Passwort gegen Verifier prüfen und bei Erfolg den Master-Key ableiten.
/// `None` = falsches Passwort oder beschädigter Verifier (Fehler, kein Rat).
pub fn verify_and_derive(bundle: &VerifierBundle, password: &str) -> Option<Zeroizing<Vec<u8>>> {
    let parsed = PasswordHash::try_from(bundle.phc.as_str()).ok()?;
    argon2()
        .verify_password(password.as_bytes(), &parsed)
        .ok()?;
    let salt = b64_decode(&bundle.salt_b64).ok()?;
    derive_key(password.as_bytes(), &salt).ok()
}

// ── Async-Wrapper für die Produkt-Pfade (Befund 11.11.) ─────────────────────
//
// Argon2id ist reine CPU-Arbeit: eine Ableitung kostet bei m=64MiB/t=3 grob
// 100–300 ms, `verify_and_derive` sogar zwei (Verify + Master-Key). Lief das
// direkt im `#[tauri::command] async fn`, blockierte es einen tokio-Worker —
// und den teilt sich das Overlay-Gateway (axum). Bei 16 Secrets (je eine
// Ableitung pro Secret) hingen Overlay-Polling und das 150-ms-Fenster von
// `gateway_stop` für Sekunden. Deshalb: `spawn_blocking` (eigener Threadpool,
// blockiert keinen async-Worker). Die synchronen Varianten oben bleiben für
// Tests und Sync-Kontexte erhalten.
//
// `spawn_blocking` verlangt `'static`: Passwort und Schlüsselmaterial wandern
// als `Zeroizing`-KOPIE in den Task und werden dort beim Drop gelöscht.

/// `JoinError` (Panic/Abbruch des Tasks) ist ein ehrlicher Fehler — kein
/// `unwrap()` im Produkt-Pfad.
fn join_err(err: tokio::task::JoinError) -> IpcError {
    IpcError::unknown(format!("key derivation task failed: {err}"))
}

/// Async-Variante von [`derive_key`].
pub async fn derive_key_blocking(
    secret: Zeroizing<Vec<u8>>,
    salt: Vec<u8>,
) -> Result<Zeroizing<Vec<u8>>, IpcError> {
    tokio::task::spawn_blocking(move || derive_key(&secret, &salt))
        .await
        .map_err(join_err)?
}

/// Async-Variante von [`create_verifier`].
pub async fn create_verifier_blocking(
    password: Zeroizing<String>,
) -> Result<(VerifierBundle, Zeroizing<Vec<u8>>), IpcError> {
    tokio::task::spawn_blocking(move || create_verifier(&password))
        .await
        .map_err(join_err)?
}

/// Async-Variante von [`verify_and_derive`]. `None` = falsches Passwort,
/// beschädigter Verifier ODER abgebrochener Task — alle Fälle fail-closed
/// (kein Master-Key).
pub async fn verify_and_derive_blocking(
    bundle: VerifierBundle,
    password: Zeroizing<String>,
) -> Option<Zeroizing<Vec<u8>>> {
    tokio::task::spawn_blocking(move || verify_and_derive(&bundle, &password))
        .await
        .ok()
        .flatten()
}

/// AES-256-GCM: liefert (Nonce, Ciphertext) — Nonce zufällig je Aufruf.
pub fn aes_encrypt(key: &[u8], plaintext: &[u8]) -> Result<(Vec<u8>, Vec<u8>), IpcError> {
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| IpcError::unknown(format!("invalid key length: {e}")))?;
    let nonce = random_bytes::<NONCE_LEN>();
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce), plaintext)
        .map_err(|e| IpcError::unknown(format!("encryption failed: {e}")))?;
    Ok((nonce.to_vec(), ciphertext))
}

pub fn aes_decrypt(key: &[u8], nonce: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>, IpcError> {
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| IpcError::unknown(format!("invalid key length: {e}")))?;
    if nonce.len() != NONCE_LEN {
        return Err(IpcError::validation(format!(
            "nonce must be exactly {NONCE_LEN} bytes"
        )));
    }
    cipher
        .decrypt(Nonce::from_slice(nonce), ciphertext)
        .map_err(|_| IpcError::unknown("decryption failed (wrong key or corrupted ciphertext)"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derive_key_is_deterministic_per_salt() {
        let salt = [7u8; SALT_LEN];
        let a = derive_key(b"secret-material", &salt).unwrap();
        let b = derive_key(b"secret-material", &salt).unwrap();
        assert_eq!(*a, *b);
        let other_salt = [8u8; SALT_LEN];
        let c = derive_key(b"secret-material", &other_salt).unwrap();
        assert_ne!(*a, *c, "anderes Salt muss anderen Key ergeben");
    }

    #[test]
    fn derive_key_rejects_wrong_salt_len() {
        assert!(derive_key(b"x", &[1, 2, 3]).is_err());
    }

    #[test]
    fn aes_roundtrip() {
        let key = [3u8; KEY_LEN];
        let (nonce, ct) = aes_encrypt(&key, b"hallo cactus").unwrap();
        let pt = aes_decrypt(&key, &nonce, &ct).unwrap();
        assert_eq!(pt, b"hallo cactus");
    }

    #[test]
    fn aes_rejects_tampered_ciphertext() {
        let key = [3u8; KEY_LEN];
        let (nonce, mut ct) = aes_encrypt(&key, b"payload").unwrap();
        if let Some(b) = ct.first_mut() {
            *b ^= 0xFF;
        }
        assert!(aes_decrypt(&key, &nonce, &ct).is_err());
    }

    #[test]
    fn aes_nonce_is_random_per_call() {
        let key = [3u8; KEY_LEN];
        let (n1, _) = aes_encrypt(&key, b"same").unwrap();
        let (n2, _) = aes_encrypt(&key, b"same").unwrap();
        assert_ne!(n1, n2);
    }

    #[test]
    fn verifier_roundtrip() {
        let (bundle, master) = create_verifier("correct horse battery").unwrap();
        let derived = verify_and_derive(&bundle, "correct horse battery")
            .expect("richtiges Passwort muss verifizieren");
        assert_eq!(*derived, *master, "Master-Key muss reproduzierbar sein");
        assert!(
            verify_and_derive(&bundle, "wrong password").is_none(),
            "falsches Passwort darf nicht verifizieren"
        );
    }

    /// Befund 11.11.: Der Sperrzustand wandert als OPTIONALES Feld in das
    /// Verifier-JSON — Altbestände (ohne die Felder) müssen weiter parsen, und
    /// ein ungesperrtes Bundle muss das alte Format exakt beibehalten.
    #[test]
    fn altes_verifier_json_bleibt_lesbar_und_formatstabil() {
        let raw = r#"{"phc":"$argon2id$v=19$m=65536,t=3,p=1$c2FsdA$hash","salt_b64":"c2FsdHNhbHRzYWx0c2E="}"#;
        let bundle: VerifierBundle = serde_json::from_str(raw).unwrap();
        assert_eq!(bundle.fails, 0);
        assert_eq!(bundle.locked_until_ms, None);
        // Default-Felder werden nicht serialisiert → byte-identisches Format.
        let again = serde_json::to_string(&bundle).unwrap();
        assert_eq!(
            again, raw,
            "ungesperrtes Bundle darf das Format nicht ändern"
        );
    }

    #[test]
    fn verifier_mit_sperrzustand_parst_und_sanieren() {
        let raw = r#"{"phc":"p","salt_b64":"cw==","fails":4,"locked_until_ms":1893456000000}"#;
        let bundle: VerifierBundle = serde_json::from_str(raw).unwrap();
        assert_eq!(bundle.fails, 4);
        assert_eq!(bundle.locked_until_ms, Some(1_893_456_000_000));
        let (phc, salt_b64) = (bundle.phc.clone(), bundle.salt_b64.clone());
        let clean = bundle.without_rate_state();
        assert_eq!(clean.fails, 0, "Import darf keine fremde Sperre mitnehmen");
        assert_eq!(clean.locked_until_ms, None);
        assert_eq!(clean.phc, phc, "PHC-String bleibt unangetastet");
        assert_eq!(clean.salt_b64, salt_b64, "Roh-Salt bleibt unangetastet");
    }

    /// Die Async-Wrapper müssen exakt dieselben Ergebnisse liefern wie die
    /// Sync-Funktionen (gleiche Parameter, gleicher Master-Key).
    #[tokio::test]
    async fn blocking_wrapper_sind_wertgleich_zu_sync() {
        let salt = [5u8; SALT_LEN];
        let sync = derive_key(b"material", &salt).unwrap();
        let async_key = derive_key_blocking(Zeroizing::new(b"material".to_vec()), salt.to_vec())
            .await
            .unwrap();
        assert_eq!(*sync, *async_key);

        let (bundle, master) = create_verifier_blocking(Zeroizing::new("pw-minimum".to_string()))
            .await
            .unwrap();
        assert_eq!(bundle.fails, 0);
        assert_eq!(bundle.locked_until_ms, None);
        let derived =
            verify_and_derive_blocking(bundle.clone(), Zeroizing::new("pw-minimum".to_string()))
                .await
                .expect("richtiges Passwort muss verifizieren");
        assert_eq!(*derived, *master);
        assert!(
            verify_and_derive_blocking(bundle, Zeroizing::new("falsch-falsch".to_string()))
                .await
                .is_none(),
            "falsches Passwort darf keinen Master-Key liefern"
        );
    }
}
