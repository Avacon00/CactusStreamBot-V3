//! SQLite-Migrationen + Rust-seitiger Datenbank-Pool (CONVENTIONS §4.6).
//!
//! - Migrationen führt `tauri-plugin-sql` beim Start aus (`add_migrations`) —
//!   Schema-Quelle: `migrations/001_initial.sql` (abgeleitet aus
//!   packages/contracts). Bestehende Migrationen werden nie editiert; neue
//!   Migration = neue Datei + Eintrag in `migrations()`.
//! - Fachdaten-UI-Pfad bleibt plugin-sql im Frontend (`src/services/database/**`).
//! - Security/Backup brauchen NATIV Zugriff auf dieselbe Datei
//!   (`app_config_dir/cactus.db`, dort legt plugin-sql sie an) → eigener
//!   sqlx-Pool (`init` in `setup()`). WAL wird hier EXPLIZIT gesetzt —
//!   sqlx setzt journal_mode bewusst nie von selbst; WAL ist dateipersistent,
//!   beide Pools (nativ + plugin-sql) profitieren davon.

use std::path::Path;
use std::sync::OnceLock;

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
use sqlx::{Row, SqlitePool};
use tauri_plugin_sql::{Migration, MigrationKind};

use crate::error::IpcError;

pub const DB_URL: &str = "sqlite:cactus.db";
/// Dateiname, den plugin-sql für `DB_URL` im App-Config-Verzeichnis anlegt.
pub const DB_FILE: &str = "cactus.db";

static POOL: OnceLock<SqlitePool> = OnceLock::new();

