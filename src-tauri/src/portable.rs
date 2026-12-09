//! Portable Ausgabe (Windows-Ordner ohne Installer).
//!
//! `tauri.portable.conf.json` setzt `app.appDirectoriesOverride` auf `./data`: Tauri legt Datenbank, Medien,
//! Sicherungen, Protokolle und WebView-Daten dann neben die Programmdatei, das Benutzerprofil bleibt leer.
//! Hier steht nur, was darüber hinaus anders ist. Gebaut wird mit `npm run portable:build`.

use std::{
    fmt, fs,
    path::{Path, PathBuf, MAIN_SEPARATOR},
};

use sqlx::{Row, SqlitePool};
use tauri::utils::config::{AppDirectoriesOverride, Config};

/// Merkt sich in `data/`, wo der Ordner beim letzten Start lag.
const LOCATION_FILE: &str = "location.txt";

pub fn is_portable(config: &Config) -> bool {
    config.app.app_directories_override.is_some()
}

#[derive(Debug, PartialEq, Eq)]
pub enum StartProblem {
    /// Aus dem ZIP heraus gestartet: Windows entpackt dann nach Temp, die Daten gingen verloren.
    InsideArchive,
    NotWritable(PathBuf),
}

impl fmt::Display for StartProblem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InsideArchive => f.write_str(
                "Bitte zuerst das ganze ZIP entpacken (Rechtsklick → Alle extrahieren) und die App aus dem entpackten Ordner starten.",
            ),
            Self::NotWritable(path) => write!(
                f,
                "In diesen Ordner kann nicht geschrieben werden: {}\n\nVerschiebe den App-Ordner, zum Beispiel nach „Dokumente“.",
                path.display()
            ),
        }
    }
}

fn start_problem(data: &Path, temp: Option<&Path>) -> Option<StartProblem> {
    if temp.is_some_and(|temp| data.starts_with(temp)) {
        return Some(StartProblem::InsideArchive);
    }
    let probe = data.join(".write-test");
    let writable = fs::create_dir_all(data)
        .and_then(|()| fs::write(&probe, b""))
        .is_ok();
    let _ = fs::remove_file(&probe);
    (!writable).then(|| StartProblem::NotWritable(data.to_path_buf()))
}

