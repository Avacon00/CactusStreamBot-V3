//! Overlay-Routen + Capability-Matrix (§15, CONVENTIONS §4.8) — Rust-Spiegel
//! der Contracts. Quelle der Wahrheit: `packages/contracts/src/overlays.ts`;
//! die Paritäts-Tests unten vergleichen BEIDE Seiten direkt gegen die
//! TS-Datei (gleicher Ansatz wie `security/registry.rs`, kein manueller
//! Abgleich — „Parität ist Abnahmekriterium").

/// Kanonische Liste — EXAKT `OVERLAY_ROUTES` aus contracts/src/overlays.ts
/// (Reihenfolge verbindlich).
pub const OVERLAY_ROUTES: &[&str] = &[
    "song-queue",
    "alerts",
    "community",
    "channel-points",
    "session-recap",
    "shoutout",
    "raid-outgoing",
    "commercial-break",
    "hype-train",
    "stream-info",
    "clip-replay",
    "subathon",
    "goals",
    "poll-prediction",
    "fusion-chat",
    "audio",
    "audio-visualizer",
    "emote-gigantify",
    "kofi",
    "music",
];

/// `/remote` ist eine eigene Gateway-Seite (Fernbedienung), keine
/// Overlay-Route (contracts: `REMOTE_ROUTE`).
pub const REMOTE_ROUTE: &str = "remote";

/// Portbereich (§15) — es zählt der TATSÄCHLICH gebundene Port, niemals eine
/// Konstante annehmen. Spiegel von `GATEWAY_PORT_RANGE_START/END`.
pub const PORT_RANGE_START: u16 = 18455;
pub const PORT_RANGE_END: u16 = 18484;

/// Standard-Capabilities einer Overlay-Route.
const DEFAULT_CAPABILITIES: &[&str] = &["read-state", "control"];

pub fn is_overlay_route(route: &str) -> bool {
    OVERLAY_ROUTES.contains(&route)
}

/// Bekannt = Overlay-Route ODER remote.
pub fn is_known_route(route: &str) -> bool {
    is_overlay_route(route) || route == REMOTE_ROUTE || route == "deck"
}

/// Statische Capability-Matrix je Route — EXAKT `OVERLAY_CAPABILITIES` aus
/// den Contracts. Capability-Prüfungen je Route bleiben bewusst erhalten
/// (§15); unbekannte Routen erhalten den Default (Aufrufer validieren
/// `is_known_route` VOR der Capability-Abfrage).
pub fn capabilities(route: &str) -> &'static [&'static str] {
    match route {
        "deck" => &["deck-action"],
        // "control" bei stream-info ist kein Versehen: der Stream-Info-Publisher
        // (src/services/overlays/pub/stream.ts) speist diese Route, und ohne
        // Schreibrecht war das Overlay dauerhaft leer (Befund 11.11.).
        "stream-info" => &["read-state", "control"],
        "audio" => &["read-state", "control", "audio"],
        // Musik ist Audio-Ausgabe: ein Remote-Token (ohne "audio") darf hier
        // weder Titel einspielen noch den Player-Zustand fälschen.
        "music" => &["read-state", "control", "audio"],
        "audio-visualizer" => &["read-state", "audio"],
        "remote" => &["read-state", "control"],
        _ => DEFAULT_CAPABILITIES,
    }
}

