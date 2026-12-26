//! Song-Request-Musik als eigene OBS-Browserquelle (Route `music`).
//!
//! Entscheidung 16.11.2026 (Grill-Runde): Die Musik läuft — wie in V2 — in
//! einer OBS-Browserquelle statt im App-Fenster, damit sie in OBS eine EIGENE
//! Audiospur bekommt (VOD-Spur ohne Musik). Getrennt von `audio` (TTS), weil
//! TTS und Musik sonst dieselbe Quelle und damit dieselbe Spur teilen.
//!
//! Zwei Richtungen über dieselbe Route:
//! - App → Overlay: `POST /api/control/music {"cmd": …}` setzt den SOLL-Zustand
//!   (welcher Titel, spielen/pausieren, Lautstärke). Die Overlay-Seite liest
//!   ihn über `GET /api/state/music`.
//! - Overlay → App: `POST /api/control/music {"report": …}` meldet den IST-
//!   Zustand des YouTube-Players (playing/paused/ended/error, Länge). Die App
//!   liest ihn über `GET /api/music/status`. Ein `ended` bleibt bis zum
//!   nächsten `load` stehen — ein verpasster Poll verliert also kein Songende.
//!
//! Doppelte Quellen: Steht dieselbe URL in zwei OBS-Browserquellen, darf nur
//! EINE spielen. Die erste meldende Quelle wird Besitzer; ihr Besitz verfällt
//! nach `OWNER_LEASE` ohne Meldung (OBS geschlossen, Quelle entfernt), dann
//! übernimmt die nächste. Andere Quellen bekommen 409 und bleiben stumm.

use std::time::{Duration, Instant};

use axum::http::StatusCode;
use serde_json::{json, Map, Value};

/// Ohne Meldung so lange bleibt eine Quelle Besitzer. Die Seite meldet sich
/// alle ~2 s; 6 s überbrücken kurze Hänger, ohne bei geschlossenem OBS lange
/// „verbunden" zu behaupten.
const OWNER_LEASE: Duration = Duration::from_secs(6);
const MAX_ID_LEN: usize = 128;
const MAX_REASON_LEN: usize = 200;

type Rejection = (StatusCode, &'static str);

#[derive(Clone, Debug, PartialEq)]
struct Desired {
    request_id: String,
    video_id: String,
    title: String,
    playing: bool,
    volume: u8,
}

#[derive(Clone, Debug)]
struct Owner {
    source_id: String,
    last_seen: Instant,
}

#[derive(Clone, Debug, Default)]
struct Report {
    request_id: String,
    state: &'static str,
    reason: Option<String>,
    duration_sec: Option<f64>,
    position_sec: Option<f64>,
    volume: Option<f64>,
}

#[derive(Default)]
pub struct MusicChannel {
    desired: Option<Desired>,
    owner: Option<Owner>,
    report: Option<Report>,
    generation: u64,
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_ID_LEN
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// YouTube-Video-IDs sind exakt 11 Zeichen aus [A-Za-z0-9_-].
fn valid_video_id(value: &str) -> bool {
    value.len() == 11 && valid_id(value)
}

fn str_field<'a>(data: &'a Value, key: &str) -> Option<&'a str> {
    data.get(key).and_then(Value::as_str)
}

fn volume_field(data: &Value) -> Result<Option<u8>, Rejection> {
    match data.get("volume") {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_f64()
            .filter(|v| v.is_finite() && (0.0..=100.0).contains(v))
            .map(|v| Some(v.round() as u8))
            .ok_or((StatusCode::BAD_REQUEST, "volume must be 0-100")),
    }
}

fn positive_finite(data: &Value, key: &str) -> Option<f64> {
    data.get(key)
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v > 0.0)
}

fn report_state(value: &str) -> Option<&'static str> {
    match value {
        "ready" => Some("ready"),
        "buffering" => Some("buffering"),
        "playing" => Some("playing"),
        "paused" => Some("paused"),
        "ended" => Some("ended"),
        "error" => Some("error"),
        "blocked" => Some("blocked"),
        _ => None,
    }
}

impl MusicChannel {
    fn expire_owner(&mut self, now: Instant) {
        let expired = self
            .owner
            .as_ref()
            .is_some_and(|owner| now.duration_since(owner.last_seen) >= OWNER_LEASE);
        if expired {
            self.owner = None;
            self.generation += 1;
        }
    }

