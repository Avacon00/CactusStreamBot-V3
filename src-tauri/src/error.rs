//! IPC-Fehlerkontrakt (CONVENTIONS §4.6, Briefing §06/§08).
//!
//! Alle Rust-Commands liefern `Result<T, IpcError>`. Der TS-Spiegel ist
//! `IpcError` in `@cactus/contracts` (kind/message/retryable, camelCase).
//! Fehler sind sichtbar und wiederholbar — `retryable` sagt der UI, ob ein
//! Retry-Button ehrlich ist. Keine Klartext-Tokens in Meldungen (§10).

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum IpcErrorKind {
    Validation,
    NotFound,
    Locked,
    Auth,
    Io,
    Provider,
    Timeout,
    Unknown,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IpcError {
    pub kind: IpcErrorKind,
    /// Nutzerverständige Nachricht (EN als technische Basis; die UI mappt
    /// bekannte Fälle auf i18n-Keys).
    pub message: String,
    pub retryable: bool,
}

impl IpcError {
    pub fn new(kind: IpcErrorKind, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            kind,
            message: message.into(),
            retryable,
        }
    }

    pub fn validation(message: impl Into<String>) -> Self {
        Self::new(IpcErrorKind::Validation, message, false)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(IpcErrorKind::NotFound, message, false)
    }

    /// Vault ist aktiviert, aber gesperrt — Entsperrung nötig (§10).
    pub fn locked() -> Self {
        Self::new(
            IpcErrorKind::Locked,
            "app security is locked — unlock first",
            false,
        )
    }

    pub fn auth(message: impl Into<String>) -> Self {
        Self::new(IpcErrorKind::Auth, message, false)
    }

    pub fn io(err: impl std::fmt::Display) -> Self {
        Self::new(IpcErrorKind::Io, err.to_string(), true)
    }

    pub fn provider(message: impl Into<String>) -> Self {
        Self::new(IpcErrorKind::Provider, message, true)
    }

    pub fn timeout(message: impl Into<String>) -> Self {
        Self::new(IpcErrorKind::Timeout, message, true)
    }

    pub fn unknown(message: impl Into<String>) -> Self {
        Self::new(IpcErrorKind::Unknown, message, false)
    }
}

impl std::fmt::Display for IpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}: {}", self.kind, self.message)
    }
}

impl std::error::Error for IpcError {}

impl From<std::io::Error> for IpcError {
    fn from(err: std::io::Error) -> Self {
        IpcError::io(err)
    }
}

impl From<serde_json::Error> for IpcError {
    fn from(err: serde_json::Error) -> Self {
        IpcError::validation(format!("invalid JSON payload: {err}"))
    }
}