/// Schreib-Capabilities einer Route = ihre Matrix OHNE `read-state`.
///
/// Ein `POST /api/control/{route}` verlangt ALLE davon (Befund 11.11.):
/// - `audio` = {control, audio}: vorher wurde nur `control` geprüft, also
///   durfte ein Remote-Token (read-state+control) beliebige `wavBase64`-Daten
///   in die Live-Audio-Route injizieren — die Capability `audio` war dekorativ
///   und die Trennung „Visuals steuern ≠ Audio abspielen" existierte nicht.
/// - `audio-visualizer` = {read-state, audio}: der feste `control`-Check ließ
///   dort JEDEN Publish mit 403 scheitern, das Overlay bekam nie Daten.
///
/// Leere Liste = Route ist read-only (`stream-info`), ein Control-POST ist dann
/// 405 statt still 403.
pub fn write_capabilities(route: &str) -> Vec<&'static str> {
    capabilities(route)
        .iter()
        .copied()
        .filter(|capability| *capability != "read-state")
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::iter::once;

    const TS_OVERLAYS: &str = include_str!("../../../packages/contracts/src/overlays.ts");

    /// Extrahiert die quoted Strings eines `export const NAME = [ … ]`-Blocks
    /// (gleicher Ansatz wie security/registry.rs).
    fn extract_array(src: &str, name: &str) -> Vec<String> {
        let marker = format!("export const {name} = [");
        let start = src
            .find(&marker)
            .unwrap_or_else(|| panic!("array {name} not found in contracts"));
        let rest = &src[start + marker.len()..];
        let end = rest.find(']').expect("array end ] not found");
        extract_quoted(&rest[..end])
    }

    /// Extrahiert einen `export const NAME = "wert";`-String.
    fn extract_string_const(src: &str, name: &str) -> String {
        let marker = format!("export const {name} = \"");
        let start = src
            .find(&marker)
            .unwrap_or_else(|| panic!("string const {name} not found in contracts"));
        let rest = &src[start + marker.len()..];
        let end = rest.find('"').expect("closing quote not found");
        rest[..end].to_string()
    }

    /// Extrahiert einen `export const NAME = 123;`-Zahlwert.
    fn extract_number(src: &str, name: &str) -> u64 {
        let marker = format!("export const {name} = ");
        let start = src
            .find(&marker)
            .unwrap_or_else(|| panic!("numeric const {name} not found in contracts"));
        let rest = &src[start + marker.len()..];
        let end = rest.find(';').expect("semicolon not found");
        rest[..end]
            .trim()
            .parse()
            .unwrap_or_else(|_| panic!("const {name} is not a number"))
    }

    /// Alle quoted Strings in einem Textfragment (Reihenfolge = Auftreten).
    fn extract_quoted(s: &str) -> Vec<String> {
        let mut out = Vec::new();
        let mut idx = 0;
        while let Some(q1) = s[idx..].find('"') {
            let a = idx + q1 + 1;
            match s[a..].find('"') {
                Some(q2) => {
                    out.push(s[a..a + q2].to_string());
                    idx = a + q2 + 1;
                }
                None => break,
            }
        }
        out
    }

    /// Parst den `OVERLAY_CAPABILITIES`-Block: Eintragszeilen enden auf `],`
    /// (die Deklarationszeile endet auf `= {` — die Typ-Signatur enthält zwar
    /// `[]`, endet aber nicht auf `],`). Schlüssel stehen teils ohne Quotes
    /// (`alerts:`), teils mit (`"song-queue":`).
    fn parse_capabilities(src: &str) -> Vec<(String, Vec<String>)> {
        let marker = "export const OVERLAY_CAPABILITIES";
        let start = src
            .find(marker)
            .expect("OVERLAY_CAPABILITIES not found in contracts");
        let rest = &src[start..];
        let end = rest.find("};").expect("object end }; not found");
        let mut out = Vec::new();
        for line in rest[..end].lines() {
            let line = line.trim();
            if !line.ends_with("],") {
                continue;
            }
            let (key_part, value_part) = match line.split_once(':') {
                Some(parts) => parts,
                None => continue,
            };
            let key = key_part.trim().trim_matches('"').to_string();
            out.push((key, extract_quoted(value_part)));
        }
        out
    }

    #[test]
    fn routes_parity_with_contracts() {
        let ts = extract_array(TS_OVERLAYS, "OVERLAY_ROUTES");
        let rust: Vec<String> = OVERLAY_ROUTES.iter().map(|s| s.to_string()).collect();
        assert_eq!(
            ts, rust,
            "OVERLAY_ROUTES-Drift zwischen @cactus/contracts und Rust-Spiegel (Inhalt ODER Reihenfolge)"
        );
    }

    #[test]
    fn remote_route_parity_with_contracts() {
        assert_eq!(
            extract_string_const(TS_OVERLAYS, "REMOTE_ROUTE"),
            REMOTE_ROUTE,
            "REMOTE_ROUTE-Drift zwischen contracts und Rust"
        );
    }

    #[test]
    fn port_range_parity_with_contracts() {
        assert_eq!(
            extract_number(TS_OVERLAYS, "GATEWAY_PORT_RANGE_START"),
            u64::from(PORT_RANGE_START),
            "Portbereich-Start-Drift"
        );
        assert_eq!(
            extract_number(TS_OVERLAYS, "GATEWAY_PORT_RANGE_END"),
            u64::from(PORT_RANGE_END),
            "Portbereich-Ende-Drift"
        );
    }

    #[test]
    fn capabilities_parity_with_contracts() {
        let ts = parse_capabilities(TS_OVERLAYS);
        let rust: Vec<(String, Vec<String>)> = OVERLAY_ROUTES
            .iter()
            .chain(once(&REMOTE_ROUTE))
            .map(|route| {
                (
                    route.to_string(),
                    capabilities(route).iter().map(|s| s.to_string()).collect(),
                )
            })
            .collect();
        assert_eq!(
            ts, rust,
            "OVERLAY_CAPABILITIES-Drift zwischen contracts und Rust-Spiegel"
        );
    }

    #[test]
    fn every_known_route_can_read_state() {
        for route in OVERLAY_ROUTES.iter().chain(once(&REMOTE_ROUTE)) {
            assert!(
                capabilities(route).contains(&"read-state"),
                "{route} ohne read-state — jede Route muss Zustand lesbar machen"
            );
        }
    }

    #[test]
    fn no_duplicate_routes() {
        let mut routes = OVERLAY_ROUTES.to_vec();
        routes.sort_unstable();
        let before = routes.len();
        routes.dedup();
        assert_eq!(before, routes.len(), "OVERLAY_ROUTES enthält Duplikate");
        assert!(
            !is_overlay_route(REMOTE_ROUTE),
            "remote darf keine Overlay-Route sein"
        );
        assert!(is_known_route(REMOTE_ROUTE), "remote muss bekannt sein");
    }
}
