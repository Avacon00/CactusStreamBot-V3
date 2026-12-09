//! IPC-Commands des Overlay-Gateways (Namen + Pfade verbindlich, §4.6).
//! DTOs spiegeln `GatewayInfo`/`OverlayPairing` aus @cactus/contracts
//! (camelCase, Optionals werden ausgelassen statt `null` serialisiert).
//!
//! Ehrlichkeitsregeln (§06/§15):
//! - `gateway_stop` wartet kurz auf den Graceful Shutdown und meldet den
//!   ZUSTAND — läuft der Server noch, bleibt `running: true`.
//! - `gateway_pair` erfordert ein laufendes Gateway (kein Schein-Pairing
//!   ohne Server) und nennt die Obergrenze beim Erreichen ehrlich.
//! - `gateway_unpair` meldet einen erklärbaren Fehler, wenn der Server keinen
//!   Token zu dem Overlay kennt — „nichts entpaart" ist kein Erfolg (§06).
//! - Der Klartext-Token existiert genau einmal: im Rückgabewert von
//!   `gateway_pair`. Gespeichert wird nur der sha256-hex (mod.rs).

use serde::Serialize;
use std::collections::HashMap;

use crate::error::IpcError;
use crate::overlay_gateway::routes::{self, REMOTE_ROUTE};
use crate::overlay_gateway::{
    gateway, lock_or_recover, pairing_store, revoke_tokens_by_overlay, server, TokenEntry,
    MAX_PAIRINGS,
};
use crate::security::crypto::{random_bytes, sha256_hex};

