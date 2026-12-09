//! Echte Transaktionen für die Fachdaten-Repositories (§4.6, Befund 11.11.).
//!
//! **Warum dieser Command existiert:** `tauri-plugin-sql` 2.6.0 bietet KEINE
//! Transaktions-API (dist-js exportiert nur load/execute/select/close). Der
//! Frontend-Fallback in `src/services/database/client.ts` schickte
//! `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` als Einzel-Statements — ohne
//! Connection-Affinität: Der Plugin-Pool hält bis zu 10 Verbindungen und jedes
//! Statement holt sich eine beliebige. Sobald Concurrency den Pool auf ≥2
//! Connections wachsen ließ (z. B. `Promise.all`), konnten BEGIN, die inneren
//! Writes und COMMIT auf VERSCHIEDENEN Verbindungen landen. Die Folge: innere
//! Statements committeten einzeln, ROLLBACK lief ins Leere, und die
//! BEGIN-Connection blieb mit offener Schreibtransaktion im Pool — die hielt
//! den WAL-Schreiblock, bis `busy_timeout` (5 s) mit SQLITE_BUSY antwortete.
//!
//! **Lösung:** die Statements laufen hier über EINE gepinnte Verbindung
//! (`pool.begin()`), und zwar auf DEMSELBEN Pool, den plugin-sql benutzt
//! (`tauri_plugin_sql::DbInstances`) — kein zweiter Pool, also keine
//! Cross-Pool-Konkurrenz um die Schreibsperre.
//!
//! **Deklarative Bedingung:** `expectRowsAffected` rollt die ganze Transaktion
//! zurück, wenn ein Statement nicht exakt so viele Zeilen traf. Damit bleibt die
//! Geschäftslogik im Frontend (Read-Modify-Write), ohne dass innerhalb der
//! Transaktion verzweigt werden muss — z. B. Loyalty „Punkte dürfen nie
//! negativ werden" als `UPDATE … WHERE points + ? >= 0` mit Erwartung 1.
//!
//! Grenzen (ehrlich): `DbInstances` ist öffentliche, aber undokumentierte
//! Plugin-API. Ändert das Plugin sie, bricht der BUILD (kein stiller
//! Verhaltenswechsel). Der Command setzt voraus, dass das Frontend die DB
//! bereits geladen hat — sonst `not-found`.

use serde::{Deserialize, Serialize};
use sqlx::sqlite::{SqlitePool, SqliteRow};
use sqlx::{Column, Row, TypeInfo};
use tauri::State;
use tauri_plugin_sql::{DbInstances, DbPool};

use crate::db;
use crate::error::IpcError;

/// Obergrenze pro Transaktion — schützt vor versehentlich unbegrenzten Batches.
/// (Größere Mengen gehören in einzelne Transaktionen, z. B. Import-Chunks.)
const MAX_STATEMENTS: usize = 5_000;

/// Ein Statement der Transaktion. Werte werden IMMER gebunden, nie interpoliert.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TxStatement {
    pub sql: String,
    #[serde(default)]
    pub binds: Vec<serde_json::Value>,
    /// Optionale Bedingung: weicht `rowsAffected` ab → Rollback + Fehler.
    #[serde(default)]
    pub expect_rows_affected: Option<u64>,
}

/// Ergebnis je Statement — Spiegelform des plugin-sql-`QueryResult`, damit die
/// Repositories ihre `rowsAffected`-Prüfungen unverändert behalten können.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TxResult {
    pub rows_affected: u64,
    pub last_insert_id: i64,
    /// Nur bei Abfragen (`SELECT`/`PRAGMA`/`VALUES`/`WITH`) gesetzt.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<Vec<serde_json::Value>>,
}

fn db_err(err: sqlx::Error) -> IpcError {
    IpcError::io(format!("database error: {err}"))
}

