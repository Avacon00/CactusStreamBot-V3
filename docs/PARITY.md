# Parität — Linux / Windows / Web-Edition

> **Stand 24.11.2026 (aktuell 1.576 Vitest-Tests in 187 Dateien, 4 Stream-Deck-Tests, 188 Cargo-Tests, i18n-Parität 2.387 Schlüssel je Sprache, Kontrastaudit 0 Fehler).**
> Unter Linux wurden das native `.AppImage` und `.deb` sowie die lokale OBS-32.2.0-Generalprobe
> durchgespielt (siehe [Generalprobe-Checkliste](GENERALPROBE_CHECKLISTE.md)). Der CI-Workflow
> enthält Linux und Windows; die manuelle Live-Abnahme mit dem echten Twitch-Hauptkanal,
> Windows-Hardware und physischen Zusatzgeräten (Stream Deck, Key Light, Ulanzi) steht weiter aus.

## 1. Desktop-Parität (Tauri 2)

Gleiche Codebasis für Linux und Windows (`tauri.conf.json`, CSP, Capabilities,
Migrationen identisch). Unterschiede liegen in Systemabhängigkeiten:

| Bereich | Linux | Windows | Anmerkung (ehrlich) |
|---|---|---|---|
| UI/Shell/Pages | implementiert | implementiert | WebKitGTK 4.1 vs. WebView2 — keine plattformgetesteten Rendering-Pfade |
| TTS `system` (espeak-ng) | implementiert (Distro-Dep `espeak-ng` in DEB/RPM-Depends deklariert) | implementiert, **aber** espeak-ng muss separat installiert sein (kein Installer-Dep) | Enginesuche = PATH-Probe mit `--version`; fehlt espeak → ehrlich `available:false` |
| TTS `webspeech` | implementiert — WebKitGTK bietet `speechSynthesis` möglicherweise NICHT (unklar, ungetestet) | implementiert — WebView2 bringt Systemstimmen | dokumentierte Ergänzung zur §4.9-Karte; `synthesizeAudio` wirft ehrliche Grenze (kein OBS-Weg) |
| TTS cloud (elevenlabs/piper) | implementiert (https) | identisch | Piper nur auf diesem Rechner (127.0.0.1/localhost, CSP) |
| TTS `polly` | Grenze: SigV4 im Browser nicht sauber → Adapter dokumentiert Grenze (kein Fake-Fallback) | identisch | openPoint: Rust-/Server-Proxy |
| OBS obs-websocket | implementiert — `ws://127.0.0.1:*` + `ws://localhost:*` (CSP) | identisch | LAN-OBS bleibt durch CSP ausgeschlossen |
| Overlay-Gateway | implementiert (127.0.0.1:18455+) — 19 Routen (17 mit Oberfläche, `audio` ohne, `music` als Player) + `remote` | identisch | axum in Rust, plattformunabhängig |
| Elgato Key Light | implementiert — SSRF-gesicherter Rust-IPC `device_keylight_request` (LAN/Loopback/`.local`) | identisch | nur automatisch/per Loopback-Mock geprüft; physische Hardware steht aus |
| Stream Deck / OpenDeck / StreamDock | Stream-Deck-Plugin (`integrations/streamdeck`) mit Pairing-Code und Heartbeat; OpenDeck dokumentiert | identisch | Hardware-Abnahme steht aus; ohne Plugin zeigt die UI „Getrennt“ |
| Ulanzi TC001 / TC53 | implementiert — Konfig-Persistenz + SSRF-gesicherter Rust-IPC `device_ulanzi_request` (`/api/stats`, `/api/notify`) | identisch | nur automatisch/per Loopback-Mock geprüft; physische Hardware steht aus |
| Twitch (IRC/EventSub/Helix) | implementiert | identisch | https + WSS-Hosts in CSP freigegeben |
| YouTube-Chat | Desktop-OAuth im Systembrowser und lesender Chat | identisch | Loopback-PKCE und Chat-Lebenszyklus automatisch geprüft |
| Backup/Restore | implementiert (Datei-Dialog, Pfad-Guard) | identisch | native Dialoge ungetestet |
| Single Instance | implementiert (plugin single-instance zuerst in lib.rs) | identisch | — |
| Soundboard-Dateien | Dialogauswahl wird ins App-Medienverzeichnis kopiert | identisch | Fehlende Altpfade per erneuter Auswahl reparieren. Dateikopie unter Linux getestet |
| Soundboard-/Reward-Ton im Stream | Routing über das lokale Gateway auf die OBS-Browserquelle „Cactus"; ohne eingerichtetes OBS spielt der Ton im App-Webview und ein Fehlschlag ist sichtbar | identisch | **nur automatisch geprüft** (Vertrag + Mocks). Mixerpegel, Aufnahme und Szenenwechsel an echtem OBS stehen aus — plattformunabhängig dieselbe Grenze |
| Lokales Ausgabegerät | Abhängig von `setSinkId` in WebKitGTK | Abhängig von `setSinkId` in WebView2 | Erklärter Standardausgang bei Fehlschlag. Reale Geräteprüfung ausstehend |

## 2. Sprach-Parität (DE/EN)

`src/languages/{de,en}.json` führen **identische Key-Sets** (Dev-Warnung bei
Missing-Keys). Laufzeittexte außerhalb React (`hooks/runtime-strings.ts`)
sind ebenfalls DE/EN-paritätisch — openPoint: Überführung in die JSONs.

## 3. Web-/Server-Edition (Stufe E/F — NICHT gebaut)

`apps/web`, `apps/server`, `integrations/`, `editions/self-hosting` existieren
noch nicht. Die Desktop-Seite hat den Contract bereits festgelegt, den die
Server-Edition bedienen MUSS (sonst Clients anpassen):

- `POST {baseUrl}/sync/push` — `SyncPushPayload {version:1, tenantId, commands?,
  aliases?, moderationRules?, pushedAt}`
- `POST {baseUrl}/sync/pull` — Body `{version:1, tenantId}` → `SyncPullPayload`
  (Pull ist desktop-autoritativ: Namens-Kollisionen werden clientseitig
  übersprungen, Server-`moderationRules` IGNORIERT — Authority `desktop`)
- `GET /relay/actions` → `RelayPollResult` (ok/empty/auth-error/network-error,
  je mit `generation`); `POST /relay/ack {id}`
- Auth: `Authorization: Bearer cloud.bridgeToken` + `X-Tenant-Id` — beide NUR
  aus lokaler Bridge-Konfig (nie aus Browser-/Server-Datensätzen).
- Relay-Aktionstypen: chat-message, mod-action, tts, sound, overlay-event.
- Geplante Server-Features ohne Desktop-Pendant (z. B. Ko-fi-Webhook-Empfang)
  speisen `kofiService.publishEvent` über das Relay — der Desktop kann selbst
  keine Webhooks empfangen (dokumentierte Grenze).

## 4. Status-Vokabular (Briefing md:31, §01)

implementiert → automatisch geprüft (Typecheck/Vitest/Cargo) → nativ geprüft
(cargo test + App-Lauf) → manuell bestätigt (echter Nutzerfluss).

Linux-Kaltstart und Beenden-Dialog sind geprüft. Echte
Provider-Flows, der OBS-Mixer und ein Restore an einem produktionsnahen Profil
sind Teil der ausstehenden manuellen Abnahme.
