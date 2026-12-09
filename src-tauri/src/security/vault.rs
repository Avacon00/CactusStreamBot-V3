//! In-Memory-Vault + Rate-Limit (§10).
//!
//! Der Master-Key (Argon2id-Rohschlüssel) wird NIE persistiert — er lebt nur
//! zwischen `unlock`/`enable` und `lock`/`disable`/Prozessende im Speicher und
//! wird beim Verwerfen via `zeroize` gelöscht. Rate-Limit: nach
//! `MAX_FAILED_ATTEMPTS` Fehleingaben Sperre für `LOCKOUT` — Fehlermeldung
//! enthält das Token `rate-limited` (TS mappt es auf i18n, §06).
//!
//! Der SPERRZUSTAND (nicht der Schlüssel!) wird zusätzlich in die optionalen
//! Felder des Verifier-JSON-Bundles geschrieben (Befund 11.11.), damit ein
//! App-Neustart eine laufende Sperre nicht zurücksetzt — ohne Schema-Änderung,
//! Migration 001 ist wegen der Backup-Checksummen eingefroren.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use sqlx::SqlitePool;
use zeroize::Zeroizing;

use crate::error::IpcError;
use crate::security::crypto::VerifierBundle;
use crate::security::rate_limit::RateLimit;

// Das Sperrmuster lebt seit Befund 13.11. in `rate_limit.rs` (geteilt mit dem
// Overlay-Gateway). Die Schwelle bleibt hier re-exportiert (die Vault-Tests
// nutzen sie); LOCKOUT wird direkt aus rate_limit bezogen.
pub use crate::security::rate_limit::MAX_FAILED_ATTEMPTS;

#[derive(Default)]
pub struct Vault {
    master: Mutex<Option<Zeroizing<Vec<u8>>>>,
    rate: Mutex<RateLimit>,
    /// Wurde der persistierte Sperrzustand schon übernommen? Siehe
    /// `adopt_persisted_rate`.
    rate_adopted: AtomicBool,
}

static VAULT: OnceLock<Vault> = OnceLock::new();
/// Coordinates the SQLite security metadata and rows with the in-memory key.
/// Key transitions take the write guard through commit and key replacement.
pub(crate) static VAULT_OPERATIONS: tokio::sync::RwLock<()> = tokio::sync::RwLock::const_new(());

/// Tests, die den globalen Tresor ent- oder sperren, laufen nacheinander.
#[cfg(test)]
pub(crate) static GLOBAL_VAULT_TEST: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub fn vault() -> &'static Vault {
    VAULT.get_or_init(Vault::default)
}