/// Liefert Zeilen? Entscheidung über das erste Schlüsselwort — SQLite kennt
/// keine datenverändernden CTEs, `WITH` ist also immer eine Abfrage.
fn returns_rows(sql: &str) -> bool {
    // split_whitespace überspringt führenden Leerraum selbst — ein zusätzliches
    // trim_start() wäre redundant (clippy::trim_split_whitespace).
    let first = sql.split_whitespace().next().unwrap_or("");
    matches!(
        first.to_ascii_lowercase().as_str(),
        "select" | "pragma" | "values" | "with"
    )
}

type SqliteQuery<'q> = sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments<'q>>;

/// JSON-Wert typgetreu binden (Array/Object → JSON-TEXT, wie das Schema sie
/// speichert). Gleiche Regeln wie im Backup-Pfad.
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

/// Zeile → JSON-Objekt. Das Schema nutzt TEXT/INTEGER/REAL/JSON-TEXT; BLOB
/// kommt nicht vor und wird ehrlich als null abgebildet statt erfunden.
fn row_to_json(row: &SqliteRow) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    for (index, column) in row.columns().iter().enumerate() {
        let value = match column.type_info().name() {
            "INTEGER" | "BOOLEAN" => row
                .try_get::<i64, _>(index)
                .map(serde_json::Value::from)
                .unwrap_or(serde_json::Value::Null),
            "FLOAT" | "REAL" => row
                .try_get::<f64, _>(index)
                .map(serde_json::Value::from)
                .unwrap_or(serde_json::Value::Null),
            _ => row
                .try_get::<String, _>(index)
                .map(serde_json::Value::String)
                .unwrap_or(serde_json::Value::Null),
        };
        map.insert(column.name().to_string(), value);
    }
    serde_json::Value::Object(map)
}

async fn run_statement(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    statement: &TxStatement,
) -> Result<TxResult, IpcError> {
    if statement.sql.trim().is_empty() {
        return Err(IpcError::validation("empty SQL statement"));
    }
    if returns_rows(&statement.sql) {
        let mut q = sqlx::query(&statement.sql);
        for value in &statement.binds {
            q = bind_json_value(q, value);
        }
        let rows = q.fetch_all(&mut **tx).await.map_err(db_err)?;
        return Ok(TxResult {
            rows_affected: 0,
            last_insert_id: 0,
            rows: Some(rows.iter().map(row_to_json).collect()),
        });
    }
    let mut q = sqlx::query(&statement.sql);
    for value in &statement.binds {
        q = bind_json_value(q, value);
    }
    let outcome = q.execute(&mut **tx).await.map_err(db_err)?;
    Ok(TxResult {
        rows_affected: outcome.rows_affected(),
        last_insert_id: outcome.last_insert_rowid(),
        rows: None,
    })
}

/// Pool des Frontends (plugin-sql) holen — dieselbe Datei, derselbe Pool.
async fn frontend_pool(instances: &DbInstances) -> Result<SqlitePool, IpcError> {
    let map = instances.0.read().await;
    let pool = map.get(db::DB_URL).ok_or_else(|| {
        IpcError::not_found("database is not loaded — open it in the frontend first")
    })?;
    match pool {
        DbPool::Sqlite(pool) => Ok(pool.clone()),
        // Nur erreichbar, falls das Plugin je mit einem anderen Backend gebaut
        // wird — mit dem sqlite-Feature ist dieser Ast tot, soll aber nicht
        // still wegoptimiert werden.
        #[allow(unreachable_patterns)]
        _ => Err(IpcError::unknown("unsupported database backend")),
    }
}

/// `db_transaction` (§4.6): führt Statements atomar auf EINER Verbindung aus.
#[tauri::command]
pub async fn db_transaction(
    instances: State<'_, DbInstances>,
    statements: Vec<TxStatement>,
) -> Result<Vec<TxResult>, IpcError> {
    let pool = frontend_pool(&instances).await?;
    run_statements_or_rollback(&pool, &statements).await
}

