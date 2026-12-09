//! Security-Modul (§10, CONVENTIONS §4.7.2) — IMPLEMENTIERT.
//!
//! - `registry.rs`: Rust-Spiegel von SECRET_KEYS + LEGACY_TTS_CREDENTIAL_PATHS
//!   mit Paritäts-Tests gegen `packages/contracts/src/security.ts`.
//! - `crypto.rs`: Argon2id (m=64MiB/t=3/p=1) → AES-256-GCM, zeroize;
//!   Verifier-Bundle (PHC + Roh-Salt) für den Master-Key.
//! - `vault.rs`: Master-Key NUR im Speicher + Rate-Limit (5 Versuche/30s).
//! - `rate_limit.rs`: das geteilte Fehlversuchs-/Sperrmuster (Vault UND
//!   Overlay-Gateway nutzen dieselbe Schwelle/Dauer, Befund 13.11.).
//! - `commands.rs`: die 9 IPC-Commands aus §4.6 inkl. ehrlicher
//!   Unverschlüsselt-Semantik bei deaktivierter App-Sicherheit (version 0/1).
//!
//! Legacy-TTS-Migration: Primitiven hier (registry), Orchestrierung in
//! `src/services/security` (TS) — der IPC-Katalog hat bewusst keine
//! Migrations-Commands (STANDBERICHT-Entscheidung).

pub mod commands;
pub mod crypto;
pub mod rate_limit;
pub mod registry;
pub mod vault;
