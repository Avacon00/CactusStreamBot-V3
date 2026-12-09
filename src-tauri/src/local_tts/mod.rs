//! Lokales TTS-Modul (§13/§14, CONVENTIONS §4.7/§4.9) — IMPLEMENTIERT.
//!
//! - `engine.rs`: ehrliche Erkennung (espeak-ng/espeak im PATH,
//!   Versions-Probe mit Timeout; nicht gefunden = `available: false`).
//! - `wav.rs`: RIFF/data-Längenkorrektur als reine, Unit-getestete Funktion —
//!   Voraussetzung für endliche HTMLAudio-Dauern + echte `ended`-Events.
//! - `commands.rs`: eSpeak NG via args-Array + stdin (NIE Shell),
//!   Input-Limits, Timeout, Abbruch via Job-IDs, Base64-Größen-Cap.
//!
//! TS-Mapping: `tts_synthesize` lehnt bei Abbruch mit der Nachricht
//! `job-cancelled` ab → `services/tts` setzt TtsJobState "aborted".

pub mod commands;
pub mod engine;
pub mod wav;