/// Führt die Statements aus und rollt bei JEDEM Fehler vollständig zurück.
async fn run_statements_or_rollback(
    pool: &SqlitePool,
    statements: &[TxStatement],
) -> Result<Vec<TxResult>, IpcError> {
    let mut tx = match pool.begin().await {
        Ok(tx) => tx,
        Err(err) => return Err(db_err(err)),
    };
    match execute_all(&mut tx, statements).await {
        Ok(results) => {
            tx.commit().await.map_err(db_err)?;
            Ok(results)
        }
        Err(err) => {
            if let Err(rollback_err) = tx.rollback().await {
                tracing::warn!(%rollback_err, "db_transaction: rollback failed");
            }
            Err(err)
        }
    }
}

async fn execute_all(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    statements: &[TxStatement],
) -> Result<Vec<TxResult>, IpcError> {
    if statements.is_empty() {
        return Err(IpcError::validation(
            "transaction needs at least one statement",
        ));
    }
    if statements.len() > MAX_STATEMENTS {
        return Err(IpcError::validation(format!(
            "too many statements in one transaction ({} > {MAX_STATEMENTS})",
            statements.len()
        )));
    }
    let mut results = Vec::with_capacity(statements.len());
    for (index, statement) in statements.iter().enumerate() {
        let result = run_statement(tx, statement)
            .await
            .map_err(|e| IpcError::io(format!("statement #{index} failed: {e}")))?;
        if let Some(expected) = statement.expect_rows_affected {
            if result.rows_affected != expected {
                return Err(IpcError::validation(format!(
                    "statement #{index} affected {} row(s), expected {expected} — rolled back",
                    result.rows_affected
                )));
            }
        }
        results.push(result);
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use sqlx::sqlite::SqlitePoolOptions;

    /// In-Memory-SQLite mit EINER Verbindung: mehrere Connections hätten je
    /// eine eigene Datenbank (das Schema wäre nicht sichtbar).
    async fn test_pool() -> SqlitePool {
        SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("In-Memory-Pool muss aufgehen")
    }

    async fn seed(pool: &SqlitePool) {
        sqlx::query(
            "CREATE TABLE loyalty_accounts (
                user_id TEXT PRIMARY KEY,
                display_name TEXT NOT NULL,
                points INTEGER NOT NULL,
                updated_at_ms INTEGER NOT NULL
            )",
        )
        .execute(pool)
        .await
        .expect("Tabelle muss anlegbar sein");
        sqlx::query(
            "INSERT INTO loyalty_accounts (user_id, display_name, points, updated_at_ms)
             VALUES ('u1', 'viewer', 10, 0)",
        )
        .execute(pool)
        .await
        .expect("Startzeile muss geschrieben werden");
    }

    fn statement(sql: &str, binds: Vec<serde_json::Value>) -> TxStatement {
        TxStatement {
            sql: sql.to_string(),
            binds,
            expect_rows_affected: None,
        }
    }

    async fn points(pool: &SqlitePool, user_id: &str) -> i64 {
        sqlx::query_scalar("SELECT points FROM loyalty_accounts WHERE user_id = ?")
            .bind(user_id)
            .fetch_one(pool)
            .await
            .expect("Konto muss lesbar sein")
    }

    #[test]
    fn returns_rows_erkennet_abfragen() {
        assert!(returns_rows("SELECT * FROM t"));
        assert!(returns_rows("  select 1"));
        assert!(returns_rows("PRAGMA table_info(t)"));
        assert!(returns_rows("WITH x AS (SELECT 1) SELECT * FROM x"));
        assert!(!returns_rows("INSERT INTO t VALUES (1)"));
        assert!(!returns_rows("UPDATE t SET a = 1"));
        assert!(!returns_rows("DELETE FROM t"));
        assert!(!returns_rows(""));
    }

    #[tokio::test]
    async fn commit_schreibt_alle_statements() {
        let pool = test_pool().await;
        seed(&pool).await;
        let results = run_statements_or_rollback(
            &pool,
            &[
                statement(
                    "UPDATE loyalty_accounts SET points = points + ?, updated_at_ms = ? WHERE user_id = ?",
                    vec![json!(5), json!(100), json!("u1")],
                ),
                statement(
                    "INSERT INTO loyalty_accounts (user_id, display_name, points, updated_at_ms) VALUES (?, ?, ?, ?)",
                    vec![json!("u2"), json!("second"), json!(3), json!(100)],
                ),
            ],
        )
        .await
        .expect("Transaktion muss committen");

        assert_eq!(results.len(), 2);
        assert_eq!(results[0].rows_affected, 1);
        assert_eq!(points(&pool, "u1").await, 15);
        assert_eq!(points(&pool, "u2").await, 3);
    }

    #[tokio::test]
    async fn fehler_rollt_auch_bereits_geschriebenes_zurueck() {
        let pool = test_pool().await;
        seed(&pool).await;
        // Statement 1 ändert echt etwas, Statement 2 verletzt NOT NULL → die
        // Änderung aus Statement 1 MUSS weg sein (genau das leistete der
        // plugin-sql-Fallback nicht).
        let err = run_statements_or_rollback(
            &pool,
            &[
                statement(
                    "UPDATE loyalty_accounts SET points = 99 WHERE user_id = ?",
                    vec![json!("u1")],
                ),
                statement(
                    "INSERT INTO loyalty_accounts (user_id, display_name, points, updated_at_ms) VALUES (?, NULL, 1, 1)",
                    vec![json!("u3")],
                ),
            ],
        )
        .await
        .expect_err("muss scheitern");

        assert!(err.to_string().contains("statement #1"), "{err}");
        assert_eq!(points(&pool, "u1").await, 10, "Rollback muss wirken");
    }

    #[tokio::test]
    async fn expect_rows_affected_erzwingt_den_rollback() {
        let pool = test_pool().await;
        seed(&pool).await;
        // Loyalty-Muster: „Punkte dürfen nicht negativ werden" als Bedingung im
        // UPDATE; trifft es keine Zeile, darf NICHTS geschrieben bleiben.
        let statements = vec![
            TxStatement {
                sql: "UPDATE loyalty_accounts SET points = points + ? WHERE user_id = ? AND points + ? >= 0".to_string(),
                binds: vec![json!(-50), json!("u1"), json!(-50)],
                expect_rows_affected: Some(1),
            },
            statement(
                "UPDATE loyalty_accounts SET display_name = ? WHERE user_id = ?",
                vec![json!("hacker"), json!("u1")],
            ),
        ];
        let err = run_statements_or_rollback(&pool, &statements)
            .await
            .expect_err("Bedingung muss auslösen");

        assert!(err.to_string().contains("expected 1"), "{err}");
        assert_eq!(points(&pool, "u1").await, 10, "Punkte unverändert");
        let name: String =
            sqlx::query_scalar("SELECT display_name FROM loyalty_accounts WHERE user_id = 'u1'")
                .fetch_one(&pool)
                .await
                .expect("Name muss lesbar sein");
        assert_eq!(name, "viewer", "zweites Statement darf nicht greifen");
    }

    #[tokio::test]
    async fn abfrage_in_der_transaktion_liefert_zeilen() {
        let pool = test_pool().await;
        seed(&pool).await;
        let results = run_statements_or_rollback(
            &pool,
            &[statement(
                "SELECT user_id, points FROM loyalty_accounts WHERE user_id = ?",
                vec![json!("u1")],
            )],
        )
        .await
        .expect("Abfrage muss gehen");

        let rows = results[0].rows.as_ref().expect("Zeilen erwartet");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["user_id"], json!("u1"));
        assert_eq!(rows[0]["points"], json!(10));
    }

    #[tokio::test]
    async fn leere_liste_wird_abgelehnt() {
        let pool = test_pool().await;
        let err = run_statements_or_rollback(&pool, &[])
            .await
            .expect_err("leere Transaktion ist sinnlos");
        assert!(err.to_string().contains("at least one statement"), "{err}");
    }
}
