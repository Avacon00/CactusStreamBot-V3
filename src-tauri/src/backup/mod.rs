//! Backup-Modul (§10/§20, CONVENTIONS §4.6/§4.7) — IMPLEMENTIERT.
//!
//! - `container.rs`: JSON-Container (`content` + `sha256` über die
//!   Value-Serialisierung), Tabellen-Whitelist, Row→JSON-Mapping.
//! - `commands.rs`: create/list/verify/restore mit Preserve/Replace-Politiken
//!   (transaktional je Tabelle), RestoreReport mit drei Listen,
//!   Secret-Neuableitung via Backup-Passwort, Pfad-Guard aufs Backup-Verzeichnis.
//!
//! Preserve/Replace + Checksummen-Pfad haben eigene Tests (container.rs;
//! DB-Integrationstests folgen, sobald `cargo test` läuft — BLOCKIERT-Hinweis
//! im Standbericht).

pub mod commands;
pub mod container;
