//! Geteiltes Fehlversuchs-/Sperrmuster (§10, Befund 13.11.).
//!
//! Extrahiert aus `vault.rs` (dort seit dem Vault-Rate-Limit bewährt inkl.
//! Tests), damit das Overlay-Gateway DIESELBE Sperre übernimmt statt eine
//! zweite zu erfinden: nach [`MAX_FAILED_ATTEMPTS`] Fehlversuchen Sperre für
//! [`LOCKOUT`], Erfolg setzt Zähler UND Sperre zurück. Die Meldung enthält
//! das Token `rate-limited` (TS mappt es auf i18n, §06).
//!
//! Bewusst OHNE Persistenz: der Vault persistiert seinen Sperrzustand ins
//! Verifier-JSON, weil ein App-Neustart die Passwort-Sperre sonst umginge.
//! Das Gateway hält seine Pairings ohnehin nur im Speicher (mod.rs) — ein
//! Neustart entwertet alle Token, da gibt es keinen Sperrzustand zu retten.

use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

pub const MAX_FAILED_ATTEMPTS: u32 = 5;
pub const LOCKOUT: Duration = Duration::from_secs(30);

#[derive(Default)]
pub struct RateLimit {
    fails: u32,
    locked_until: Option<Instant>,
}

impl RateLimit {
    /// Läuft eine Sperre? Restsekunden als ehrliche Wartezeit (mindestens 1).
    pub fn locked_for(&self) -> Option<Duration> {
        let until = self.locked_until?;
        let now = Instant::now();
        if now < until {
            Some((until - now).max(Duration::from_secs(1)))
        } else {
            None
        }
    }

    /// Fehlversuch zählen; ab der Schwelle Sperre setzen und Zähler nullen
    /// (die Sperre läuft zeitbasiert, nicht über weitere Versuche).
    pub fn record_failure(&mut self) {
        self.fails += 1;
        if self.fails >= MAX_FAILED_ATTEMPTS {
            self.locked_until = Some(Instant::now() + LOCKOUT);
            self.fails = 0;
        }
    }

    /// Erfolg löscht Zähler und Sperre.
    pub fn record_success(&mut self) {
        self.fails = 0;
        self.locked_until = None;
    }

    /// Gerissener Zustand (Zähler am Limit, Sperre fehlt) → Sperre ergänzen
    /// (fail-closed). Wird von der Poisoning-Recovery genutzt.
    pub fn repair_torn_lock(&mut self) {
        if self.fails >= MAX_FAILED_ATTEMPTS && self.locked_until.is_none() {
            self.locked_until = Some(Instant::now() + LOCKOUT);
            self.fails = 0;
        }
    }

    /// Zählerstand (für Snapshot/Persistenz beim Vault).
    pub fn fails(&self) -> u32 {
        self.fails
    }

    /// Ablauf als Unix-ms (für die Vault-Persistenz); `None` = nicht gesperrt.
    pub fn locked_until_unix_ms(&self, unix_ms_now: i64) -> Option<i64> {
        self.locked_until.map(|until| {
            let remaining = until.saturating_duration_since(Instant::now());
            unix_ms_now + remaining.as_millis() as i64
        })
    }

    /// Persistierten Zustand übernehmen (nur Vault): Zähler anheben, Sperre
    /// auf die Restlaufzeit setzen — NIE verlängern, Deckel [`LOCKOUT`].
    pub fn adopt(&mut self, fails: u32, locked_until_ms: Option<i64>, unix_ms_now: i64) {
        self.fails = self.fails.max(fails);
        let Some(until_ms) = locked_until_ms else {
            return;
        };
        let remaining_ms = until_ms.saturating_sub(unix_ms_now);
        if remaining_ms <= 0 {
            return; // abgelaufen — kein Neuaufbau einer alten Sperre
        }
        let capped_ms = remaining_ms.min(LOCKOUT.as_millis() as i64) as u64;
        let until = Instant::now() + Duration::from_millis(capped_ms);
        match self.locked_until {
            Some(existing) if existing >= until => {}
            _ => self.locked_until = Some(until),
        }
    }
}

