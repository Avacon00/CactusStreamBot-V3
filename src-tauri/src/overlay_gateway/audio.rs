use std::time::{Duration, Instant};

use axum::http::StatusCode;
use serde_json::{json, Value};

const CLAIM_TIMEOUT: Duration = Duration::from_secs(15);
const PLAYBACK_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Pending,
    Claimed,
    Playing,
    Done,
    Failed,
    Stopped,
}

impl Phase {
    fn label(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Claimed => "claimed",
            Self::Playing => "playing",
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Stopped => "stopped",
        }
    }

    fn active(self) -> bool {
        matches!(self, Self::Pending | Self::Claimed | Self::Playing)
    }
}

struct Delivery {
    id: uuid::Uuid,
    phase: Phase,
    deadline: Instant,
    payload: Option<Value>,
    reason: Option<&'static str>,
}

#[derive(Default)]
pub struct AudioDelivery {
    current: Option<Delivery>,
    generation: u64,
}

type Rejection = (StatusCode, &'static str);

impl AudioDelivery {
    fn expire(&mut self, now: Instant) {
        if let Some(current) = self.current.as_mut() {
            if current.phase.active() && now >= current.deadline {
                current.reason = Some("OBS audio playback timed out");
                current.phase = Phase::Failed;
                current.payload = None;
                self.generation += 1;
            }
        }
    }

    pub fn status(&mut self, now: Instant) -> Value {
        self.expire(now);
        self.current.as_ref().map_or_else(
            || json!({ "state": "idle" }),
            |current| json!({ "jobId": current.id.to_string(), "state": current.phase.label(), "reason": current.reason }),
        )
    }

    pub fn state(&mut self, now: Instant) -> Value {
        self.expire(now);
        let data = match self.current.as_ref() {
            Some(current) if current.phase == Phase::Pending => {
                current.payload.clone().unwrap_or_default()
            }
            Some(current) if matches!(current.phase, Phase::Failed | Phase::Stopped) => {
                json!({ "action": "stop", "jobId": current.id.to_string() })
            }
            Some(current) => json!({ "action": "idle", "jobId": current.id.to_string() }),
            None => json!({ "action": "idle" }),
        };
        json!({ "route": "audio", "generation": self.generation, "updatedAtMs": chrono::Utc::now().timestamp_millis(), "data": data })
    }

    pub fn update(&mut self, mut data: Value, now: Instant) -> Result<Value, Rejection> {
        self.expire(now);
        let id = data
            .get("jobId")
            .and_then(Value::as_str)
            .and_then(|value| uuid::Uuid::parse_str(value).ok())
            .ok_or((StatusCode::BAD_REQUEST, "audio requires a job ID"))?;
        let action = data
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if action == "play" {
            if let Some(current) = self.current.as_ref() {
                if current.id == id {
                    return Ok(self.status(now));
                }
                if current.phase.active() {
                    return Err((
                        StatusCode::CONFLICT,
                        "OBS is still handling the previous audio job",
                    ));
                }
            }
            let valid_payload = data
                .get("wavBase64")
                .and_then(Value::as_str)
                .is_some_and(|value| !value.is_empty() && value.len() <= 16_000_000);
            if !valid_payload {
                return Err((StatusCode::BAD_REQUEST, "missing or oversized audio"));
            }
            data["jobId"] = Value::String(id.to_string());
            self.current = Some(Delivery {
                id,
                phase: Phase::Pending,
                deadline: now + CLAIM_TIMEOUT,
                payload: Some(data),
                reason: None,
            });
        } else {
            let current = self
                .current
                .as_mut()
                .filter(|current| current.id == id)
                .ok_or((StatusCode::CONFLICT, "audio job is no longer current"))?;
            let next = match (action, current.phase) {
                ("claim", Phase::Pending) => {
                    current.deadline = now + PLAYBACK_TIMEOUT;
                    Phase::Claimed
                }
                ("playing", Phase::Claimed) => Phase::Playing,
                ("done", Phase::Claimed | Phase::Playing) => Phase::Done,
                ("failed", Phase::Claimed | Phase::Playing) => {
                    current.reason = Some("OBS browser source could not play the audio");
                    Phase::Failed
                }
                ("stop", phase) if phase.active() => Phase::Stopped,
                ("playing", Phase::Playing)
                | ("done", Phase::Done)
                | ("failed", Phase::Failed)
                | ("stop", _) => return Ok(self.status(now)),
                _ => return Err((StatusCode::CONFLICT, "audio action is no longer applicable")),
            };
            current.payload = None;
            current.phase = next;
        }
        self.generation += 1;
        Ok(self.status(now))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audio_claim_prevents_replay_and_serializes_jobs_until_completion() {
        let now = Instant::now();
        let mut delivery = AudioDelivery::default();
        let first = uuid::Uuid::new_v4().to_string();
        let second = uuid::Uuid::new_v4().to_string();
        let update =
            |id: &str, action: &str| json!({"jobId":id,"action":action,"wavBase64":"AA=="});
        assert_eq!(
            delivery.update(update(&first, "play"), now).unwrap()["state"],
            "pending"
        );
        assert_eq!(delivery.state(now)["data"]["jobId"], first);
        assert_eq!(
            delivery.update(update(&first, "claim"), now).unwrap()["state"],
            "claimed"
        );
        assert_eq!(delivery.state(now)["data"]["action"], "idle");
        assert_eq!(
            delivery.update(update(&first, "claim"), now).unwrap_err().0,
            StatusCode::CONFLICT
        );
        assert_eq!(
            delivery.update(update(&second, "play"), now).unwrap_err().0,
            StatusCode::CONFLICT
        );
        assert_eq!(
            delivery.update(update(&first, "playing"), now).unwrap()["state"],
            "playing"
        );
        assert_eq!(
            delivery.update(update(&first, "done"), now).unwrap()["state"],
            "done"
        );
        assert_eq!(
            delivery.update(update(&second, "play"), now).unwrap()["state"],
            "pending"
        );
        assert!(delivery.update(update(&first, "stop"), now).is_err());
        assert_eq!(delivery.status(now + CLAIM_TIMEOUT)["state"], "failed");
        assert_eq!(
            delivery.state(now + CLAIM_TIMEOUT)["data"]["action"],
            "stop"
        );
    }
}
