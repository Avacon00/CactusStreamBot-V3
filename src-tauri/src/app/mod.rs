//! App-Basismodul: Version + Pfade (IPC `app_version`, `app_paths`) sowie
//! Fenster-Lebenszyklus mit Systemtray und abgefangenem Schließen
//! (`app_hide`, `app_quit`, Welle 12 — Politiken bleiben im Renderer).

pub mod commands;
pub mod factory_reset;
pub mod lifecycle;
pub mod twitch_chat_window;
