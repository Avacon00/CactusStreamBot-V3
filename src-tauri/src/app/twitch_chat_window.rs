//! IPC `twitch_chat_window_open` (16.11.2026): der ECHTE Twitch-Chat in einem
//! eigenen App-Fenster.
//!
//! Warum ein Fenster statt Einbettung: Der Twitch-Embed-Chat setzt
//! `frame-ancestors` nur auf `http(s)://localhost:*` bzw. `https://<parent>`.
//! Die fertige Linux-App läuft unter `tauri://localhost` und würde blockiert
//! (nachgemessen in der Generalprobe). Top-level geladen gibt es diese
//! Einschränkung nicht, und der Twitch-Login bleibt im Webview-Profil.
//!
//! Sicherheit: `capabilities/default.json` gilt nur für das Fenster `main`.
//! Das Twitch-Fenster bekommt damit KEINE IPC-Rechte — fremder Webinhalt kann
//! keine App-Befehle aufrufen. Die App-CSP betrifft nur das Hauptfenster.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::error::IpcError;

pub const WINDOW_LABEL: &str = "twitch-chat";

/// Twitch-Login: 1–25 Zeichen aus [a-z0-9_]. Großschreibung wird normalisiert,
/// alles andere abgelehnt (die Eingabe landet in einer URL).
pub fn normalize_channel(raw: &str) -> Result<String, IpcError> {
    let channel = raw.trim().trim_start_matches('#').to_ascii_lowercase();
    let valid = !channel.is_empty()
        && channel.len() <= 25
        && channel
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_');
    if valid {
        Ok(channel)
    } else {
        Err(IpcError::validation(
            "invalid Twitch channel name — set it under Settings → Accounts",
        ))
    }
}

pub fn popout_url(channel: &str) -> String {
    format!("https://www.twitch.tv/popout/{channel}/chat?popout=")
}

#[tauri::command]
pub async fn twitch_chat_window_open(app: AppHandle, channel: String) -> Result<(), IpcError> {
    let channel = normalize_channel(&channel)?;
    let url: tauri::Url = popout_url(&channel)
        .parse()
        .map_err(|_| IpcError::validation("invalid Twitch chat URL"))?;
    let title = format!("Twitch-Chat – {channel}");

    if let Some(existing) = app.get_webview_window(WINDOW_LABEL) {
        // Schon offen: nach vorn holen; bei anderem Kanal umleiten.
        let current = existing.url().ok().map(|u| u.to_string());
        if current.as_deref() != Some(url.as_str()) {
            existing
                .navigate(url)
                .map_err(|e| IpcError::provider(format!("could not load Twitch chat: {e}")))?;
            let _ = existing.set_title(&title);
        }
        let _ = existing.unminimize();
        existing
            .set_focus()
            .map_err(|e| IpcError::provider(format!("could not focus Twitch chat window: {e}")))?;
        return Ok(());
    }

    WebviewWindowBuilder::new(&app, WINDOW_LABEL, WebviewUrl::External(url))
        .title(title)
        .inner_size(420.0, 720.0)
        .min_inner_size(320.0, 400.0)
        .resizable(true)
        .build()
        .map_err(|e| IpcError::provider(format!("could not open Twitch chat window: {e}")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channel_names_are_normalized_or_rejected() {
        assert_eq!(normalize_channel("SirNugg3tron").unwrap(), "sirnugg3tron");
        assert_eq!(
            normalize_channel(" #kaktus_streamer ").unwrap(),
            "kaktus_streamer"
        );
        for bad in ["", "a b", "evil/../x", "x?y=1", "ä", &"a".repeat(26)] {
            assert!(normalize_channel(bad).is_err(), "{bad:?} must be rejected");
        }
    }

    #[test]
    fn popout_url_points_to_twitch_chat() {
        assert_eq!(
            popout_url("sirnugg3tron"),
            "https://www.twitch.tv/popout/sirnugg3tron/chat?popout="
        );
    }
}
