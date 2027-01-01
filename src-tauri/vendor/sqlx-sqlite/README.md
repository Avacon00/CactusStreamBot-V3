# SQLite driver for SQLx 0.8

Source: sqlx-sqlite 0.8.6 from crates.io, archive SHA-256
`c2d12fe70b2c1b4401038055f90f151b78208de1f9f89a7dbfd41587a10c3eea`.
The Rust sources and both upstream licenses are unchanged. The normalized
manifest changes only libsqlite3-sys from 0.30.1 to 0.39.1 to bundle
SQLite 3.54.1 (RUSTSEC-2026-0459). Tauri's SQL plugin still requires
SQLx 0.8. Remove this patch once the upstream driver accepts a fixed
binding. Recheck the locked dependency tree and backup/restore tests.