pub fn migrations() -> Vec<Migration> {
    vec![
        Migration {
            version: 1,
            description: "initial schema (settings, commands, sounds, community, tts, security)",
            sql: include_str!("../migrations/001_initial.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 2,
            description: "reward_mappings unique index, query indexes and eventsub_seen table",
            sql: include_str!("../migrations/002_maintenance_and_indexes.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 3,
            description: "soundboard categories and reward metadata",
            sql: include_str!("../migrations/003_soundboard_metadata.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 4,
            description: "giveaway participation, response deadlines and prize evidence",
            sql: include_str!("../migrations/004_community_giveaways.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 5,
            description: "sound duration for soundboard pads",
            sql: include_str!("../migrations/005_sound_duration.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 6,
            description: "official Twitch polls and predictions",
            sql: include_str!("../migrations/006_official_polls_predictions.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 7,
            description: "chat quotes",
            sql: include_str!("../migrations/007_quotes.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 8,
            description: "actions and counters",
            sql: include_str!("../migrations/008_actions.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 9,
            description: "viewer samples for statistics",
            sql: include_str!("../migrations/009_viewer_samples.sql"),
            kind: MigrationKind::Up,
        },
    ]
}

/// Legt den Rust-seitigen Pool an (einmalig in `setup()`). Ehrlicher Fehler,
/// falls die Datenbank nicht geöffnet werden kann — kein stiller Weiterbetrieb.
pub fn init(config_dir: &Path) -> Result<(), IpcError> {
    let db_path = config_dir.join(DB_FILE);
    let opts = SqliteConnectOptions::new()
        .filename(&db_path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal);
    let pool = tauri::async_runtime::block_on(
        SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(opts),
    )
    .map_err(|e| IpcError::io(format!("could not open app database: {e}")))?;
    POOL.set(pool)
        .map_err(|_| IpcError::unknown("database pool already initialized"))?;
    Ok(())
}

pub fn pool() -> Result<&'static SqlitePool, IpcError> {
    POOL.get()
        .ok_or_else(|| IpcError::unknown("database pool not initialized"))
}

/// Schmaler Lesezugriff auf den JSON-Rohwert eines Settings-Keys
/// (`settingsRepo` schreibt `JSON.stringify(value)` in die Spalte `value`).
///
/// `Ok(None)` = Key nicht gesetzt. Ein Fehler der Datenbank (z. B. noch keine
/// Migration gelaufen) ist ein echter Fehler und wird nicht als „kein Wert"
/// versteckt — die Aufrufer entscheiden über ihren Default.
pub async fn setting_raw(key: &str) -> Result<Option<String>, IpcError> {
    let pool = pool()?;
    let row = sqlx::query("SELECT value FROM settings WHERE key = ?")
        .bind(key)
        .fetch_optional(pool)
        .await
        .map_err(|err| IpcError::io(format!("database error: {err}")))?;
    Ok(row.and_then(|row| row.try_get::<String, _>("value").ok()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::Executor;

    #[tokio::test]
    async fn migrations_dedupe_reward_mappings_and_create_indexes() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        let all = migrations();

        // Migration 1 ausführen und doppelte reward_id-Zeilen einspielen.
        pool.execute(all[0].sql).await.unwrap();
        sqlx::query(
            "INSERT INTO reward_mappings (id, reward_id, reward_title, kind, enabled, created_at_ms) VALUES (?, ?, ?, 'sound', 1, ?)",
        )
        .bind("map-old")
        .bind("rew-1")
        .bind("Alt")
        .bind(1_000_i64)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO reward_mappings (id, reward_id, reward_title, kind, enabled, created_at_ms) VALUES (?, ?, ?, 'tts', 1, ?)",
        )
        .bind("map-new")
        .bind("rew-1")
        .bind("Neu")
        .bind(2_000_i64)
        .execute(&pool)
        .await
        .unwrap();

        // Migration 2 ausführen -> Duplikat weg, neuer Eintrag bleibt, UNIQUE INDEX greift.
        pool.execute(all[1].sql).await.unwrap();

        let rows: Vec<String> =
            sqlx::query_scalar("SELECT id FROM reward_mappings WHERE reward_id = 'rew-1'")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(rows, vec!["map-new".to_string()]);

        let dup_err = sqlx::query(
            "INSERT INTO reward_mappings (id, reward_id, reward_title, kind, enabled, created_at_ms) VALUES ('map-dup', 'rew-1', 'Dup', 'sound', 1, 3000)",
        )
        .execute(&pool)
        .await;
        assert!(
            dup_err.is_err(),
            "UNIQUE INDEX muss doppelte reward_id abweisen"
        );

        // Tabelle eventsub_seen + Index vorhanden.
        let seen_exists: Option<String> = sqlx::query_scalar(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'eventsub_seen'",
        )
        .fetch_optional(&pool)
        .await
        .unwrap();
        assert_eq!(seen_exists.as_deref(), Some("eventsub_seen"));
    }

    #[tokio::test]
    async fn sound_duration_migration_keeps_existing_sounds_with_unknown_duration() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        let all = migrations();
        for migration in all.iter().filter(|migration| migration.version <= 4) {
            pool.execute(migration.sql).await.unwrap();
        }
        pool.execute(
            "INSERT INTO sounds (id, name, path, created_at_ms) VALUES ('s', 'Clap', '/media/clap.mp3', 10)",
        )
        .await
        .unwrap();
        let migration = all.iter().find(|migration| migration.version == 5).unwrap();
        pool.execute(migration.sql).await.unwrap();
        let row: (String, Option<i64>) =
            sqlx::query_as("SELECT name, duration_ms FROM sounds WHERE id = 's'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(row, ("Clap".to_string(), None));
        sqlx::query("UPDATE sounds SET duration_ms = 4200 WHERE id = 's'")
            .execute(&pool)
            .await
            .unwrap();
        let ms: Option<i64> = sqlx::query_scalar("SELECT duration_ms FROM sounds WHERE id = 's'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(ms, Some(4200));
    }

    #[tokio::test]
    async fn soundboard_migration_preserves_legacy_rows_and_reward_uniqueness() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        let all = migrations();
        pool.execute(all[0].sql).await.unwrap();
        pool.execute(all[1].sql).await.unwrap();
        pool.execute(
            "INSERT INTO sounds (id, name, path, created_at_ms)
               VALUES ('s', 'Clap', '/media/clap.mp3', 10);
             INSERT INTO reward_mappings (id, reward_id, kind, sound_id, tts_overrides, created_at_ms)
               VALUES ('m1', 'r1', 'sound', 's', NULL, 11),
                      ('m2', 'r2', 'tts', NULL, '{\"voiceId\":\"voice\"}', 12);",
        )
        .await
        .unwrap();

        let migration = all.iter().find(|migration| migration.version == 3).unwrap();
        pool.execute(migration.sql).await.unwrap();

        let sound: (String, Option<String>) =
            sqlx::query_as("SELECT path, category FROM sounds WHERE id = 's'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(sound, ("/media/clap.mp3".to_string(), None));

        let rows = sqlx::query("SELECT * FROM reward_mappings ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].get::<String, _>("kind"), "sound");
        assert_eq!(rows[0].get::<String, _>("sound_id"), "s");
        assert_eq!(rows[1].get::<String, _>("kind"), "tts");
        assert_eq!(
            rows[1].get::<String, _>("tts_overrides"),
            r#"{"voiceId":"voice"}"#
        );
        for row in &rows {
            assert_eq!(row.get::<Option<i64>, _>("show_alert"), None);
            assert_eq!(row.get::<Option<String>, _>("alert_text"), None);
            assert_eq!(row.get::<Option<String>, _>("video_path"), None);
            assert_eq!(row.get::<Option<i64>, _>("cost"), None);
        }

        pool.execute(
            "INSERT INTO reward_mappings (id, reward_id, kind, created_at_ms)
               VALUES ('m3', 'r3', 'song-request', 13);",
        )
        .await
        .unwrap();
        let duplicate = pool
            .execute(
                "INSERT INTO reward_mappings (id, reward_id, kind, video_path, created_at_ms)
                   VALUES ('m4', 'r1', 'webm', '/media/clap.webm', 14);",
            )
            .await
            .unwrap_err();
        assert!(duplicate.as_database_error().unwrap().is_unique_violation());
    }
}