/// Über Neustarts stabil (pairing_store): gespeicherte Pairings gehören zu
/// genau diesem Token-Speicher, die UI vergleicht die ID.
fn instance_id() -> String {
    pairing_store::instance_id()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayInfoDto {
    pub instance_id: String,
    pub running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayPairingDto {
    pub instance_id: String,
    pub overlay_id: String,
    pub route: String,
    /// Klartext-Token — NUR hier, Speicherung ausschließlich als Hash.
    pub token: String,
    pub url: String,
}

/// Ergebnis von `gateway_unpair` — Spiegel von `OverlayUnpairResult` aus
/// @cactus/contracts. Die Anzahl ist Teil des Vertrags, damit die UI sagen kann,
/// WAS sie erreicht hat (und nicht nur „fertig").
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayUnpairDto {
    pub overlay_id: String,
    /// Route, für die der entwertete Token laut Server galt.
    pub route: String,
    /// Anzahl entwerteter Token-Einträge (regelfällig 1).
    pub removed_tokens: usize,
}

/// Momentaufnahme des Gateway-Zustands (niemals optimistisch geschönt).
fn snapshot() -> GatewayInfoDto {
    let inner = lock_or_recover(&gateway().inner);
    GatewayInfoDto {
        instance_id: instance_id(),
        running: inner.running,
        port: inner.port,
        base_url: inner.port.map(|port| format!("http://127.0.0.1:{port}")),
        started_at: inner.started_at.clone(),
    }
}

#[tauri::command]
pub async fn gateway_info() -> Result<GatewayInfoDto, IpcError> {
    Ok(snapshot())
}

#[tauri::command]
pub async fn gateway_start() -> Result<GatewayInfoDto, IpcError> {
    // Idempotent: läuft der Server bereits, ist das kein Fehler.
    server::start().await?;
    Ok(snapshot())
}

#[tauri::command]
pub async fn gateway_stop() -> Result<GatewayInfoDto, IpcError> {
    server::request_stop();
    // Kurz warten, damit der Graceful Shutdown den State zurücksetzen kann —
    // der Snapshot ist danach ehrlich (läuft er noch, steht da running:true).
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    Ok(snapshot())
}

/// Kern von `gateway_pair` — bewusst SYNC und damit ohne Tauri-Laufzeit
/// testbar (die Rotation des Vorgänger-Tokens ist Teil des Vertrags).
fn pair_overlay(route: String) -> Result<OverlayPairingDto, IpcError> {
    if !routes::is_known_route(&route) || route == "deck" {
        return Err(IpcError::validation(format!(
            "unknown overlay route: {route}"
        )));
    }
    let port = {
        let inner = lock_or_recover(&gateway().inner);
        match (inner.running, inner.port) {
            (true, Some(port)) => port,
            _ => {
                return Err(IpcError::provider(
                    "gateway is not running — start it first",
                ))
            }
        }
    };

    // 32 Zufallsbytes → hex (256 Bit Entropie). Pairing-Token sind
    // capability-gebundene Zufalls-IDs, keine App-Secrets (§15).
    // Prüfung auf MAX_PAIRINGS und Rotation derselben Route laufen atomar
    // unter demselben Mutex: auch bei voller Tabelle darf „Neu koppeln“ eine
    // bestehende Route rotieren, und bei Ablehnung bleibt alles erhalten.
    let token = hex::encode(random_bytes::<32>());
    let overlay_id = uuid::Uuid::new_v4().to_string();
    let rotated = {
        let mut tokens = lock_or_recover(&gateway().tokens);
        insert_pairing_locked(&mut tokens, &route, &token, &overlay_id)?
    };
    pairing_store::persist();
    if rotated > 0 {
        tracing::info!(
            route = %route,
            rotated,
            "overlay_gateway: vorherigen Token derselben Route entwertet (Pairing-Rotation)"
        );
    }

    let url = if route == REMOTE_ROUTE {
        format!("http://127.0.0.1:{port}/remote?token={token}")
    } else {
        // Die Musikquelle lädt über `localhost`: von 127.0.0.1 aus lehnt
        // YouTube manche Videos ab (Fehler 150).
        let host = if route == "music" {
            "localhost"
        } else {
            "127.0.0.1"
        };
        format!("http://{host}:{port}/overlay/{route}?token={token}")
    };
    Ok(OverlayPairingDto {
        instance_id: instance_id(),
        overlay_id,
        route,
        token,
        url,
    })
}

fn insert_pairing_locked(
    tokens: &mut HashMap<String, TokenEntry>,
    route: &str,
    token: &str,
    overlay_id: &str,
) -> Result<usize, IpcError> {
    let has_existing_for_route = tokens.values().any(|entry| entry.route == route);
    if !has_existing_for_route && tokens.len() >= MAX_PAIRINGS {
        return Err(IpcError::validation(format!(
            "pairing limit reached ({MAX_PAIRINGS}) — remove unused pairings on the Overlays page"
        )));
    }
    let rotated = super::revoke_locked(tokens, |entry| entry.route == route).len();
    tokens.insert(
        sha256_hex(token.as_bytes()),
        TokenEntry {
            overlay_id: overlay_id.to_string(),
            route: route.to_string(),
            capabilities: routes::capabilities(route)
                .iter()
                .map(|s| s.to_string())
                .collect(),
        },
    );
    Ok(rotated)
}

#[tauri::command]
pub async fn gateway_pair(route: String) -> Result<OverlayPairingDto, IpcError> {
    pair_overlay(route)
}

/// Längengrenze der `gateway_unpair`-Eingabe (§10: Rust validiert zusätzlich).
/// Ein Overlay-Id ist ein UUID v4 aus `gateway_pair` (36 Zeichen); die Grenze
/// ist bewusst FORM-offen (kein UUID-Parser), damit ein Id-Format aus einer
/// früheren Version als „nicht gepairt" und nicht als „ungültig" erscheint.
const MAX_OVERLAY_ID_CHARS: usize = 64;

/// Eingabevalidierung: nicht leer, Längenlimit, konservative Zeichen. Gibt den
/// getrimmten Wert zurück (Lookup gegen `TokenEntry::overlay_id`).
fn validate_overlay_id(raw: &str) -> Result<String, IpcError> {
    let id = raw.trim();
    if id.is_empty() {
        return Err(IpcError::validation(
            "invalid-overlay-id: must not be empty",
        ));
    }
    if id.chars().count() > MAX_OVERLAY_ID_CHARS {
        return Err(IpcError::validation(format!(
            "invalid-overlay-id: longer than {MAX_OVERLAY_ID_CHARS} characters"
        )));
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(IpcError::validation(
            "invalid-overlay-id: unexpected characters (expected a uuid)",
        ));
    }
    Ok(id.to_string())
}

/// Kern von `gateway_unpair` — bewusst SYNC und damit ohne Tauri-Laufzeit
/// testbar; `server.rs` prüft darüber den echten Authorize-Pfad.
///
/// Fehlermarken für das TS-Mapping (services/gateway): `invalid-overlay-id`,
/// `not-paired`.
pub(crate) fn unpair_overlay(raw: &str) -> Result<OverlayUnpairDto, IpcError> {
    let overlay_id = validate_overlay_id(raw)?;
    let removed = revoke_tokens_by_overlay(&overlay_id);
    if removed.is_empty() {
        // Kein stiller Erfolg (§06): wenn der Server keinen Token zu dem
        // Overlay kennt, wurde auch nichts entpaart. Typische Ursache: ein
        // Pairing aus einer Version vor dem 16.11.2026 (damals nur im Speicher).
        return Err(IpcError::not_found(format!(
            "not-paired: no active token for overlay {overlay_id} — it was already removed or created before pairings were saved"
        )));
    }
    pairing_store::persist();
    let route = removed.first().expect("removed ist nicht leer").clone();
    tracing::info!(
        overlay_id = %overlay_id,
        route = %route,
        removed = removed.len(),
        "overlay_gateway: pairing entwertet"
    );
    Ok(OverlayUnpairDto {
        overlay_id,
        route,
        removed_tokens: removed.len(),
    })
}

#[tauri::command]
pub async fn gateway_unpair(overlay_id: String) -> Result<OverlayUnpairDto, IpcError> {
    unpair_overlay(&overlay_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::IpcErrorKind;

    /// Serialisiert Tests, die den GATEWAY-INNENZUSTAND (running/port) anfassen
    /// — die Map-Tests brauchen das nicht und laufen weiter parallel.
    static INNER_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// Legt einen Token-Eintrag an wie `gateway_pair` (ohne laufenden Server)
    /// und gibt den Klartext-Token zurück.
    fn seed_token(overlay_id: &str, route: &str) -> String {
        let token = format!("tok-{route}-{overlay_id}");
        lock_or_recover(&gateway().tokens).insert(
            sha256_hex(token.as_bytes()),
            TokenEntry {
                overlay_id: overlay_id.to_string(),
                route: route.to_string(),
                capabilities: routes::capabilities(route)
                    .iter()
                    .map(|s| s.to_string())
                    .collect(),
            },
        );
        token
    }

    /// Frisches (UUID-v4-)Overlay auf einer Route — Kollisionen mit anderen
    /// Tests sind damit ausgeschlossen.
    fn seed_paired(route: &str) -> (String, String) {
        let overlay_id = uuid::Uuid::new_v4().to_string();
        let token = seed_token(&overlay_id, route);
        (overlay_id, token)
    }

    fn token_known(token: &str) -> bool {
        lock_or_recover(&gateway().tokens).contains_key(&sha256_hex(token.as_bytes()))
    }

    fn error_of(result: Result<OverlayUnpairDto, IpcError>) -> IpcError {
        result.expect_err("erwartet wurde ein erklärbarer Fehler")
    }

    #[test]
    fn unpair_entwertet_den_token_des_overlays() {
        let (overlay_id, token) = seed_paired("alerts");
        assert!(
            token_known(&token),
            "Seed: Token muss vor dem Unpair gelten"
        );

        let outcome = unpair_overlay(&overlay_id).expect("unpair muss gelingen");
        assert_eq!(outcome.overlay_id, overlay_id);
        assert_eq!(outcome.route, "alerts");
        assert_eq!(outcome.removed_tokens, 1);
        assert!(
            !token_known(&token),
            "nach dem Entpaaren darf der Hash des Tokens nicht mehr in der Map stehen"
        );
    }

    #[test]
    fn unpair_von_nichts_gepairtem_ist_ein_erklaerbarer_fehler() {
        // (b) Kein stiller Erfolg: fremdes, aber wohlgeformtes Overlay-Id.
        let err = error_of(unpair_overlay(&uuid::Uuid::new_v4().to_string()));
        assert_eq!(err.kind, IpcErrorKind::NotFound);
        assert!(
            err.message.contains("not-paired"),
            "TS-Mapping braucht die Fehlermarke, war: {}",
            err.message
        );
        assert!(!err.retryable, "ein fehlendes Pairing ist kein Retry-Fall");

        // Der zweite Aufruf auf ein ECHTES Pairing ist derselbe Fall.
        let (overlay_id, _token) = seed_paired("goals");
        unpair_overlay(&overlay_id).expect("erster Unpair muss gelingen");
        let again = error_of(unpair_overlay(&overlay_id));
        assert_eq!(again.kind, IpcErrorKind::NotFound);
        assert!(again.message.contains("not-paired"));
    }

    #[test]
    fn unpair_laesst_andere_routen_und_andere_overlays_unberuehrt() {
        // (c) kein Seiteneffekt: gleiche Route anderer Overlay, andere Route,
        // Remote-Token (gilt routenübergreifend) bleiben erhalten.
        let (victim_id, victim_token) = seed_paired("alerts");
        let (same_route_id, same_route_token) = seed_paired("alerts");
        let (_other_route_id, other_route_token) = seed_paired("song-queue");
        let (_remote_id, remote_token) = seed_paired(REMOTE_ROUTE);

        unpair_overlay(&victim_id).expect("unpair muss gelingen");

        assert!(!token_known(&victim_token));
        for (label, token) in [
            ("gleiches Overlay andere Id", &same_route_token),
            ("andere Route", &other_route_token),
            ("remote", &remote_token),
        ] {
            assert!(token_known(token), "{label} darf nicht betroffen sein");
        }
        // Aufräumen: Rest-Bestand nicht unnötig wachsen lassen.
        let _ = unpair_overlay(&same_route_id);
    }

    #[test]
    fn unpair_validiert_die_eingabe_in_rust() {
        // §10: IPC-Eingaben werden zusätzlich in Rust validiert — die Map wird
        // dafür gar nicht erst angefasst.
        for raw in [
            "",
            "   ",
            &"x".repeat(MAX_OVERLAY_ID_CHARS + 1),
            "alert s",
            "overlay/../etc",
            "tok\nnewline",
            "id?query=1",
        ] {
            let err = error_of(unpair_overlay(raw));
            assert_eq!(
                err.kind,
                IpcErrorKind::Validation,
                "Eingabe {raw:?} muss validierungsfehler sein"
            );
            assert!(
                err.message.contains("invalid-overlay-id"),
                "Marke fehlt bei {raw:?}: {}",
                err.message
            );
        }
        // Wohlgeformt, aber unbekannt -> not-found, NICHT validation.
        assert_eq!(
            error_of(unpair_overlay("0f9d5b6c-2f1e-4c3a-8b7a-1d2e3f4a5b6c")).kind,
            IpcErrorKind::NotFound
        );
        // Trimmen vor dem Lookup (Token-Extraktion im Server macht es genauso).
        let (overlay_id, token) = seed_paired("community");
        unpair_overlay(&format!("  {overlay_id}  ")).expect("gerandter Wert muss treffen");
        assert!(!token_known(&token));
    }

    #[test]
    fn unpair_entwertet_alle_token_eines_overlays() {
        // Mehrere Token unter einem Overlay-Id sind über gateway_pair nicht
        // erreichbar (je Pair ein frisches UUID), der Entpaar-Pfad muss aber
        // vollständig sein — sonst bliebe ein gültiger Token zurück.
        let overlay_id = uuid::Uuid::new_v4().to_string();
        let first = seed_token(&overlay_id, "alerts");
        lock_or_recover(&gateway().tokens).insert(
            sha256_hex(format!("{first}-zwei").as_bytes()),
            TokenEntry {
                overlay_id: overlay_id.clone(),
                route: "song-queue".to_string(),
                capabilities: routes::capabilities("song-queue")
                    .iter()
                    .map(|s| s.to_string())
                    .collect(),
            },
        );

        let outcome = unpair_overlay(&overlay_id).expect("unpair muss gelingen");
        assert_eq!(outcome.removed_tokens, 2);
        // Sortierte Rückgabe (revoke_locked) macht das deterministisch:
        // "alerts" < "song-queue", also meldet der DTO die erste Route.
        assert_eq!(outcome.route, "alerts", "erste Route wird gemeldet");
        assert!(!token_known(&first));
        assert!(!token_known(&format!("{first}-zwei")));
    }

    #[test]
    fn pair_rotiert_den_vorherigen_token_derselben_route() {
        // „Neu koppeln" ersetzt in der UI den Eintrag; ohne Rotation bliebe der
        // alte Token gültig und wäre von der Seite aus nie mehr entpaarbar.
        let _guard = INNER_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let previous = {
            let inner = lock_or_recover(&gateway().inner);
            (inner.running, inner.port)
        };
        {
            let mut inner = lock_or_recover(&gateway().inner);
            inner.running = true;
            inner.port = Some(18499);
        }

        let alt = pair_overlay("shoutout".to_string()).expect("pair muss gelingen");
        let neu = pair_overlay("shoutout".to_string()).expect("erneutes pair muss gelingen");
        assert_ne!(
            alt.token, neu.token,
            "Rotation muss einen neuen Token erzeugen"
        );
        assert_ne!(alt.overlay_id, neu.overlay_id);
        assert!(
            !token_known(&alt.token),
            "der Vorgänger-Token derselben Route muss entwertet sein"
        );
        assert!(token_known(&neu.token));
        assert!(neu.url.contains("18499"), "URL nutzt den echten Port");
        assert!(neu.url.starts_with("http://127.0.0.1:18499/"));
        let musik = pair_overlay("music".to_string()).expect("pair music");
        assert!(
            musik
                .url
                .starts_with("http://localhost:18499/overlay/music?"),
            "YouTube braucht localhost: {}",
            musik.url
        );
        unpair_overlay(&musik.overlay_id).expect("unpair music");

        unpair_overlay(&neu.overlay_id).expect("unpair des frischen Pairings");
        assert!(!token_known(&neu.token));

        let mut inner = lock_or_recover(&gateway().inner);
        (inner.running, inner.port) = previous;
    }

    #[test]
    fn pairings_leben_nur_im_speicher_neustart_ist_leer() {
        // (d) Verhalten dokumentiert statt erfunden: Token liegen ausschließlich
        // in GatewayState::tokens (OnceLock im Prozess, mod.rs). Es gibt keine
        // DB-Tabelle und keine Datei dafür — ein App-Neustart beginnt deshalb
        // ZICHER leer, jede alte Overlay-URL antwortet dann mit 401. Ein
        // gateway_stop/start innerhalb EINES Laufs dagegen berührt die Map
        // nicht (server::request_stop setzt nur `inner` zurück) — Token
        // überleben einen Stopp.
        let fresh = crate::overlay_gateway::GatewayState::default();
        assert!(
            lock_or_recover(&fresh.tokens).is_empty(),
            "frischer Gateway-Zustand darf keine Pairings kennen"
        );
        let (overlay_id, token) = seed_paired("kofi");
        assert!(
            token_known(&token),
            "im laufenden Prozess überlebt der Token einen Stopp"
        );
        unpair_overlay(&overlay_id).expect("aufräumen");
    }

    #[test]
    fn max_pairings_erlaubt_rotation_bestehender_route_aber_blockt_neue_route() {
        let mut tokens: HashMap<String, TokenEntry> = HashMap::new();
        for i in 0..MAX_PAIRINGS {
            let route = if i == 0 { "shoutout" } else { "alerts" };
            tokens.insert(
                sha256_hex(format!("tok-{i}").as_bytes()),
                TokenEntry {
                    overlay_id: format!("ov-{i}"),
                    route: route.to_string(),
                    capabilities: Vec::new(),
                },
            );
        }
        assert_eq!(tokens.len(), MAX_PAIRINGS);

        // Neue Route wird ehrlich abgewiesen, bestehende Tokens bleiben unberührt.
        let err = insert_pairing_locked(&mut tokens, "kofi", "tok-new", "ov-new")
            .expect_err("neue Route muss am Limit scheitern");
        assert!(err.message.contains("pairing limit reached"));
        assert_eq!(tokens.len(), MAX_PAIRINGS);
        assert!(tokens.contains_key(&sha256_hex(b"tok-0")));

        // Rotation einer bereits gepairten Route gelingt auch bei vollem Limit atomar.
        let rotated = insert_pairing_locked(&mut tokens, "shoutout", "tok-rot", "ov-rot")
            .expect("Rotation bestehender Route muss am Limit gelingen");
        assert_eq!(rotated, 1);
        assert_eq!(tokens.len(), MAX_PAIRINGS);
        assert!(!tokens.contains_key(&sha256_hex(b"tok-0")));
        assert!(tokens.contains_key(&sha256_hex(b"tok-rot")));
    }
}
