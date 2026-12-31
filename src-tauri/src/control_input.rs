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

// Serde can also decode structs from positional arrays. Require one JSON object.
fn message<T: serde::de::DeserializeOwned>(body: &[u8]) -> Option<T> {
    if body.len() > 4096 {
        return None;
    }
    let input = std::str::from_utf8(body)
        .ok()?
        .trim_matches([' ', '\n', '\r', '\t']);
    if !input.starts_with('{') || !input.ends_with('}') {
        return None;
    }
    let mut decoder = serde_json::Deserializer::from_str(input);
    let value = T::deserialize(&mut decoder).ok()?;
    decoder.end().ok()?;
    Some(value)
}

pub fn code(body: &[u8]) -> Option<String> {
    let Pair { code } = message(body)?;
    (code.len() <= 32).then_some(code)
}

pub fn action(body: &[u8]) -> Option<Value> {
    let Action { action, target } = message(body)?;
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
        assert!(code(br#"["ABCD-EFGH"]"#).is_none());
        assert!(action(b" \n{\"action\":\"clip\"}\t").is_some());
        for body in [
            r#"["scene","Test Scene"]"#,
            r#"{"action":"clip"}{"action":"clip"}"#,
            r#"{"action":"clip","target":null}"#,
            r#"{"action":"clip","extra":true}"#,
            r#"{"action":"sound","target":{}}"#,
            r#"{"action":"clip","action":"marker"}"#,
        ] {
            assert!(action(body.as_bytes()).is_none());
        }
        assert!(action(&[b' '; 4097]).is_none());
    }
}
