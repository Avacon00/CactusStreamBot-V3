# Architektur — CactusStreamBot V3

> **Status (24.11.2026, ehrlich):** Der Code ist geschrieben **und** die
> Prüfkette läuft: `npm run verify:js`, `npm run verify:all`, `npm run audit:dead`
> und `npm run audit:contrast` sind Exit 0 (**1.576 Vitest-Tests in 187 Dateien**,
> **4 Stream-Deck-Tests**, **188 Cargo-Tests**, **2.387 i18n-Schlüssel je Sprache**,
> Build, `cargo fmt/clippy/test`), und die App wurde nativ im Linux-AppImage/DEB
> samt lokaler OBS-32.2.0-Generalprobe geprüft (siehe `docs/GENERALPROBE_CHECKLISTE.md`).
> Was weiterhin fehlt, ist die **manuelle Abnahme am echten Twitch-Hauptkanal**
> sowie auf physischer Hardware / Windows — siehe `docs/GENERALPROBE_CHECKLISTE.md`.

## 1. Auftrag & Einordnung

V3-Neubau des CactusStreamBot als lokales
Streaming-Kontrollzentrum: Dashboard, Befehle/Timer, Moderation, Community
(Giveaways/Polls/Predictions/Loyalty/Recap), Soundboard + TTS, Browser-
Overlays, Settings. Desktop-App (Tauri 2) zuerst; Server-Edition (Fastify 5 /
PostgreSQL 17) als spätere Etappe E/F — der Cloud-Contract dafür ist bereits
festgelegt (§ 8).

## 2. Monorepo-Layout

```
packages/contracts/   Nur-Typen + Konstanten (17 Module + Barrel) — KEIN IO
packages/core/        Reine Logik + Vitest-Tests (Policy, Timer, Templates,
                      Aliase, Moderation, TTS-Policy/Filter, Format)
src/                  Desktop-UI (React 19 + TypeScript, Vite 8, Tailwind 4)
  components/         ui/* (23 Primitive), layout/*, settings-Abschnitte
  hooks/              Laufzeit-Schicht (§ 5) — Orchestrierung, kein UI
  pages/              7 Seiten + SetupWizard (lazy, ErrorBoundary je Route)
  services/           IO-Schicht: ipc, database/+9 Repos, twitch/7, youtube/3,
                      obs/4, tts/9, gateway, community/5, moderation,
                      security, backup, soundboard, songrequests, devices/6,
                      discord, kofi, cloud/2
  stores/             10 Zustand-Stores (UI-Zustand, Draft-Muster)
  i18n/, languages/   DE/EN mit identischen Key-Sets
src-tauri/            Rust: 30 IPC-Commands, security/backup/local_tts/
                      overlay_gateway/dbtx, sqlx-Pool, Migration 001
                      (22 Tabellen), assets/overlays (20 Routen + remote + shared)
docs/                 Dieses Dokument, CONVENTIONS.md (verbindlich!),
                      SECURITY.md, PARITY.md, TTS_OBS_GUIDE_DE.md
```

Später (Offen 2): `apps/server`, `apps/web`, `integrations/`, `editions/`.

## 3. Schichtenmodell & Abhängigkeitsrichtung

```
contracts ← core ← services ← stores ← hooks ← pages/components
              ↑        ↑________________↑ (Stores rufen Services)
Rust (src-tauri) ← IPC ← services/ipc.ts
```

- **contracts**: gemeinsame Wahrheit (Typen, SETTINGS_KEYS, SECRET_KEYS,
  Overlay-Routen, FEATURE_SCOPES). Eingefroren gegen Fremdänderung.
- **core**: reine Funktionen, deterministisch, getestet. Entscheidungen
  (darf Befehl laufen? Timer fällig? TTS erlaubt? Regelverstoß?) liegen HIER,
  nie in Services oder UI.
- **services**: einziger IO (DB, IPC, fetch, WebSocket). Services kennen
  keine Stores — AUSNAHME dokumentiert: obs/audio-source (Pairing-URL) und
  tts/routing (Audio-Flags) lesen Settings-Zustand; connection.ts verdrahtet
  Chat→useChatStore als bewusste Modul-Init.
- **stores**: Zustand + Draft-Muster (§06): Lesefehler behalten alte Daten
  (`error` sichtbar), Save-Fehler behalten den Draft, Erfolgsmeldung erst
  nach bestätigter Persistenz.
- **hooks**: Laufzeit-Verdrahtung (§ 5). Exportieren überwiegend Funktionen,
  keine konkurrierenden Abos.
- **pages**: zeigen Store-Zustand ehrlich (loading/error/empty), keine
  Fixtures in Produktionsansichten.

## 4. Datenhaltung

- **SQLite** (`app_config_dir/cactus.db`): UI-Pfad über `plugin-sql`
  (getDb/runTransaction, 9 Repositories, nur registrierte Settings-Keys —
  seit Welle 12 auch `app.closeBehavior`);
  Rust-Pfad über eigenen sqlx-Pool (security/backup brauchen secret_meta).
  Transaktionen laufen über den IPC `db_transaction` (`src-tauri/src/dbtx.rs`),
  der denselben Pool wie plugin-sql mit `pool.begin()` nutzt — plugin-sql selbst
  hat keine Transaktions-API (Befund/Fix 11.11.2026).