/// Mutex-Hülle mit Poisoning-Recovery (Muster aus `vault.rs`): ein Panic
/// mitten in `record_failure` kann „Zähler am Limit, Sperre fehlt"
/// hinterlassen. Der gerissene Zustand wird zur Sperre ergänzt (fail-closed)
/// statt unbegrenzt weiterzuzählen; das Poisoning wird danach GELÖSCHT,
/// sonst wäre jede folgende Anfrage ein Dauersperr-Opfer.
#[derive(Default)]
pub struct GuardedRateLimit {
    inner: Mutex<RateLimit>,
    /// Wer sperrt — steht im Log, damit eine Gateway-Sperre nicht wie eine Passwort-Sperre aussieht.
    scope: &'static str,
}

impl GuardedRateLimit {
    pub fn scoped(scope: &'static str) -> Self {
        Self {
            inner: Mutex::new(RateLimit::default()),
            scope,
        }
    }

    fn lock(&self) -> MutexGuard<'_, RateLimit> {
        match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => {
                let mut guard = poisoned.into_inner();
                guard.repair_torn_lock();
                Mutex::clear_poison(&self.inner);
                tracing::warn!("security: Rate-Limit-Mutex poisoned — Sperre wird nachgezogen");
                guard
            }
        }
    }

    pub fn locked_for(&self) -> Option<Duration> {
        self.lock().locked_for()
    }

    pub fn record_failure(&self) {
        let mut rate = self.lock();
        rate.record_failure();
        if rate.locked_for().is_some() {
            tracing::warn!(
                "{}: rate-limit ausgelöst ({} Fehlversuche, Sperre {} s)",
                if self.scope.is_empty() {
                    "security"
                } else {
                    self.scope
                },
                MAX_FAILED_ATTEMPTS,
                LOCKOUT.as_secs()
            );
        }
    }

    pub fn record_success(&self) {
        self.lock().record_success();
    }

    /// Nur für Tests: Sperre ablaufen lassen, ohne den Zähler zu löschen —
    /// prüft die echte Zeitlogik von `locked_for` (kein Sleep nötig).
    #[cfg(test)]
    pub fn expire_for_test(&self) {
        let mut rate = self.lock();
        rate.locked_until = Some(Instant::now() - Duration::from_millis(1));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn schwelle_sperrt_und_erfolg_setzt_zurueck() {
        let rate = GuardedRateLimit::default();
        assert!(rate.locked_for().is_none());
        for _ in 0..MAX_FAILED_ATTEMPTS - 1 {
            rate.record_failure();
            assert!(
                rate.locked_for().is_none(),
                "unter der Schwelle keine Sperre"
            );
        }
        rate.record_failure();
        assert!(rate.locked_for().is_some(), "Schwelle muss sperren");
        rate.record_success();
        assert!(
            rate.locked_for().is_none(),
            "Erfolg muss die Sperre löschen"
        );
    }

    #[test]
    fn ablauf_gibt_sperre_frei() {
        // Ablauf direkt in die Vergangenheit setzen (kein Sleep im Test).
        let rate = RateLimit {
            locked_until: Some(Instant::now() - Duration::from_millis(1)),
            ..Default::default()
        };
        assert!(
            rate.locked_for().is_none(),
            "abgelaufene Sperre sperrt nicht"
        );
    }

    #[test]
    fn poisoning_zieht_sperre_nach_und_bleibt_bedienbar() {
        let rate = Arc::new(GuardedRateLimit::default());
        let crashed = Arc::clone(&rate);
        let handle = std::thread::spawn(move || {
            let mut guard = crashed.inner.lock().expect("Lock im Test");
            guard.fails = MAX_FAILED_ATTEMPTS; // Sperre wurde nicht mehr gesetzt
            panic!("simulierter Absturz mitten in record_failure");
        });
        assert!(handle.join().is_err());
        assert!(
            rate.locked_for().is_some(),
            "gerissener Zustand muss zur Sperre ergänzt werden"
        );
        assert!(!rate.inner.is_poisoned(), "Poisoning muss gelöscht sein");
        rate.record_success();
        assert!(rate.locked_for().is_none());
    }
}