/// Unix-Zeit in ms. `unwrap_or(0)` statt `unwrap()`: eine Systemuhr vor 1970
/// ist absurd, darf aber keinen Produkt-Pfad panicen lassen. 0 heißt
/// „persistierte Sperre ist abgelaufen" — der In-Memory-Zähler greift weiter.
fn unix_ms_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl Vault {
    /// Master-Key-Mutex mit Poisoning-Recovery (Befund 11.11.): Ein Panic
    /// mitten in `unlock`/`lock` hinterlässt einen halb geschriebenen Zustand.
    /// Früher wurde mit den Resten weitergearbeitet (`into_inner()`), jetzt
    /// wird der Schlüssel verworfen — definierter sicherer Zustand = GESPERRT
    /// (Drop der `Zeroizing`-Altlast nullt den Puffer). Das Poisoning wird
    /// dabei GELÖSCHT: bliebe es stehen, würde jeder folgende Zugriff den
    /// gerade entsperrten Vault sofort wieder leeren und die App wäre nicht
    /// mehr bedienbar.
    fn lock_master(&self) -> MutexGuard<'_, Option<Zeroizing<Vec<u8>>>> {
        match self.master.lock() {
            Ok(guard) => guard,
            Err(poisoned) => {
                let mut guard = poisoned.into_inner();
                *guard = None;
                Mutex::clear_poison(&self.master);
                tracing::warn!(
                    "security: Vault-Mutex poisoned — Master-Key verworfen, Vault ist gesperrt"
                );
                guard
            }
        }
    }

    /// Rate-Limit-Mutex mit Poisoning-Recovery (Befund 11.11.): Der einzig
    /// denkbare gerissene Zustand ist „Zähler schon am Limit, Sperre nicht
    /// mehr gesetzt" (Panic zwischen den beiden Schritten in `record_failure`).
    /// Er wird zur Sperre ergänzt (fail-closed) statt unbegrenzt
    /// weiterzuzählen; auch hier wird das Poisoning danach gelöscht.
    fn lock_rate(&self) -> MutexGuard<'_, RateLimit> {
        match self.rate.lock() {
            Ok(guard) => guard,
            Err(poisoned) => {
                let mut guard = poisoned.into_inner();
                guard.repair_torn_lock();
                Mutex::clear_poison(&self.rate);
                tracing::warn!("security: Rate-Limit-Mutex poisoned — Sperre wird nachgezogen");
                guard
            }
        }
    }

    pub fn is_unlocked(&self) -> bool {
        self.lock_master().is_some()
    }

    /// Master-Key übernehmen (zeroize beim späteren Drop) und Rate-Limit
    /// zurücksetzen.
    pub fn unlock(&self, master: Zeroizing<Vec<u8>>) {
        *self.lock_master() = Some(master);
        self.record_success();
    }

    pub fn lock(&self) {
        // take() + Drop → Zeroizing nullt den Pufferspeicher.
        let _ = self.lock_master().take();
    }

    /// Kopie des Master-Keys für asynchrone Arbeit (Kopie ist selbst
    /// `Zeroizing` — wird nach Gebrauch gelöscht).
    pub fn master_copy(&self) -> Option<Zeroizing<Vec<u8>>> {
        self.lock_master().clone()
    }

    /// Vor Passwortprüfung: läuft eine Sperre? Meldung enthält `rate-limited`.
    pub fn pre_check_rate(&self) -> Result<(), IpcError> {
        let rate = self.lock_rate();
        if let Some(remaining) = rate.locked_for() {
            let secs = remaining.as_secs().max(1);
            return Err(IpcError::auth(format!(
                "rate-limited: too many attempts, try again in {secs}s"
            )));
        }
        Ok(())
    }

    pub fn record_failure(&self) {
        let mut rate = self.lock_rate();
        rate.record_failure();
        if rate.locked_for().is_some() {
            tracing::warn!(
                "security: App-Passwort-Sperre ausgelöst ({} Fehlversuche)",
                MAX_FAILED_ATTEMPTS
            );
        }
    }

    pub fn record_success(&self) {
        self.lock_rate().record_success();
    }

    /// Persistierten Sperrzustand aus dem Verifier-Bundle übernehmen (Befund
    /// 11.11.) — muss VOR `pre_check_rate` laufen, sonst setzt jeder Neustart
    /// die Sperre zurück. Die Sperre wird dabei NIE verlängert: übernommen
    /// wird die Restlaufzeit bis zum gespeicherten Ablauf, gedeckelt auf
    /// `LOCKOUT` (eine zurückgestellte Systemuhr darf keine Dauersperre
    /// erzeugen). Eine bereits laufende, längere In-Memory-Sperre bleibt.
    pub fn adopt_persisted_rate(&self, bundle: &VerifierBundle) {
        // NUR EINMAL pro Vault-Instanz (Befund 11.11.): lief das bei JEDEM
        // require_password, holte ein persistierter Altzustand genau die
        // Versuche zurück, die `record_success` gerade gelöscht hat — denn
        // `persist_rate_state` kann fehlschlagen oder durch den Optimistic-Lock
        // (`WHERE verifier = ?2`) zum No-Op werden, dann steht in der DB weiter
        // der alte Zähler. Der Zweck der Persistenz ist der Kaltstart, nicht das
        // Nachziehen bei jedem Versuch.
        if self.rate_adopted.swap(true, Ordering::SeqCst) {
            return;
        }
        self.lock_rate()
            .adopt(bundle.fails, bundle.locked_until_ms, unix_ms_now());
    }

    /// Aktueller Sperrzustand zum Persistieren: Zähler + Ablauf als Unix-ms
    /// (unter DEMSELBEN Lock gelesen, damit beide Werte zusammenpassen).
    pub fn rate_snapshot(&self) -> (u32, Option<i64>) {
        let rate = self.lock_rate();
        (rate.fails(), rate.locked_until_unix_ms(unix_ms_now()))
    }

    /// Sperrzustand in `security_meta.verifier` fortschreiben (Befund 11.11.).
    ///
    /// `stored_verifier` ist der ROH gelesene JSON-Text und dient als
    /// Optimistic-Lock-Guard (`WHERE verifier = ?2`): läuft parallel ein
    /// `security_change_password`, wird unser UPDATE zum No-Op statt den
    /// frischen Verifier mit einem alten zu überschreiben (das würde alle
    /// Secrets unerreichbar machen). Der dann verlorene Zählerstand ist
    /// harmlos — ein neuer Verifier startet bei 0.
    ///
    /// Fehler werden NUR geloggt: ein nicht persistierbarer Zähler darf weder
    /// ein „wrong-password" noch ein erfolgreiches Entsperrfenster
    /// überlagern. Der In-Memory-Zähler bleibt in jedem Fall wirksam.
    pub async fn persist_rate_state(&self, pool: &SqlitePool, stored_verifier: &str) {
        let (fails, locked_until_ms) = self.rate_snapshot();
        let mut bundle: VerifierBundle = match serde_json::from_str(stored_verifier) {
            Ok(b) => b,
            Err(err) => {
                tracing::warn!(%err, "security: Verifier nicht lesbar — Sperrzustand nicht persistiert");
                return;
            }
        };
        if bundle.fails == fails && bundle.locked_until_ms == locked_until_ms {
            return; // Zustand unverändert — kein Schreibvorgang.
        }
        bundle.fails = fails;
        bundle.locked_until_ms = locked_until_ms;
        let Ok(updated) = serde_json::to_string(&bundle) else {
            tracing::warn!(
                "security: Verifier nicht serialisierbar — Sperrzustand nicht persistiert"
            );
            return;
        };
        let result =
            sqlx::query("UPDATE security_meta SET verifier = ?1 WHERE id = 1 AND verifier = ?2")
                .bind(&updated)
                .bind(stored_verifier)
                .execute(pool)
                .await;
        if let Err(err) = result {
            tracing::warn!(%err, "security: Sperrzustand nicht persistiert");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    /// `security_meta` exakt wie in Migration 001 (nur die Zeile id=1).
    async fn meta_pool(verifier: &str) -> SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory sqlite");
        sqlx::query(
            "CREATE TABLE security_meta (
               id         INTEGER PRIMARY KEY CHECK (id = 1),
               enabled    INTEGER NOT NULL DEFAULT 0,
               verifier   TEXT,
               created_at TEXT
             )",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO security_meta (id, enabled, verifier) VALUES (1, 1, ?1)")
            .bind(verifier)
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    async fn read_verifier(pool: &SqlitePool) -> String {
        sqlx::query_scalar::<_, String>("SELECT verifier FROM security_meta WHERE id = 1")
            .fetch_one(pool)
            .await
            .unwrap()
    }

    /// Altes Verifier-JSON OHNE die neuen Felder (Bestand vor Befund 11.11.).
    const LEGACY_VERIFIER: &str =
        r#"{"phc":"$argon2id$v=19$m=65536,t=3,p=1$c2FsdA$hash","salt_b64":"c2FsdHNhbHRzYWx0c2E="}"#;

    #[test]
    fn vault_lock_unlock_cycle() {
        let v = Vault::default();
        v.unlock(Zeroizing::new(vec![1u8; 32]));
        assert!(v.is_unlocked());
        assert!(v.master_copy().is_some());
        v.lock();
        assert!(!v.is_unlocked());
        assert!(v.master_copy().is_none());
    }

    #[test]
    fn rate_limit_message_contains_token() {
        let v = Vault::default();
        v.record_success();
        assert!(v.pre_check_rate().is_ok());
        for _ in 0..MAX_FAILED_ATTEMPTS {
            v.record_failure();
        }
        let err = v.pre_check_rate().expect_err("muss sperren");
        assert!(err.message.contains("rate-limited"));
        v.record_success();
        assert!(v.pre_check_rate().is_ok());
    }

    /// Befund 11.11.: Die Sperre muss einen App-Neustart überleben — zweiter
    /// Vault, gleicher persistierter Zustand, keine Schema-Änderung.
    #[tokio::test]
    async fn sperrzustand_ueberlebt_neustart_und_wird_nach_erfolg_geloescht() {
        let pool = meta_pool(LEGACY_VERIFIER).await;

        // Bestand ohne neue Felder: parst, sperrt nicht.
        let legacy: VerifierBundle = serde_json::from_str(LEGACY_VERIFIER).unwrap();
        assert_eq!(legacy.fails, 0);
        assert_eq!(legacy.locked_until_ms, None);

        let first = Vault::default();
        first.adopt_persisted_rate(&legacy);
        assert!(first.pre_check_rate().is_ok(), "Legacy darf nicht sperren");
        for _ in 0..MAX_FAILED_ATTEMPTS {
            first.record_failure();
        }
        assert!(first.pre_check_rate().is_err());
        first.persist_rate_state(&pool, LEGACY_VERIFIER).await;

        let stored = read_verifier(&pool).await;
        let persisted: VerifierBundle = serde_json::from_str(&stored).unwrap();
        assert!(
            persisted.locked_until_ms.is_some(),
            "Sperre muss im Verifier-JSON stehen"
        );
        assert_eq!(
            persisted.phc, legacy.phc,
            "PHC-String darf nicht angetastet werden"
        );

        // „Neustart": frischer Vault übernimmt den persistierten Zustand.
        let second = Vault::default();
        second.adopt_persisted_rate(&persisted);
        let err = second
            .pre_check_rate()
            .expect_err("Sperre muss den Neustart überleben");
        assert!(err.message.contains("rate-limited"));

        // Erfolg löscht Zähler + Sperre wieder (Format bleibt Legacy-kompatibel).
        second.record_success();
        second.persist_rate_state(&pool, &stored).await;
        let cleared = read_verifier(&pool).await;
        assert_eq!(cleared, LEGACY_VERIFIER, "Zustand 0/None = altes Format");

        pool.close().await;
    }

    /// Befund 11.11.: Der Optimistic-Lock-Guard darf einen parallel
    /// gewechselten Verifier (change_password) nicht mit einem alten
    /// überschreiben.
    #[tokio::test]
    async fn persist_guard_ueberschreibt_keinen_frischen_verifier() {
        let pool = meta_pool(LEGACY_VERIFIER).await;
        let fresh = r#"{"phc":"neu","salt_b64":"bmV1"}"#;
        sqlx::query("UPDATE security_meta SET verifier = ?1 WHERE id = 1")
            .bind(fresh)
            .execute(&pool)
            .await
            .unwrap();

        let v = Vault::default();
        v.record_failure();
        // Persistiert mit dem VERALTETEN Rohwert (Rennfall) → No-Op.
        v.persist_rate_state(&pool, LEGACY_VERIFIER).await;
        assert_eq!(
            read_verifier(&pool).await,
            fresh,
            "frischer Verifier muss unangetastet bleiben"
        );
        pool.close().await;
    }

    /// Befund 11.11.: Eine abgelaufene persistierte Sperre darf nicht
    /// wiederauferstehen (sonst sperrt ein altes Backup dauerhaft).
    #[test]
    fn abgelaufene_persistierte_sperre_sperrt_nicht() {
        let json = format!(
            r#"{{"phc":"p","salt_b64":"cw==","fails":0,"locked_until_ms":{}}}"#,
            unix_ms_now() - 1_000
        );
        let bundle: VerifierBundle = serde_json::from_str(&json).unwrap();
        let v = Vault::default();
        v.adopt_persisted_rate(&bundle);
        assert!(v.pre_check_rate().is_ok());
    }

    /// Befund 11.11.: Ein importiertes Backup darf keine fremde Sperre
    /// einschleppen — `without_rate_state` ist genau dafür da.
    #[test]
    fn backup_bundle_sperrt_lokalen_vault_nicht() {
        let json = format!(
            r#"{{"phc":"p","salt_b64":"cw==","fails":{MAX_FAILED_ATTEMPTS},"locked_until_ms":{}}}"#,
            unix_ms_now() + 60_000
        );
        let bundle: VerifierBundle = serde_json::from_str(&json).unwrap();

        // Testannahme: unbereinigt WÜRDE die fremde Sperre greifen.
        let dirty = Vault::default();
        dirty.adopt_persisted_rate(&bundle);
        assert!(
            dirty.pre_check_rate().is_err(),
            "unsaniertes Bundle muss sperren"
        );

        // Import-Pfad: saniert bleibt der Vault bedienbar.
        let clean = Vault::default();
        clean.adopt_persisted_rate(&bundle.without_rate_state());
        assert!(
            clean.pre_check_rate().is_ok(),
            "ein Backup darf keine fremde Sperre einschleppen"
        );
    }

    /// Befund 11.11.: Panic mitten in einer Vault-Mutation → Poisoning. Der
    /// Schlüsselrest darf nicht weiterbenutzt werden, und der Vault muss
    /// danach wieder entsperrbar bleiben (App bleibt bedienbar).
    #[test]
    fn poisoning_setzt_vault_auf_gesperrt_zurueck() {
        let v = Arc::new(Vault::default());
        v.unlock(Zeroizing::new(vec![9u8; 32]));
        assert!(v.is_unlocked());

        let crashed = Arc::clone(&v);
        let handle = std::thread::spawn(move || {
            // Guard holen, Zustand „halb" ändern, dann panicen.
            let mut guard = crashed.master.lock().expect("Lock im Test");
            *guard = Some(Zeroizing::new(vec![1u8; 32]));
            panic!("simulierter Absturz mitten in der Vault-Mutation");
        });
        assert!(handle.join().is_err(), "Thread muss panicen");
        assert!(v.master.is_poisoned(), "Testannahme: Mutex vergiftet");

        assert!(
            !v.is_unlocked(),
            "nach Poisoning darf kein Schlüsselrest nutzbar sein"
        );
        assert!(v.master_copy().is_none());
        assert!(
            !v.master.is_poisoned(),
            "Recovery muss das Poisoning löschen, sonst ist der Vault Dauersperr-Opfer"
        );
        v.unlock(Zeroizing::new(vec![2u8; 32]));
        assert!(
            v.is_unlocked(),
            "Vault muss nach der Recovery wieder bedienbar sein"
        );
        v.lock();
    }

    /// Befund 11.11.: Gerissener Rate-Limit-Zustand (Zähler am Limit, Sperre
    /// fehlt) wird zur Sperre ergänzt statt weiterzuzählen.
    #[test]
    fn poisoning_im_rate_limit_zieht_sperre_nach() {
        let v = Arc::new(Vault::default());
        let crashed = Arc::clone(&v);
        let handle = std::thread::spawn(move || {
            let mut guard = crashed.rate.lock().expect("Lock im Test");
            // Zähler am Limit, Sperre wurde nicht mehr gesetzt: adopt() hebt
            // den Zähler an, ohne eine Sperre zu setzen (locked_until_ms=None).
            guard.adopt(MAX_FAILED_ATTEMPTS, None, 0);
            panic!("simulierter Absturz mitten in record_failure");
        });
        assert!(handle.join().is_err());

        let err = v
            .pre_check_rate()
            .expect_err("gerissener Zustand muss zur Sperre ergänzt werden");
        assert!(err.message.contains("rate-limited"));
        assert!(!v.rate.is_poisoned(), "Poisoning muss gelöscht sein");
        v.record_success();
        assert!(
            v.pre_check_rate().is_ok(),
            "nach der Recovery muss der Vault bedienbar bleiben"
        );
    }

    /// Befund 11.11.: Der persistierte Sperrzustand darf nur beim Kaltstart
    /// übernommen werden. Würde er bei jedem Versuch nachgezogen, holte ein in
    /// der DB stehengebliebener Altzähler genau die Versuche zurück, die
    /// `record_success` gerade gelöscht hat (Persistenz kann fehlschlagen oder
    /// durch den Optimistic-Lock zum No-Op werden).
    #[test]
    fn adoption_gilt_nur_einmal_pro_vault_instanz() {
        let bundle: VerifierBundle = serde_json::from_str(r#"{"phc":"x","salt_b64":"","fails":4}"#)
            .expect("Test-Verifier muss parsebar sein");
        let v = Vault::default();

        v.adopt_persisted_rate(&bundle);
        assert_eq!(v.rate_snapshot().0, 4, "Kaltstart übernimmt den Zähler");

        v.record_success();
        assert_eq!(v.rate_snapshot().0, 0, "Erfolg löscht den Zähler");

        v.adopt_persisted_rate(&bundle);
        assert_eq!(
            v.rate_snapshot().0,
            0,
            "ein zweiter Aufruf darf den Altzähler nicht zurückholen"
        );
        assert!(v.pre_check_rate().is_ok());
    }
}
