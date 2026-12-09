//! IPC-Commands des lokalen TTS-Moduls (Namen + Pfade verbindlich, §4.6).
//! Payloads spiegeln LocalTtsRequest/LocalTtsResult/TtsEngineInfo aus
//! @cactus/contracts.
//!
//! Sicherheits-/Ehrlichkeitsregeln (§14):
//! - eSpeak-Aufruf NUR via args-Array + Text über stdin — niemals
//!   Shell-Kommando-Zusammensetzung.
//! - Eingaben werden validiert (Grenzen abgelehnt, nicht still geklemmt).
//! - Timeout (30s), Abbruch via Job-IDs, Base64-Größen-Cap.
//! - Abbruch lehnt `tts_synthesize` mit der Marke `job-cancelled` ab —
//!   das TS-Mapping setzt daraus TtsJobState "aborted" (keine simulierte
//!   Sprachausgabe, echte Ergebnis-/Fehlerpfade).

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::Serialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::Notify;

use crate::error::{IpcError, IpcErrorKind};
use crate::local_tts::{engine, wav};

pub const MAX_TEXT_CHARS: usize = 5000;
pub const MAX_WAV_BYTES: usize = 12 * 1024 * 1024;
pub const SYNTH_TIMEOUT: Duration = Duration::from_secs(30);
pub const WAIT_POLL_MS: u64 = 50;
/// Fehler-Marke für Abbruch — TS mappt sie auf TtsJobState "aborted".
pub const CANCEL_MESSAGE: &str = "job-cancelled";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalTtsResultDto {
    pub job_id: String,
    pub wav_base64: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
}

fn cancel_registry() -> MutexGuard<'static, HashMap<String, Arc<Notify>>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, Arc<Notify>>>> = OnceLock::new();
    let mutex = REGISTRY.get_or_init(|| Mutex::new(HashMap::new()));
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

async fn run_espeak(
    program: &std::path::Path,
    text: &str,
    voice: Option<&str>,
    rate: Option<u32>,
    pitch: Option<u32>,
    volume: Option<u32>,
    cancel: Arc<Notify>,
) -> Result<Vec<u8>, IpcError> {
    // Args-Array NIE Shell-Kommando-Zusammensetzung (§14).
    let mut cmd = Command::new(program);
    cmd.arg("--stdout");
    if let Some(v) = voice {
        cmd.arg("-v").arg(v);
    }
    if let Some(r) = rate {
        cmd.arg("-s").arg(r.to_string());
    }
    if let Some(p) = pitch {
        cmd.arg("-p").arg(p.to_string());
    }
    if let Some(a) = volume {
        cmd.arg("-a").arg(a.to_string());
    }
    cmd.stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd
        .spawn()
        .map_err(|e| IpcError::provider(format!("could not start espeak: {e}")))?;

    // Text via stdin übergeben und schließen (EOF = Eingabeende).
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(text.as_bytes())
            .await
            .map_err(|e| IpcError::provider(format!("could not write text to espeak: {e}")))?;
        // Drop von `stdin` schließt den Stream — eSpeak beginnt die Synthese.
    }

    // stdout/stderr in parallelen Tasks lesen (Pipe-Deadlock vermeiden).
    let stdout_task = {
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| IpcError::unknown("espeak stdout pipe missing"))?;
        tokio::spawn(async move {
            let mut buf = Vec::new();
            // Begrenzt lesen (Befund 11.11.): ohne Cap wurde die Ausgabe
            // unbegrenzt gepuffert und die Größenprüfung auf MAX_WAV_BYTES griff
            // erst DANACH — ein ersetzter oder fehlerhafter eSpeak-Prozess
            // (Engine-Suche läuft über PATH) konnte den App-Speicher leerfahren,
            // bevor die Prüfung je lief. +1 Byte, damit „zu groß" sicher erkannt
            // und ehrlich gemeldet wird statt still zu kürzen.
            let mut limited = stdout.take((MAX_WAV_BYTES + 1) as u64);
            limited.read_to_end(&mut buf).await.map(|_| buf)
        })
    };
    let stderr_task = {
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| IpcError::unknown("espeak stderr pipe missing"))?;
        tokio::spawn(async move {
            let mut buf = Vec::new();
            // stderr nur als Diagnose-Auszug (max. 300 Zeichen) gebraucht —
            // ebenfalls deckeln, kein unbegrenzter Puffer.
            let mut limited = stderr.take(64 * 1024);
            let _ = limited.read_to_end(&mut buf).await;
            buf
        })
    };

    // Warten mit Timeout + Abbruch. `try_wait`-Polling statt blockierendem
    // `child.wait()` im select! — sonst kollidieren die Borrows der Zweige.
    let wait_result = tokio::time::timeout(SYNTH_TIMEOUT, async {
        loop {
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(WAIT_POLL_MS)) => {
                    match child.try_wait() {
                        Ok(Some(status)) => return Ok::<std::process::ExitStatus, IpcError>(status),
                        Ok(None) => continue,
                        Err(e) => return Err(IpcError::provider(format!("espeak process error: {e}"))),
                    }
                }
                _ = cancel.notified() => {
                    let _ = child.start_kill();
                    let _ = child.wait().await;
                    return Err(IpcError::new(IpcErrorKind::Unknown, CANCEL_MESSAGE, false));
                }
            }
        }
    })
    .await;

    let status = match wait_result {
        Ok(inner) => inner?,
        Err(_) => {
            let _ = child.start_kill();
            let _ = child.wait().await;
            return Err(IpcError::timeout("local TTS synthesis timed out"));
        }
    };
    drop(child);

    let wav_bytes = stdout_task
        .await
        .map_err(|e| IpcError::unknown(format!("audio reader task failed: {e}")))?
        .map_err(|e| IpcError::provider(format!("could not read espeak output: {e}")))?;

    if !status.success() {
        // stderr-Auszug (max. 300 Zeichen) für Diagnose — enthält nie Secrets.
        let stderr_text = stderr_task
            .await
            .ok()
            .map(|b| {
                String::from_utf8_lossy(&b)
                    .trim()
                    .chars()
                    .take(300)
                    .collect::<String>()
            })
            .unwrap_or_default();
        let detail = if stderr_text.is_empty() {
            String::new()
        } else {
            format!(": {stderr_text}")
        };
        return Err(IpcError::provider(format!(
            "espeak failed (exit {:?}){detail}",
            status.code()
        )));
    }
    Ok(wav_bytes)
}

