//! Engine-Erkennung (§14): eSpeak NG / eSpeak im PATH suchen und ehrlich
//! melden (`available`), inkl. Versions-Probe mit Timeout. Kein erfundener
//! Erfolg: nicht gefunden = `available: false` (die UI zeigt den
//! Installationshinweis, `settings.tts.local.espeakMissing`).

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use tokio::process::Command;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsEngineInfoDto {
    pub id: String,
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsVoiceInfoDto {
    pub id: String,
    pub name: String,
    pub language: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gender: Option<String>,
    pub engine: String,
}

/// Reihenfolge = Präferenz (TtsEngineInfo.id aus contracts).
pub const ENGINE_IDS: [&str; 2] = ["espeak-ng", "espeak"];

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.is_file()
        && path
            .metadata()
            .map(|m| m.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}

fn find_in_path(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(name);
        if is_executable(&candidate) {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            let with_ext = dir.join(format!("{name}.exe"));
            if is_executable(&with_ext) {
                return Some(with_ext);
            }
        }
    }
    None
}

/// Bekannte System-Installationsverzeichnisse, geprüft VOR dem PATH.
///
/// Befund 11.11.: Die Engine-Wahl lief ausschließlich über PATH. Ein
/// beschreibbarer oder fremd gesetzter PATH-Eintrag — Dev-Setups,
/// `~/.local/bin`, oder die Lib-Mounts gepackter Desktop-Tools
/// (`/tmp/.mount_*/usr/bin`) — hätte damit beliebigen Code mit den Rechten der
/// App ausführen können, weil `run_espeak` den gefundenen Pfad direkt startet.
#[cfg(unix)]
const WELL_KNOWN_DIRS: &[&str] = &["/usr/bin", "/usr/local/bin", "/bin"];
#[cfg(not(unix))]
const WELL_KNOWN_DIRS: &[&str] = &[];

fn find_engine(name: &str) -> Option<PathBuf> {
    for dir in WELL_KNOWN_DIRS {
        let candidate = Path::new(dir).join(name);
        if is_executable(&candidate) {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            let with_ext = Path::new(dir).join(format!("{name}.exe"));
            if is_executable(&with_ext) {
                return Some(with_ext);
            }
        }
    }
    // Fallback bleibt PATH (Windows-Installationen, NixOS, eigene Setups).
    find_in_path(name)
}

async fn probe_version(path: &Path) -> Option<String> {
    let out = tokio::time::timeout(
        Duration::from_secs(5),
        Command::new(path).arg("--version").output(),
    )
    .await
    .ok()?
    .ok()?;
    if !out.status.success() {
        return None;
    }
    // eSpeak NG schreibt die Version nach stdout, ältere Builds teils nach
    // stderr — beide Quellen prüfen, erste Nicht-Leerzeile gewinnen lassen.
    for stream in [&out.stdout, &out.stderr] {
        let text = String::from_utf8_lossy(stream);
        if let Some(line) = text.lines().map(str::trim).find(|l| !l.is_empty()) {
            return Some(line.to_string());
        }
    }
    None
}

/// Beide Engine-Kandidaten prüfen — auch nicht verfügbare werden mit
/// `available: false` zurückgegeben (ehrliche Liste, keine Lücken).
pub async fn detect() -> Vec<TtsEngineInfoDto> {
    let mut out = Vec::new();
    for id in ENGINE_IDS {
        match find_engine(id) {
            Some(path) => {
                let version = probe_version(&path).await;
                out.push(TtsEngineInfoDto {
                    id: id.to_string(),
                    available: true,
                    path: Some(path.to_string_lossy().into_owned()),
                    version,
                });
            }
            None => out.push(TtsEngineInfoDto {
                id: id.to_string(),
                available: false,
                path: None,
                version: None,
            }),
        }
    }
    out
}

fn valid_voice_id(candidate: &str) -> bool {
    !candidate.is_empty()
        && candidate.chars().count() <= 64
        && !candidate.starts_with('-')
        && !candidate
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
}

fn parse_gender(age_gender: &str) -> Option<String> {
    let raw = age_gender.split('/').nth(1)?.trim();
    match raw {
        "" | "-" | "--" => None,
        other => Some(other.to_string()),
    }
}

/// Parst `espeak-ng --voices` / `espeak --voices` Zeilen-Ausgabe in sichere Voice-DTOs.
pub fn parse_voices_output(stdout: &str, engine_id: &str) -> Vec<TtsVoiceInfoDto> {
    let mut seen_ids = HashSet::new();
    let mut out = Vec::new();
    for line in stdout.lines() {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        if tokens.len() < 4 {
            continue;
        }
        // Header (`Pty Language ...`) überspringen — Priorität muss Zahl sein.
        if tokens[0].parse::<i32>().is_err() {
            continue;
        }
        let language = tokens[1].trim();
        let gender = parse_gender(tokens[2]);
        let name = tokens[3].replace('_', " ").trim().to_string();
        let file = tokens.get(4).copied().unwrap_or("").trim();
        let candidate = if !seen_ids.contains(language) {
            language
        } else if !file.is_empty() && !seen_ids.contains(file) {
            file
        } else {
            continue;
        };
        if !valid_voice_id(candidate) || name.is_empty() {
            continue;
        }
        seen_ids.insert(candidate.to_string());
        out.push(TtsVoiceInfoDto {
            id: candidate.to_string(),
            name,
            language: language.to_string(),
            gender,
            engine: engine_id.to_string(),
        });
    }
    out
}

/// Stimmen der ersten verfügbaren eSpeak-Engine ermitteln (ehrlich leer bei Fehlen).
pub async fn list_voices() -> Vec<TtsVoiceInfoDto> {
    for id in ENGINE_IDS {
        let Some(path) = find_engine(id) else {
            continue;
        };
        let Ok(Ok(out)) = tokio::time::timeout(
            Duration::from_secs(5),
            Command::new(&path).arg("--voices").output(),
        )
        .await
        else {
            continue;
        };
        if !out.status.success() {
            continue;
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        return parse_voices_output(&stdout, id);
    }
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_voices_extracts_unique_valid_voices() {
        let sample = "\
Pty Language       Age/Gender VoiceName          File                 Other Languages
 5  de             --/M      German             gmw/de
 2  en-us          --/M      English_(America)  gmw/en-us
 5  de             30/F      German_Alt         gmw/de-alt
 5  --bad          --/F      Invalid            -weird
";
        let voices = parse_voices_output(sample, "espeak-ng");
        assert_eq!(voices.len(), 3);
        assert_eq!(voices[0].id, "de");
        assert_eq!(voices[0].name, "German");
        assert_eq!(voices[0].gender.as_deref(), Some("M"));
        assert_eq!(voices[1].id, "en-us");
        assert_eq!(voices[1].name, "English (America)");
        assert_eq!(voices[2].id, "gmw/de-alt");
        assert_eq!(voices[2].gender.as_deref(), Some("F"));
    }
}