    /// Envelope für `GET /api/state/music` (gelesen von der Overlay-Seite).
    pub fn state(&mut self, now: Instant) -> Value {
        self.expire_owner(now);
        let mut data = Map::new();
        if let Some(desired) = self.desired.as_ref() {
            data.insert("requestId".into(), json!(desired.request_id));
            data.insert("videoId".into(), json!(desired.video_id));
            data.insert("title".into(), json!(desired.title));
            data.insert("supportsAdWait".into(), json!(true));
            data.insert("playing".into(), json!(desired.playing));
            data.insert("volume".into(), json!(desired.volume));
        } else {
            data.insert("action".into(), json!("stop"));
        }
        data.insert(
            "ownerSourceId".into(),
            self.owner
                .as_ref()
                .map_or(Value::Null, |owner| json!(owner.source_id)),
        );
        json!({
            "route": "music",
            "generation": self.generation,
            "updatedAtMs": chrono::Utc::now().timestamp_millis(),
            "data": Value::Object(data),
        })
    }

    /// Antwort für `GET /api/music/status` (gelesen von der App).
    pub fn status(&mut self, now: Instant) -> Value {
        self.expire_owner(now);
        let report = self.report.as_ref();
        json!({
            "connected": self.owner.is_some(),
            "requestId": report.map(|r| r.request_id.clone()),
            "state": report.map_or("idle", |r| r.state),
            "reason": report.and_then(|r| r.reason.clone()),
            "durationSec": report.and_then(|r| r.duration_sec),
            "positionSec": report.and_then(|r| r.position_sec),
            "volume": report.and_then(|r| r.volume),
        })
    }

    /// `POST /api/control/music` — verteilt nach Absender (App: `cmd`,
    /// Overlay: `report`).
    pub fn update(&mut self, data: Value, now: Instant) -> Result<Value, Rejection> {
        if data.get("cmd").is_some() {
            self.command(&data, now)
        } else if data.get("report").is_some() {
            self.report(&data, now)
        } else {
            Err((StatusCode::BAD_REQUEST, "music requires cmd or report"))
        }
    }

    fn command(&mut self, data: &Value, now: Instant) -> Result<Value, Rejection> {
        let cmd = str_field(data, "cmd").unwrap_or_default();
        let volume = volume_field(data)?;
        match cmd {
            "load" => {
                let request_id = str_field(data, "requestId")
                    .filter(|id| valid_id(id))
                    .ok_or((StatusCode::BAD_REQUEST, "load requires a valid requestId"))?;
                let video_id = str_field(data, "videoId")
                    .filter(|id| valid_video_id(id))
                    .ok_or((StatusCode::BAD_REQUEST, "load requires a YouTube video ID"))?;
                let title: String = str_field(data, "title")
                    .unwrap_or_default()
                    .chars()
                    .take(MAX_REASON_LEN)
                    .collect();
                let playing = data.get("playing").and_then(Value::as_bool).unwrap_or(true);
                let next = Desired {
                    request_id: request_id.to_string(),
                    video_id: video_id.to_string(),
                    title,
                    playing,
                    volume: volume.unwrap_or(100),
                };
                // Gleicher Titel erneut geladen (Retry der App): Zustand und
                // Rückmeldung bleiben, nur Abweichungen zählen.
                let same_request = self
                    .desired
                    .as_ref()
                    .is_some_and(|d| d.request_id == next.request_id);
                if !same_request {
                    self.report = None;
                }
                if self.desired.as_ref() != Some(&next) {
                    self.desired = Some(next);
                    self.generation += 1;
                }
            }
            "play" | "pause" | "volume" => {
                let desired = self
                    .desired
                    .as_mut()
                    .ok_or((StatusCode::CONFLICT, "no song is loaded"))?;
                if let Some(id) = str_field(data, "requestId") {
                    if id != desired.request_id {
                        return Err((StatusCode::CONFLICT, "song is no longer current"));
                    }
                }
                let before = desired.clone();
                match cmd {
                    "play" => desired.playing = true,
                    "pause" => desired.playing = false,
                    _ => {
                        desired.volume =
                            volume.ok_or((StatusCode::BAD_REQUEST, "volume is required"))?;
                    }
                }
                if *desired != before {
                    self.generation += 1;
                }
            }
            "stop" => {
                if self.desired.is_some() || self.report.is_some() {
                    self.desired = None;
                    self.report = None;
                    self.generation += 1;
                }
            }
            _ => return Err((StatusCode::BAD_REQUEST, "unknown music command")),
        }
        Ok(self.status(now))
    }

