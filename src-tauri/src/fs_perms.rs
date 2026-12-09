//! Private Dateien: Zugangsdaten, Datenbank, Backups und Protokolle gehören nur dem angemeldeten Nutzer.
//!
//! Vorher lagen Datenordner (775) und `cactus.db` samt WAL/SHM (644) für jeden lokalen Nutzer lesbar auf der
//! Platte; die Tresor-Einträge ohne App-Passwort sind nur Base64. Verzeichnisse bekommen 0700, Dateien 0600
//! (nur unix; auf Windows schützt das Benutzerprofil). Symlinks werden nie verfolgt. Fehler brechen den Start
//! nicht ab, sie werden geloggt.
//!
//! SQLite legt `-wal` und `-shm` mit den Rechten der Hauptdatei an: ist `cactus.db` 0600, sind sie es auch.

use std::path::Path;

#[cfg(unix)]
const PRIVATE_DIR: u32 = 0o700;
#[cfg(unix)]
const PRIVATE_FILE: u32 = 0o600;

/// Verschärft `root` und alles darunter (Verzeichnisse 0700, Dateien 0600).
pub fn harden_tree(root: &Path) {
    #[cfg(unix)]
    walk(root);
    #[cfg(not(unix))]
    let _ = root;
}

/// Verschärft nur dieses eine Verzeichnis (z. B. den Datenordner, in dem auch WebView-Daten liegen).
pub fn harden_dir_only(dir: &Path) {
    #[cfg(unix)]
    set_mode(dir, PRIVATE_DIR);
    #[cfg(not(unix))]
    let _ = dir;
}

#[cfg(unix)]
fn set_mode(path: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    if let Err(err) = std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)) {
        tracing::warn!(?path, %err, "could not restrict file permissions");
    }
}

#[cfg(unix)]
fn walk(path: &Path) {
    // symlink_metadata: einem Link wird nicht gefolgt (sonst würden Rechte außerhalb des Ordners geändert).
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return;
    };
    if meta.file_type().is_symlink() {
        return;
    }
    if meta.is_dir() {
        set_mode(path, PRIVATE_DIR);
        if let Ok(entries) = std::fs::read_dir(path) {
            for entry in entries.flatten() {
                walk(&entry.path());
            }
        }
    } else if meta.is_file() {
        set_mode(path, PRIVATE_FILE);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    fn mode(path: &Path) -> u32 {
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    fn temp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("cactus-perms-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn verzeichnisse_und_dateien_werden_privat() {
        let root = temp("tree");
        let sub = root.join("backups");
        std::fs::create_dir_all(&sub).unwrap();
        let db = root.join("cactus.db");
        let backup = sub.join("cactus-backup-x.json");
        std::fs::write(&db, "x").unwrap();
        std::fs::write(&backup, "{}").unwrap();
        for path in [&root, &sub] {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        for path in [&db, &backup] {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o644)).unwrap();
        }

        harden_tree(&root);

        assert_eq!(mode(&root), 0o700);
        assert_eq!(mode(&sub), 0o700);
        assert_eq!(mode(&db), 0o600);
        assert_eq!(mode(&backup), 0o600);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn symlinks_werden_nicht_verfolgt() {
        let root = temp("link");
        let outside = temp("outside");
        let target = outside.join("fremd.txt");
        std::fs::write(&target, "x").unwrap();
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o644)).unwrap();
        std::fs::set_permissions(&outside, std::fs::Permissions::from_mode(0o755)).unwrap();
        symlink(&target, root.join("link")).unwrap();
        symlink(&outside, root.join("dirlink")).unwrap();

        harden_tree(&root);

        assert_eq!(
            mode(&target),
            0o644,
            "Datei außerhalb darf unberührt bleiben"
        );
        assert_eq!(
            mode(&outside),
            0o755,
            "verlinktes Verzeichnis außerhalb darf unberührt bleiben"
        );
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn nur_ein_verzeichnis_ohne_inhalt_zu_aendern() {
        let root = temp("only");
        let file = root.join("webview.dat");
        std::fs::write(&file, "x").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o755)).unwrap();

        harden_dir_only(&root);

        assert_eq!(mode(&root), 0o700);
        assert_eq!(mode(&file), 0o644);
        let _ = std::fs::remove_dir_all(&root);
    }
}
