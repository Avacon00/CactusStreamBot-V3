//! Strict wire formats shared by the phone remote and Stream Deck.
//! Authorization and per-action checks remain in their respective handlers.
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pair {
    code: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Action {
    action: String,
    #[serde(default, deserialize_with = "target")]
    target: Option<String>,
}

fn target<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

pub fn code(body: &[u8]) -> Option<String> {
    if body.len() > 4096 {
        return None;
    }
    let Pair { code } = serde_json::from_slice(body).ok()?;
    (code.len() <= 32).then_some(code)
}

pub fn action(body: &[u8]) -> Option<Value> {
    if body.len() > 4096 {
        return None;
    }
    let Action { action, target } = serde_json::from_slice(body).ok()?;
    if action.len() > 16 || target.as_ref().is_some_and(|s| s.len() > 256) {
        return None;
    }
    let mut value = json!({"action":action});
    if let Some(t) = target {
        value["target"] = Value::String(t);
    }
    Some(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_flat_control_messages() {
        assert_eq!(
            code(br#"{"code":"ABCD-EFGH"}"#).as_deref(),
            Some("ABCD-EFGH")
        );
        assert!(code(br#"{"code":"a","code":"b"}"#).is_none());
        assert_eq!(
            action(br#"{"action":"scene","target":"Test Scene"}"#),
            Some(json!({"action":"scene","target":"Test Scene"}))
        );
        assert!(action(br#"{"action":"clip"}"#).is_some());
        for body in [
            r#"{"action":"clip","extra":true}"#,
            r#"{"action":"sound","target":{}}"#,
            r#"{"action":"clip","action":"marker"}"#,
        ] {
            assert!(action(body.as_bytes()).is_none());
        }
        assert!(action(&[b' '; 4097]).is_none());
    }
}