- **Migration** `001_initial.sql`: 22 Tabellen (events+recap in EINER
  events-Tabelle; tts_history; mod_log; secret_meta/security_meta).
- **localStorage** (bewusst, SETTINGS_KEYS ist eingefroren): Overlay-Pairings
  (`cactus.overlay.pairings.v3`), Ulanzi-Gerätekonfig, UI-Präferenzen,
  Settings-Entwurfs-Autosave (`cactus.settings.draft.v3`).
- **Secrets**: NIE in settings-Klartext — Registry `SECRET_KEYS`, Verschlüsse-
  lung siehe SECURITY.md.

## 5. Laufzeit (Hooks-Schicht)

`App.tsx → useAppRuntime()` komponiert in dieser Reihenfolge:

1. **use-database** — DB-Boot einmal; Fehler sichtbar (Banner in App.tsx).
2. **use-settings** — AppSettings, TTS-Settings (Fehler → Toast), Bestände
   (Commands/Sounds/Songrequests).
3. **use-twitch** — Orchestrator. Chat-Pipeline (nur `isCommandEligible`):
   `Moderation → noteChatActivity → Befehl → TTS → Community`. Erfolgreiche
   Mod-Aktion bricht ab. Event-Routing: Live-Zustand (+Helix-Backfill via
   `getStreamInfo`), Alerts, Recap/Discord, TTS/Sound bei Redemptions,
   stream.online → YouTube-Start. Event-ID-Dedupe (Sicherheitsnetz).
4. **use-youtube** — Chat-Polling-Start bei enabled+Token; Retry 120 s nur
   bei „disconnected" (nie nach manuellem Stopp, nie bei Quota/Auth-error).
5. **use-obs** — Auto-Connect bei enabled+host; Retry 45 s (nie nach
   „stopped by user").
6. **use-autosave / use-unsaved-changes** — Entwurfsschutz (§06).
7. Scheduler: **Befehls-Timer** (15 s-Tick, `timerDue`/`timerCommit`, nur bei
   verbundenem Chat) + **Song-Queue→Overlay-Sync** (250 ms-Debounce).

Commit-Semantik überall (§12): `count`/`timerLastRunAt` ändern sich NUR nach
tatsächlichem Versand — Retries zählen nie doppelt.

## 6. TTS — drei Signalwege (§14, nie vermischt)

`enqueue` (synchron → `TtsJob|null`) → Single-Active-Queue → Adapter
(system/espeak, webspeech, elevenlabs, polly [SigV4-Grenze], piper) →
Route: **local-preview** (Webview, previewVolume) | **obs-source**
(Gateway-Route „audio" → Browser-Quelle „Cactus" in OBS) | **monitoring**
(Mithören, voller Pegel). Ablehnungen werden als SICHTBARE failed-Jobs
eingereiht; „done" auf obs-source = Publish bestätigt (Overlay meldet keine
Wiedergabe — ehrliche Grenze). Persistenz/Recap sind Sekundäreffekte.

## 7. Overlay-Gateway (Rust, axum 0.8)

127.0.0.1:18455+ (Port-Range), 19 Routen + `remote`-Bedienseite. Tokens nur
als sha256-hex; Capability-Matrix statisch; Remote-Token = Schnittmenge mit
Zielroute; Origin-Check auf control-POST; Envelope-Generation NUR serverseits;
Clients pollen 1,5 s (Backoff 1→15 s). Overlays: ausschließlich `textContent`,
immer dunkel, reduced-motion-respektierend, defensive Empty-States.

## 8. Cloud/Server-Edition (Stufe F — Contract steht, Implementierung fehlt)

Desktop-seitig fertig: `cloud/sync.ts` + `cloud/relay.ts`. Festgelegter
Contract: `POST {baseUrl}/sync/push`, `POST /sync/pull`,
`GET /relay/actions`, `POST /relay/ack`; `Authorization: Bearer
cloud.bridgeToken` + `X-Tenant-Id` (nur aus lokaler Konfig). Authority:
commands/moderation = desktop (Pull importiert desktop-autoritativ, ignoriert
Server-moderationRules). Relay-Generationen schützen vor Stale-Polls (§18).
Ein künftiges `apps/server` MUSS diesen Contract bedienen (PARITY.md).

## 9. Fehlerphilosophie (§06/§07/§08 — überall gültig)

Kein Demo-Erfolg: Zustände sind echt (`connected` nur nach Protokoll-Beweis),
Lesefehler werden nie als leerer Bestand gespeichert, Success-Toasts erst nach
Persistenz, Fehlermeldungen erklärbar + ohne Secrets, sichtbare Fehleransichten
statt nur console.error. Statusvokabular: implementiert / automatisch geprüft
/ nativ geprüft / manuell bestätigt — erreicht ist Stufe 2 überall, Stufe 3
punktuell (App-Start, Gateway, Tray, Beenden-Dialog), Stufe 4 nur für den
Beenden-Dialog per Nutzerklick.

## 10. Offene Punkte

Aktuell offen: CSP/LAN-Grenze, Soundboard-fs-Scope,
obsWebSocket-EventBatch ohne Listener-Registration (unkritisch:
eventSubscriptions=0), runtime-strings → i18n-JSON, Polly-SigV4.