    fn report(&mut self, data: &Value, now: Instant) -> Result<Value, Rejection> {
        let source_id = str_field(data, "sourceId")
            .filter(|id| valid_id(id))
            .ok_or((StatusCode::BAD_REQUEST, "report requires a sourceId"))?;
        let state = str_field(data, "report")
            .and_then(report_state)
            .ok_or((StatusCode::BAD_REQUEST, "unknown music report"))?;
        self.expire_owner(now);
        match self.owner.as_mut() {
            Some(owner) if owner.source_id != source_id => {
                return Err((
                    StatusCode::CONFLICT,
                    "another OBS source is already playing the music",
                ));
            }
            Some(owner) => owner.last_seen = now,
            None => {
                self.owner = Some(Owner {
                    source_id: source_id.to_string(),
                    last_seen: now,
                });
                // Neuer Besitzer: Envelope ändert sich (ownerSourceId), damit
                // die Seite ihren Besitz sieht und startet.
                self.generation += 1;
            }
        }
        // Meldungen zu einem anderen als dem aktuellen Titel (veraltete Seite,
        // Herzschlag ohne Titel) halten nur den Besitz am Leben.
        let current = self.desired.as_ref().map(|d| d.request_id.as_str());
        let reported = str_field(data, "requestId");
        if current.is_some() && reported == current {
            let previous = self
                .report
                .take()
                .filter(|r| Some(r.request_id.as_str()) == current);
            // `ended`/`error` sind endgültig für diesen Titel — ein später
            // Herzschlag „paused" darf das Songende nicht überschreiben.
            let terminal = previous
                .as_ref()
                .is_some_and(|r| matches!(r.state, "ended" | "error"));
            let mut next = previous.clone().unwrap_or_default();
            next.request_id = current.unwrap_or_default().to_string();
            if !terminal {
                next.state = state;
                next.reason = if state == "buffering"
                    && str_field(data, "reason") == Some("chromium-ad-wait")
                {
                    Some("chromium-ad-wait".to_string())
                } else if state == "error" || state == "blocked" {
                    Some(
                        str_field(data, "reason")
                            .unwrap_or("OBS music source could not play the song")
                            .chars()
                            .take(MAX_REASON_LEN)
                            .collect(),
                    )
                } else {
                    None
                };
            }
            if let Some(duration) = positive_finite(data, "durationSec") {
                next.duration_sec = Some(duration);
            }
            // Position: 0 ist gültig (Songanfang) — deshalb nicht positive_finite.
            if let Some(position) = data
                .get("positionSec")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && *v >= 0.0)
            {
                next.position_sec = Some(position);
            }
            if let Some(volume) = data
                .get("volume")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && (0.0..=100.0).contains(v))
            {
                next.volume = Some(volume);
            }
            self.report = Some(next);
        }
        Ok(json!({ "owner": true }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const VIDEO: &str = "dQw4w9WgXcQ";

    fn load(channel: &mut MusicChannel, id: &str, now: Instant) -> Value {
        channel
            .update(
                json!({"cmd":"load","requestId":id,"videoId":VIDEO,"title":"Song","playing":true,"volume":40}),
                now,
            )
            .unwrap()
    }

    fn report(
        channel: &mut MusicChannel,
        source: &str,
        id: &str,
        state: &str,
        now: Instant,
    ) -> Result<Value, Rejection> {
        channel.update(
            json!({"report":state,"sourceId":source,"requestId":id,"durationSec":212.5,"positionSec":42.5}),
            now,
        )
    }

    #[test]
    fn load_publishes_desired_state_for_the_overlay() {
        let now = Instant::now();
        let mut channel = MusicChannel::default();
        load(&mut channel, "req-1", now);
        let state = channel.state(now);
        assert_eq!(state["route"], "music");
        assert_eq!(state["data"]["requestId"], "req-1");
        assert_eq!(state["data"]["videoId"], VIDEO);
        assert_eq!(state["data"]["playing"], true);
        assert_eq!(state["data"]["volume"], 40);
        assert_eq!(state["data"]["supportsAdWait"], true);
        assert_eq!(state["data"]["ownerSourceId"], Value::Null);
        assert_eq!(channel.status(now)["connected"], false);
    }

    #[test]
    fn ad_wait_only_during_buffering() {
        let now = Instant::now();
        let mut channel = MusicChannel::default();
        load(&mut channel, "req-1", now);
        channel.update(json!({"report":"buffering","sourceId":"obs-a","requestId":"req-1","reason":"chromium-ad-wait"}), now).unwrap();
        assert_eq!(channel.status(now)["reason"], "chromium-ad-wait");
        report(&mut channel, "obs-a", "req-1", "playing", now).unwrap();
        assert_eq!(channel.status(now)["reason"], Value::Null);
    }

    #[test]
    fn first_reporting_source_owns_playback_and_others_get_conflict() {
        let now = Instant::now();
        let mut channel = MusicChannel::default();
        load(&mut channel, "req-1", now);
        report(&mut channel, "obs-a", "req-1", "playing", now).unwrap();
        let err = report(&mut channel, "obs-b", "req-1", "playing", now).unwrap_err();
        assert_eq!(err.0, StatusCode::CONFLICT);
        assert_eq!(channel.state(now)["data"]["ownerSourceId"], "obs-a");
        let status = channel.status(now);
        assert_eq!(status["connected"], true);
        assert_eq!(status["state"], "playing");
        assert_eq!(status["durationSec"], 212.5);
        assert_eq!(status["positionSec"], 42.5);
    }

    #[test]
    fn ownership_expires_without_reports_and_passes_to_next_source() {
        let now = Instant::now();
        let mut channel = MusicChannel::default();
        load(&mut channel, "req-1", now);
        report(&mut channel, "obs-a", "req-1", "playing", now).unwrap();
        let later = now + OWNER_LEASE;
        assert_eq!(channel.status(later)["connected"], false);
        report(&mut channel, "obs-b", "req-1", "playing", later).unwrap();
        assert_eq!(channel.state(later)["data"]["ownerSourceId"], "obs-b");
    }

    #[test]
    fn ended_survives_later_heartbeats_until_next_load() {
        let now = Instant::now();
        let mut channel = MusicChannel::default();
        load(&mut channel, "req-1", now);
        report(&mut channel, "obs-a", "req-1", "playing", now).unwrap();
        report(&mut channel, "obs-a", "req-1", "ended", now).unwrap();
        report(&mut channel, "obs-a", "req-1", "paused", now).unwrap();
        let status = channel.status(now);
        assert_eq!(status["state"], "ended");
        assert_eq!(status["requestId"], "req-1");
        load(&mut channel, "req-2", now);
        assert_eq!(channel.status(now)["state"], "idle");
    }

    #[test]
    fn stale_reports_do_not_touch_the_current_song() {
        let now = Instant::now();
        let mut channel = MusicChannel::default();
        load(&mut channel, "req-2", now);
        report(&mut channel, "obs-a", "req-1", "ended", now).unwrap();
        assert_eq!(channel.status(now)["state"], "idle");
        assert_eq!(channel.status(now)["connected"], true);
    }

    #[test]
    fn error_report_keeps_a_bounded_reason() {
        let now = Instant::now();
        let mut channel = MusicChannel::default();
        load(&mut channel, "req-1", now);
        let long = "x".repeat(500);
        channel
            .update(
                json!({"report":"error","sourceId":"obs-a","requestId":"req-1","reason":long}),
                now,
            )
            .unwrap();
        let status = channel.status(now);
        assert_eq!(status["state"], "error");
        assert_eq!(status["reason"].as_str().unwrap().len(), MAX_REASON_LEN);
    }

    #[test]
    fn play_pause_volume_bump_generation_only_on_change() {
        let now = Instant::now();
        let mut channel = MusicChannel::default();
        load(&mut channel, "req-1", now);
        let g0 = channel.state(now)["generation"].as_u64().unwrap();
        channel.update(json!({"cmd":"play"}), now).unwrap();
        assert_eq!(channel.state(now)["generation"].as_u64().unwrap(), g0);
        channel.update(json!({"cmd":"pause"}), now).unwrap();
        assert_eq!(channel.state(now)["data"]["playing"], false);
        channel
            .update(json!({"cmd":"volume","volume":75}), now)
            .unwrap();
        let state = channel.state(now);
        assert_eq!(state["data"]["volume"], 75);
        assert_eq!(state["generation"].as_u64().unwrap(), g0 + 2);
        load(&mut channel, "req-1", now);
        assert_eq!(channel.state(now)["data"]["playing"], true);
    }

    #[test]
    fn rejects_invalid_input() {
        let now = Instant::now();
        let mut channel = MusicChannel::default();
        let bad = [
            json!({}),
            json!({"cmd":"load","requestId":"r","videoId":"short"}),
            json!({"cmd":"load","requestId":"bad id","videoId":VIDEO}),
            json!({"cmd":"load","requestId":"r","videoId":VIDEO,"volume":101}),
            json!({"cmd":"explode"}),
            json!({"report":"playing"}),
            json!({"report":"dancing","sourceId":"obs-a"}),
        ];
        for body in bad {
            assert_eq!(
                channel.update(body.clone(), now).unwrap_err().0,
                StatusCode::BAD_REQUEST,
                "{body}"
            );
        }
        assert_eq!(
            channel.update(json!({"cmd":"play"}), now).unwrap_err().0,
            StatusCode::CONFLICT
        );
        load(&mut channel, "r", now);
        assert_eq!(
            channel
                .update(json!({"cmd":"pause","requestId":"other"}), now)
                .unwrap_err()
                .0,
            StatusCode::CONFLICT
        );
    }

    #[test]
    fn stop_clears_song_and_tells_overlay_to_stop() {
        let now = Instant::now();
        let mut channel = MusicChannel::default();
        load(&mut channel, "req-1", now);
        channel.update(json!({"cmd":"stop"}), now).unwrap();
        assert_eq!(channel.state(now)["data"]["action"], "stop");
        assert_eq!(channel.status(now)["state"], "idle");
    }
}