/// Windows meldet Programmpfade teils als `\\?\C:\…`, vor allem nach einem Neustart durch die App selbst. Das `?`
/// darin zerlegt die Datenbankadresse der Oberfläche, deshalb die gewöhnliche Schreibweise.
fn without_verbatim_prefix(path: &Path) -> PathBuf {
    match path.to_str().and_then(|text| text.strip_prefix(r"\\?\")) {
        Some(rest) if rest.starts_with(r"UNC\") => PathBuf::from(format!(r"\\{}", &rest[4..])),
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => path.to_path_buf(),
    }
}

/// Legt den Datenordner VOR dem Start fest und prüft ihn. Tauri selbst löste `./data` unter Windows zu einem
/// `\\?\…`-Pfad auf, darum steht danach der fertige Ordner in der Konfiguration. Ist er unbrauchbar, läuft die
/// App nur bis zur Fehlermeldung, mit einem Wegwerfordner: weder stiller Abbruch noch Rückfall aufs Profil.
pub fn prepare(config: &mut Config) -> Option<StartProblem> {
    let Some(AppDirectoriesOverride::Root(root)) = &config.app.app_directories_override else {
        return None;
    };
    // `components` lässt das „./“ aus der Konfiguration weg.
    let data: PathBuf = without_verbatim_prefix(&std::env::current_exe().ok()?)
        .parent()?
        .join(root)
        .components()
        .collect();
    let temp = cfg!(windows).then(std::env::temp_dir);
    let problem = start_problem(&data, temp.as_deref());
    config.app.app_directories_override = Some(AppDirectoriesOverride::Root(match problem {
        Some(_) => std::env::temp_dir().join("cactus-portable-start"),
        None => data,
    }));
    problem
}

/// So viele frühere Orte merkt sich `location.txt`.
const MAX_PLACES: usize = 20;

/// Sounds, Alert-Bilder und Videos stehen mit vollem Pfad in der Datenbank. Wurde der Ordner verschoben (oder
/// hat der USB-Stick einen anderen Buchstaben), werden diese Pfade auf den neuen Ort umgeschrieben.
///
/// `location.txt` führt den aktuellen Ort und alle früheren. Bei jedem Start werden alle früheren umgeschrieben,
/// nicht nur der letzte: Eine Sicherung aus der Zeit vor einem Umzug bringt ihre alten Pfade beim Zurückspielen
/// wieder mit, und das Umschreiben ändert nichts, was schon stimmt.
pub async fn follow_move(pool: &SqlitePool, data: &Path) -> Result<(), sqlx::Error> {
    let marker = data.join(LOCATION_FILE);
    let current = data.to_string_lossy().into_owned();
    let before = fs::read_to_string(&marker).unwrap_or_default();
    let mut places: Vec<String> = before
        .lines()
        .map(|line| line.trim_end_matches('\r'))
        .filter(|line| !line.is_empty())
        .map(String::from)
        .collect();
    places.retain(|place| *place != current);
    for old in &places {
        relocate(pool, old, &current, MAIN_SEPARATOR).await?;
    }
    places.insert(0, current);
    places.truncate(MAX_PLACES);
    let after = places.join("\n");
    // Erst nach dem Umschreiben: Ein abgebrochener Lauf wird beim nächsten Start wiederholt.
    if after != before.trim_end() {
        fs::write(&marker, after.as_bytes())?;
    }
    Ok(())
}

/// Ersetzt `old/…` durch `new/…` in jeder Textspalte, auch in der maskierten Form innerhalb von JSON-Werten.
async fn relocate(
    pool: &SqlitePool,
    old: &str,
    new: &str,
    separator: char,
) -> Result<(), sqlx::Error> {
    let plain = (format!("{old}{separator}"), format!("{new}{separator}"));
    let escaped = |text: &str| {
        let quoted = serde_json::Value::from(text).to_string();
        quoted[1..quoted.len() - 1].to_string()
    };
    let in_json = (escaped(&plain.0), escaped(&plain.1));

    let mut transaction = pool.begin().await?;
    let columns = sqlx::query(
        "SELECT m.name, p.name FROM sqlite_master m, pragma_table_info(m.name) p \
         WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT LIKE '_sqlx%'",
    )
    .fetch_all(&mut *transaction)
    .await?;
    for row in columns {
        // Namen aus dem eigenen Schema, nicht aus Eingaben.
        let table: String = row.try_get(0)?;
        let column: String = row.try_get(1)?;
        let statement = format!(
            "UPDATE \"{table}\" SET \"{column}\" = replace(\"{column}\", ?1, ?2) \
             WHERE typeof(\"{column}\") = 'text' AND instr(\"{column}\", ?1) > 0"
        );
        for (from, to) in [&plain, &in_json] {
            sqlx::query(&statement)
                .bind(from)
                .bind(to)
                .execute(&mut *transaction)
                .await?;
        }
    }
    transaction.commit().await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sandbox() -> PathBuf {
        std::env::temp_dir().join(format!("cactus-portable-{}", uuid::Uuid::new_v4()))
    }

    #[tokio::test]
    async fn stored_file_paths_follow_a_moved_folder() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(
            "CREATE TABLE sounds (path TEXT, volume REAL); CREATE TABLE settings (value TEXT);",
        )
        .execute(&pool)
        .await
        .unwrap();
        let inside = r"E:\Bot\data\media\a.mp3";
        let outside = r"E:\Bot\data-alt\media\b.mp3";
        for path in [inside, outside] {
            sqlx::query("INSERT INTO sounds VALUES (?, 0.5)")
                .bind(path)
                .execute(&pool)
                .await
                .unwrap();
        }
        let json = serde_json::json!({ "image": inside }).to_string();
        sqlx::query("INSERT INTO settings VALUES (?)")
            .bind(&json)
            .execute(&pool)
            .await
            .unwrap();

        relocate(&pool, r"E:\Bot\data", r"F:\Neu\data", '\\')
            .await
            .unwrap();

        let paths: Vec<String> = sqlx::query_scalar("SELECT path FROM sounds")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(paths, [r"F:\Neu\data\media\a.mp3", outside]);
        let value: String = sqlx::query_scalar("SELECT value FROM settings")
            .fetch_one(&pool)
            .await
            .unwrap();
        let value: serde_json::Value = serde_json::from_str(&value).unwrap();
        assert_eq!(value["image"], r"F:\Neu\data\media\a.mp3");
    }

    #[tokio::test]
    async fn a_backup_restored_after_a_move_is_repaired_at_the_next_start() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql("CREATE TABLE sounds (path TEXT);")
            .execute(&pool)
            .await
            .unwrap();
        let (first, second) = (sandbox().join("data"), sandbox().join("data"));
        for dir in [&first, &second] {
            fs::create_dir_all(dir).unwrap();
        }
        let file = |dir: &Path| format!("{}/media/a.mp3", dir.display());
        let paths = || async {
            sqlx::query_scalar::<_, String>("SELECT path FROM sounds")
                .fetch_all(&pool)
                .await
                .unwrap()
        };

        follow_move(&pool, &first).await.unwrap();
        sqlx::query("INSERT INTO sounds VALUES (?)")
            .bind(file(&first))
            .execute(&pool)
            .await
            .unwrap();
        // Der Ordner zieht um (die Merkdatei zieht mit): Die Pfade folgen.
        fs::copy(first.join(LOCATION_FILE), second.join(LOCATION_FILE)).unwrap();
        follow_move(&pool, &second).await.unwrap();
        assert_eq!(paths().await, [file(&second)]);
        // Eine Sicherung von vorher wird zurückgespielt und bringt den alten Ort mit.
        sqlx::query("INSERT INTO sounds VALUES (?)")
            .bind(file(&first))
            .execute(&pool)
            .await
            .unwrap();
        follow_move(&pool, &second).await.unwrap();
        assert_eq!(paths().await, [file(&second), file(&second)]);
        let places = fs::read_to_string(second.join(LOCATION_FILE)).unwrap();
        assert_eq!(places.lines().count(), 2);
        // Wieder zurück am ersten Ort: auch der zweite wird wieder zum früheren.
        fs::copy(second.join(LOCATION_FILE), first.join(LOCATION_FILE)).unwrap();
        follow_move(&pool, &first).await.unwrap();
        assert_eq!(paths().await, [file(&first), file(&first)]);
        for dir in [first, second] {
            fs::remove_dir_all(dir.parent().unwrap()).unwrap();
        }
    }

    #[test]
    fn windows_paths_lose_the_prefix_that_breaks_the_database_address() {
        let plain = |text: &str| without_verbatim_prefix(Path::new(text));
        assert_eq!(
            plain(r"\\?\C:\Users\x\Bot\App.exe"),
            Path::new(r"C:\Users\x\Bot\App.exe")
        );
        assert_eq!(
            plain(r"\\?\UNC\nas\share\App.exe"),
            Path::new(r"\\nas\share\App.exe")
        );
        assert_eq!(plain(r"D:\Bot\App.exe"), Path::new(r"D:\Bot\App.exe"));
    }

    #[test]
    fn a_writable_folder_is_fine_and_keeps_no_probe_file() {
        let root = sandbox();
        let data = root.join("data");
        assert_eq!(start_problem(&data, None), None);
        assert_eq!(fs::read_dir(&data).unwrap().count(), 0);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_start_from_the_temp_folder_is_refused_before_anything_is_written() {
        let temp = sandbox();
        let data = temp.join("Temp1_app.zip").join("data");
        assert_eq!(
            start_problem(&data, Some(&temp)),
            Some(StartProblem::InsideArchive)
        );
        assert!(!temp.exists());
    }

    #[test]
    fn an_unusable_folder_is_reported() {
        let root = sandbox();
        fs::create_dir_all(&root).unwrap();
        // Eine Datei, wo der Ordner hingehört: schreiben unmöglich, auch als Administrator.
        let data = root.join("data");
        fs::write(&data, b"x").unwrap();
        assert_eq!(
            start_problem(&data, None),
            Some(StartProblem::NotWritable(data.clone()))
        );
        fs::remove_dir_all(root).unwrap();
    }
}
