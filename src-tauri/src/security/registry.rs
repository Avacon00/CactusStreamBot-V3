//! Registrierte Secret-Keys — Rust-Spiegel der Contracts (CONVENTIONS §4.7.2:
//! „Parität ist Abnahmekriterium"). Quelle der Wahrheit:
//! `packages/contracts/src/security.ts` — der Paritäts-Test unten vergleicht
//! BEIDE Listen direkt gegen die TS-Datei (kein manueller Abgleich).

/// Kanonische Liste — EXAKT `SECRET_KEYS` aus contracts/src/security.ts.
pub const SECRET_KEYS: &[&str] = &[
    "twitch.accessToken",
    "twitch.refreshToken",
    "twitch.clientSecret",
    "youtube.accessToken",
    "youtube.refreshToken",
    "youtube.apiKey",
    "obs.password",
    "tts.elevenlabs.apiKey",
    "tts.polly.accessKeyId",
    "tts.polly.secretAccessKey",
    "tts.piper.token",
    "discord.webhookUrl",
    "kofi.token",
    "cloud.bridgeToken",
    "cloud.sessionToken",
];

/// Altbestand (§10/§4.7.2): TTS-Credentials können als Klartext im
/// Settings-Blob (`tts.settings`) oder als eigene Settings-Zeile liegen. Die
/// Migration (Orchestrierung in `services/security`, TS) überführt sie in
/// registrierte Keys; der Backup-Export hält beide Formate aus dem lesbaren
/// Teil heraus.
pub const LEGACY_TTS_CREDENTIAL_PATHS: &[&str] = &[
    "tts.providers.elevenlabs.apiKey",
    "tts.providers.polly.accessKeyId",
    "tts.providers.polly.secretAccessKey",
    "tts.providers.piper.token",
];

/// Legacy-Pfad → registrierter Ziel-Key. Spiegel der TS-Migration.
pub fn legacy_target_key(path: &str) -> Option<&'static str> {
    match path {
        "tts.providers.elevenlabs.apiKey" => Some("tts.elevenlabs.apiKey"),
        "tts.providers.polly.accessKeyId" => Some("tts.polly.accessKeyId"),
        "tts.providers.polly.secretAccessKey" => Some("tts.polly.secretAccessKey"),
        "tts.providers.piper.token" => Some("tts.piper.token"),
        _ => None,
    }
}

pub fn is_registered(key: &str) -> bool {
    SECRET_KEYS.contains(&key)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TS_SECURITY: &str = include_str!("../../../packages/contracts/src/security.ts");

    /// Extrahiert die quoted Strings eines `export const NAME = [ … ]`-Blocks.
    fn extract_array(src: &str, name: &str) -> Vec<String> {
        let marker = format!("export const {name} = [");
        let start = src
            .find(&marker)
            .unwrap_or_else(|| panic!("array {name} not found in contracts"));
        let rest = &src[start + marker.len()..];
        let end = rest.find(']').expect("array end ] not found");
        let body = &rest[..end];
        let mut out = Vec::new();
        let mut idx = 0;
        while let Some(q1) = body[idx..].find('"') {
            let a = idx + q1 + 1;
            match body[a..].find('"') {
                Some(q2) => {
                    out.push(body[a..a + q2].to_string());
                    idx = a + q2 + 1;
                }
                None => break,
            }
        }
        out
    }

    #[test]
    fn secret_keys_parity_with_contracts() {
        let ts = extract_array(TS_SECURITY, "SECRET_KEYS");
        let rust: Vec<String> = SECRET_KEYS.iter().map(|s| s.to_string()).collect();
        assert_eq!(
            ts, rust,
            "SECRET_KEYS-Drift zwischen @cactus/contracts und Rust-Spiegel"
        );
    }

    #[test]
    fn legacy_paths_parity_with_contracts() {
        let ts = extract_array(TS_SECURITY, "LEGACY_TTS_CREDENTIAL_PATHS");
        let rust: Vec<String> = LEGACY_TTS_CREDENTIAL_PATHS
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(
            ts, rust,
            "LEGACY_TTS_CREDENTIAL_PATHS-Drift zwischen contracts und Rust"
        );
    }

    #[test]
    fn legacy_targets_are_registered_keys() {
        for path in LEGACY_TTS_CREDENTIAL_PATHS {
            let target = legacy_target_key(path)
                .unwrap_or_else(|| panic!("legacy path without target: {path}"));
            assert!(is_registered(target), "target {target} not registered");
        }
    }

    #[test]
    fn no_duplicates() {
        let mut keys = SECRET_KEYS.to_vec();
        keys.sort_unstable();
        let before = keys.len();
        keys.dedup();
        assert_eq!(before, keys.len(), "SECRET_KEYS enthält Duplikate");
    }
}