#[tauri::command]
pub async fn tts_list_engines() -> Result<Vec<engine::TtsEngineInfoDto>, IpcError> {
    Ok(engine::detect().await)
}

#[tauri::command]
pub async fn tts_list_voices() -> Result<Vec<engine::TtsVoiceInfoDto>, IpcError> {
    Ok(engine::list_voices().await)
}

#[tauri::command]
pub async fn tts_synthesize(
    text: String,
    voice: Option<String>,
    rate: Option<u32>,
    pitch: Option<u32>,
    volume: Option<u32>,
) -> Result<LocalTtsResultDto, IpcError> {
    // Eingaben in Rust validieren (§10) — Grenzen ABLEHNEN, nicht still klemmen.
    if text.trim().is_empty() {
        return Err(IpcError::validation("text must not be empty"));
    }
    if text.chars().count() > MAX_TEXT_CHARS {
        return Err(IpcError::validation(format!(
            "text too long (max {MAX_TEXT_CHARS} characters)"
        )));
    }
    if let Some(v) = voice.as_deref() {
        if v.trim().is_empty()
            || v.chars().count() > 64
            // Kein führender Bindestrich (Befund 11.11.): der Wert wird als
            // Argument von `-v` übergeben, ein "--stdout" o. ä. wäre sonst bei
            // einem weniger strengen Parser als Option lesbar. Kein echter
            // eSpeak-Stimmname beginnt mit '-'.
            || v.starts_with('-')
            || v.chars().any(|c| c.is_whitespace() || c.is_control())
        {
            return Err(IpcError::validation("invalid voice name"));
        }
    }
    if let Some(r) = rate {
        if !(80..=450).contains(&r) {
            return Err(IpcError::validation(
                "rate must be between 80 and 450 words per minute",
            ));
        }
    }
    if let Some(p) = pitch {
        if p > 99 {
            return Err(IpcError::validation("pitch must be between 0 and 99"));
        }
    }
    if let Some(a) = volume {
        if a > 200 {
            return Err(IpcError::validation("volume must be between 0 and 200"));
        }
    }

    let engines = engine::detect().await;
    let program = engines
        .iter()
        .find(|e| e.available)
        .and_then(|e| e.path.as_ref().map(std::path::PathBuf::from))
        .ok_or_else(|| {
            IpcError::new(
                IpcErrorKind::Provider,
                "no local TTS engine available — install espeak-ng",
                false,
            )
        })?;

    let job_id = uuid::Uuid::new_v4().to_string();
    let cancel = Arc::new(Notify::new());
    cancel_registry().insert(job_id.clone(), cancel.clone());

    let run = run_espeak(
        &program,
        &text,
        voice.as_deref(),
        rate,
        pitch,
        volume,
        cancel,
    )
    .await;
    // Registry immer aufräumen — auch bei Fehler/Abbruch.
    cancel_registry().remove(&job_id);
    let wav_bytes = run?;

    // Base64-Größen-Cap (§14): übergroße Synthese ehrlich ablehnen.
    if wav_bytes.len() > MAX_WAV_BYTES {
        return Err(IpcError::validation(format!(
            "synthesized audio too large ({} bytes, limit {MAX_WAV_BYTES})",
            wav_bytes.len()
        )));
    }
    let fixed = wav::fix_wav(wav_bytes)?;
    Ok(LocalTtsResultDto {
        job_id,
        wav_base64: B64.encode(&fixed.data),
        duration_ms: fixed.duration_ms,
    })
}

#[tauri::command]
pub async fn tts_cancel(job_id: String) -> Result<(), IpcError> {
    // Idempotent: unbekannte/beendete Job-Ids sind OK (Job kann schon fertig
    // sein) — laufende Jobs werden über das Notify signalisiert und gekillt.
    if let Some(notify) = cancel_registry().get(&job_id) {
        notify.notify_one();
    }
    Ok(())
}
