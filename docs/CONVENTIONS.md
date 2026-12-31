# CactusStreamBot V3 — Konventionen & Koordinationsvertrag

Stand: Etappe A–D (Desktop-Fundament). Dieses Dokument ist **verbindlich** für alle Module.
Es definiert die vorab festgelegten Schnittstellen („Predefined APIs"), damit parallel
entstehende Module ohne Sicht aufeinander zusammenpassen. Abweichungen werden **an der
betroffenen Stelle dieses Dokuments** vermerkt (z. B. §4.7.1) und bekommen einen
Entscheidungsblock hier im Dokument; eine separate `docs/DECISIONS.md` gibt es nicht.

> **Hinweis — Historischer Bau-Vertrag:** Diese Konventionsdatei entstand vor dem
> ersten Build-Lauf („Etappe A–D"). Tooling, Typecheck, Tests und Rust-Builds sind
> inzwischen eingerichtet und laufen regulär; den aktuellen verifizierten Stand
> dokumentieren `README.md` und `docs/DEVELOPMENT.md`.

---

## 1. Produkt & Version

- Produkt: **CactusStreamBot V3** — lokales Streaming-Control-Center, optional Server-Edition.
- Version: `3.0.0-alpha.11` (V3-Neubau; das Original führte 1.1.4 — kein globaler Versionssync erfunden).
- Sprachen: **DE und EN** für alle Nutzeroberflächen (DE primär). Code-Kommentare: Englisch.
- Zielgrößen: Desktop 1600×1000, Mindestfenster **1100×700** (muss bedienbar bleiben).

## 2. Repo-Layout & Ownership

```
package.json / tsconfig.json / vite.config.ts   → Orchestrator (nicht von Modulen editieren!)
docs/CONVENTIONS.md                             → Orchestrator
docs/**                                         → Docs-Modul (spätere Etappe)
scripts/**                                      → Tooling (audit-contrast.mjs → Design-System-Modul)
packages/contracts/**                           → Contracts-Modul
packages/core/**                                → Core-Modul
src/index.css, src/lib/utils.ts                 → Design-System-Modul
src/components/theme-provider.tsx               → Design-System-Modul
src/components/ui/**                            → Design-System-Modul
index.html, src/main.tsx, src/App.tsx           → Shell-Modul
src/components/layout/**                        → Shell-Modul
src/stores/**                                   → Shell-Modul
src/i18n/**, src/languages/**                   → i18n/Pages-Modul
src/components/wizard/**                        → i18n/Pages-Modul
src/pages/**                                    → i18n/Pages-Modul
src/services/ipc.ts, database/**, twitch/**,
  youtube/**, obs/**                            → Services-Platform-Modul
src/services/{tts,soundboard,songrequests,
  community,gateway,security,backup,devices,
  discord,kofi,cloud}/**                        → Services-Features-Modul
src/hooks/use-{twitch,youtube,obs,database}.ts  → Services-Platform-Modul
src/hooks/** (alle übrigen)                     → Services-Features-Modul
src-tauri/ (Cargo.toml, build.rs, tauri.conf.json,
  capabilities/, src/{main,lib,error,state,app,db}.rs,
  src/migrations/**)                            → Rust-Foundation-Modul
src-tauri/src/security/**, src/backup/**        → Rust-Security-Modul
src-tauri/src/local_tts/**                      → Rust-Security-Modul (TTS-Teil)
src-tauri/src/overlay_gateway/**,
  src-tauri/assets/overlays/**                  → Gateway-Modul
apps/server/**, apps/web/**                     → Server-Edition (Etappe E, später)
integrations/**                                 → Geräte-Plugins (später)
editions/self-hosting/**                        → Self-Hosting (später)
```

**Regel:** Kein Modul schreibt außerhalb seiner Pfade. Benötigte Änderungen fremder Module
→ im Abschlussbericht unter `openPoints` melden, nicht selbst editieren.

## 3. Gemeinsame Pakete (Grenzen)

- **`@cactus/contracts`** (`packages/contracts`): Nur TypeScript-Typen, Unions, Konstanten.
  **Keine** Imports von React, Zustand, Tauri, DB-Treibern, Node-APIs. Keine Runtime-Logik
  außer reinen Konstanten/Type-Guards. Export über `src/index.ts` (Barrel).
- **`@cactus/core`** (`packages/core`): Reine Regeln (Befehlspolitik, Timer, Moderation,
  TTS-Filter, Templates, Formatierung). Darf **nur** `@cactus/contracts` importieren.
  Keine Seiteneffekte, keine Clock/Zufall direkt — `now`/`rng` als Parameter (Testbarkeit).
- Desktop-UI importiert beide via `@cactus/contracts` bzw. `@cactus/core`
  (Alias in tsconfig/vite bereits eingerichtet).
- `@/…` zeigt auf `src/…`.

## 4. Predefined APIs (Koordinationsvertrag)

### 4.1 i18n — `src/i18n/index.ts` (i18n/Pages-Modul)

```ts
export type Lang = "de" | "en";
export function LanguageProvider(props: { children: React.ReactNode }): JSX.Element;
export function useI18n(): {
  lang: Lang;
  setLang(lang: Lang): void;
  /** Dot-Path-Key gegen src/languages/{lang}.json, {var}-Interpolation. */
  t(key: string, vars?: Record<string, string | number>): string;
};
```

- Erkennung: Browser-Locale; `de*` → `de`, sonst `en`. Persistenz: `localStorage["cactus.lang.v3"]`.
- Fehlender Key → Key selbst rendern + `console.warn` (nur dev).
- `src/languages/de.json` und `en.json` haben **identische Key-Sets** (verschachtelt, dot-access).
- Alle Nutzer-Strings in `src/pages`, `src/components` (außer `ui/**`-Defaults), Wizard laufen über `t()`.

### 4.2 Theme — `src/components/theme-provider.tsx` (Design-System-Modul)

```ts
export type ThemeMode = "light" | "dark" | "system";
export type AccentId = "mint" | "rosa" | "blau" | "gelb" | "lila";
export function ThemeProvider(props: { children: React.ReactNode }): JSX.Element;
export function useTheme(): {
  theme: ThemeMode; setTheme(m: ThemeMode): void;
  resolvedTheme: "light" | "dark";
  accent: AccentId; setAccent(a: AccentId): void;
};
```

- Setzt auf `<html>`: Klasse `dark` + Attribut `data-color-preset="<accent>"`.
- Systemwechsel live via `matchMedia("(prefers-color-scheme: dark)")`.
- Persistenz: `localStorage["cactus.theme.v3"]`, `localStorage["cactus.accent.v3"]`.
- **Overlay-Routen bleiben immer dunkel** (Gateway-Seiten haben eigenes Theme, nie App-Chrome).

### 4.3 UI-Primitive — `src/components/ui/*` (Design-System-Modul)

shadcn-Stil, Radix-basiert, benannte Exporte. Jede Datei existiert mit genau diesen Exports:

| Datei | Exporte |
|---|---|
| `button.tsx` | `Button`, `buttonVariants` |
| `card.tsx` | `Card`, `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter` |
| `input.tsx` | `Input` |
| `textarea.tsx` | `Textarea` |
| `label.tsx` | `Label` |
| `field.tsx` | `Field`, `FieldLabel`, `FieldHint`, `FieldError` |
| `select.tsx` | `Select`, `SelectTrigger`, `SelectValue`, `SelectContent`, `SelectItem`, `SelectGroup`, `SelectLabel` |
| `dropdown-menu.tsx` | `DropdownMenu`, `DropdownMenuTrigger`, `DropdownMenuContent`, `DropdownMenuItem`, `DropdownMenuSeparator`, `DropdownMenuLabel` |
| `dialog.tsx` | `Dialog`, `DialogTitle`, `DialogTrigger`, `DialogContent`, `DialogHeader`, `DialogDescription`, `DialogFooter` |
| `tooltip.tsx` | `TooltipProvider`, `Tooltip`, `TooltipTrigger`, `TooltipContent` |
| `switch.tsx` | `Switch` |
| `checkbox.tsx` | `Checkbox` |
| `tabs.tsx` | `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent` |
| `badge.tsx` | `Badge`, `StatusBadge` |
| `separator.tsx` | `Separator` |
| `skeleton.tsx` | `Skeleton` |
| `alert.tsx` | `Alert`, `AlertTitle`, `AlertDescription` |
| `empty-state.tsx` | `EmptyState` |
| `spinner.tsx` | `Spinner` |
| `progress.tsx` | `Progress` |
| `scroll-area.tsx` | `ScrollArea` |
| `breadcrumb.tsx` | `Breadcrumb`, `BreadcrumbItem`, `BreadcrumbLink`, `BreadcrumbSeparator`, `BreadcrumbPage` |
| `toast.ts` | Re-Export `toast` (sonner) + `toastPersisted(key, fn, msgs)` — Erfolgstoast **erst nach** bestätigter Persistenz |

**Button-API (verbindlich, §08):**

```ts
type ButtonProps = React.ComponentProps<"button"> & {
  variant?: "default" | "secondary" | "outline" | "ghost" | "destructive";
  size?: "sm" | "default" | "lg" | "icon";
  /** Label bleibt sichtbar, Spinner + aria-busy, sofortige Doppelausführungssperre. */
  busy?: boolean;
  asChild?: boolean; // Radix Slot
};
```

- `StatusBadge`: `status: "neutral" | "info" | "success" | "warning" | "danger" | "checking"` —
  **immer Icon + Text**, Status nie ausschließlich über Farbe (§08).
- `EmptyState`: `{ icon?, title, description, action? }` — erklärt Ursache + nächste Aktion.
- `cn()` aus `@/lib/utils` (clsx + tailwind-merge; falls twMerge nicht installiert, genügt clsx-artige
  eigene Implementierung ohne neue Dependency — Entscheidung im Code dokumentieren).

### 4.4 Zustand-Stores — `src/stores/*` (Shell-Modul)

Zustand 5, Dateinamen `use<Name>Store.ts` → Export `use<Name>Store`. Typen aus `@cactus/contracts`.

| Store | Kern-State (Minimum) |
|---|---|
| `useSettingsStore` | `settings: AppSettings \| null`, `loading`, `error`, `saveError`, `isDirty`, `draft`; `load()`, `update(patch)`, `save(): Promise<boolean>`, `resetDraft()` |
| `useConnectionStore` | `twitch: { chat, events, api }`, `youtube: { chat }`, `obs`, `deck` — je Feld `ProviderConnection { state: ConnectionState; detail?: string; checkedAt?: string }`; Setter `setTwitch(part, state, detail?)` etc. |
| `useUiStore` | `sidebarCollapsed`, `streamerMode`, `toggleSidebar()`, `toggleStreamerMode()` |
| `useCommandsStore` | `items: Command[]`, `loading`, `error`; `load()`, `create()`, `update()`, `remove()`, `importCommands()`, `exportCommands()` |
| `useChatStore` | `messages: NormalizedChatMessage[]` (Ringpuffer max 500), `push()`, `clear()`, `pause` |
| `useSoundsStore` | `items: Sound[]`, `rewardMappings: RewardMapping[]`, CRUD |
| `useTtsStore` | `queue: TtsJob[]`, `settings: TtsSettings \| null`, `activeJobId`; `enqueue()`, `cancel(jobId)`, `loadSettings()`, `saveSettings()` |
| `useCommunityStore` | `giveaways`, `polls`, `predictions`, `loyalty`, `recap` + Lade-/Fehlerzustände je Bereich |
| `useOverlayStore` | `gateway: GatewayInfo \| null`, `pairings: OverlayPairing[]`, `refresh()` |
| `useSongRequestStore` | `queue: SongRequest[]`, `current: SongRequest \| null`, `playerMounted: boolean`, `play()`, `pause()`, `skip()`, `enqueue()` |

**Async-Regeln (§06, verbindlich für alle Actions):**
1. Lesefehler **nie** als leeren Bestand speichern (`error` setzen, alte Daten behalten).
2. Save-Fehler → Draft bleibt erhalten; Erfolgsmeldung erst nach Persistenzbestätigung.
3. In-flight-Ergebnisse dürfen neuere Verbindungen/Entwürfe nicht überschreiben
   (Request-Generation-Token je Store-Action verwenden, z. B. `src/lib/async-action.ts` — Shell-Modul).

### 4.5 Verbindungszustände — `@cactus/contracts`

```ts
export type ConnectionState =
  | "not-configured" | "checking" | "connected"
  | "degraded" | "reconnecting" | "error" | "disconnected";
```

Sidebar zeigt `not-configured`, `checking`, `connected`, `degraded` **visuell unterscheidbar**
(Icon + Text + Farbe) — kein Sammel-Grünpunkt (§07). „Token gespeichert" ≠ „verbunden".

### 4.6 IPC-Katalog (TS ⇄ Rust)

Transport: `invoke` aus `@tauri-apps/api/core`, gewrappt in `src/services/ipc.ts`:

```ts
// src/services/ipc.ts (Services-Platform-Modul)
export async function ipc<T>(cmd: IpcCommandName, args?: Record<string, unknown>): Promise<T>;
// wirft IpcError (aus @cactus/contracts) mit kind/message/retryable
```

**Fehlerkontrakt:** Alle Rust-Commands liefern `Result<T, IpcError>`.

```ts
// @cactus/contracts (src/ipc.ts)
export interface IpcError {
  kind: "validation" | "not-found" | "locked" | "auth" | "io" | "provider" | "timeout" | "unknown";
  message: string;      // nutzerverständlich, DE/EN-Fähigkeit via Key oder Klartext EN+DE
  retryable: boolean;
}
```

Rust-Spiegel: `src-tauri/src/error.rs` → `pub struct IpcError { kind, message, retryable }`
(serde-serialisierbar, `#[serde(rename_all = "camelCase")]`).

**Command-Katalog (Namen + Rust-Pfade verbindlich):**

| invoke-Name | Rust-Pfad | Signatur (Payload → Result) |
|---|---|---|
| `app_version` | `crate::app::commands::app_version` | `() → AppVersionInfo { version, tauri, commit? }` |
| `app_paths` | `crate::app::commands::app_paths` | `(kind: "config"\|"media"\|"backup"\|"log") → string` (absoluter Pfad) |
| `app_hide` | `crate::app::commands::app_hide` | `() → ()` — blendet das Hauptfenster aus; Gateway, Provider-Verbindungen, TTS-Queue und Timer laufen weiter (Welle 12) |
| `app_quit` | `crate::app::commands::app_quit` | `() → ()` — beendet die App absichtlich; einzige Route vom Fenster-Schließen zum Prozess-Ende (Welle 12) |
| `app_close_ack` | `crate::app::commands::app_close_ack` | `() → ()` — Renderer hat die Schließ-Anfrage übernommen (Dialog offen), offener Rust-Fallback ist damit entwertet (Welle 12) |
| `app_factory_reset` | `crate::app::factory_reset::app_factory_reset` | `() → ()` — bestätigt im Hauptfenster, markiert den Werksreset und startet die App neu. Der nächste Prozess bereinigt die App-Verzeichnisse vor SQLite und WebView. |
| `db_transaction` | `crate::dbtx::db_transaction` | `(statements: TxStatement[]) → TxResult[]` — atomar auf EINER Verbindung (`pool.begin()` auf dem plugin-sql-Pool); `TxStatement { sql, binds?, expectRowsAffected? }`, Rollback bei Fehler ODER bei abweichender `rowsAffected` (seit 11.11.2026, erweitert den Katalog von 22 auf 23; plugin-sql selbst bietet keine Transaktions-API) |
| `security_status` | `crate::security::commands::security_status` | `() → SecurityStatus { enabled, locked, createdAt? }` |
| `security_enable` | `crate::security::commands::security_enable` | `(password) → SecurityStatus` |
| `security_disable` | `crate::security::commands::security_disable` | `(password) → SecurityStatus` |
| `security_unlock` | `crate::security::commands::security_unlock` | `(password) → SecurityStatus` |
| `security_lock` | `crate::security::commands::security_lock` | `() → SecurityStatus` |
| `security_change_password` | `crate::security::commands::security_change_password` | `(currentPassword, newPassword) → ()` |
| `security_encrypt_secret` | `crate::security::commands::security_encrypt_secret` | `(key, plaintext) → EncryptedSecret { key, ciphertext, nonce, salt, version, updatedAt }` |
| `security_decrypt_secret` | `crate::security::commands::security_decrypt_secret` | `(key) → string \| null` |
| `security_list_secret_keys` | `crate::security::commands::security_list_secret_keys` | `() → string[]` (nur registrierte Keys) |
| `backup_create` | `crate::backup::commands::backup_create` | `(options: { includeSecrets, password? }) → BackupInfo { path, createdAt, sha256, sizeBytes, version }` |
| `backup_list` | `crate::backup::commands::backup_list` | `() → BackupInfo[]` |
| `backup_restore` | `crate::backup::commands::backup_restore` | `({ path, password?, policy: "preserve"\|"replace" }) → RestoreReport { restored[], skipped[], failed[] }` |
| `backup_verify` | `crate::backup::commands::backup_verify` | `(path) → { ok, sha256, errors[] }` |
| `backup_delete` | `crate::backup::commands::backup_delete` | `(path) → void` — löscht EINE Sicherung (`cactus-backup-*.json`, direkt im Backup-Ordner, keine Symlinks nach außen); nur für die Rotation der automatischen Wochen-Backups |
| `tts_list_engines` | `crate::local_tts::commands::tts_list_engines` | `() → TtsEngineInfo[] { id: "espeak-ng"\|"espeak", available, path?, version? }` |
| `tts_list_voices` | `crate::local_tts::commands::tts_list_voices` | `() → LocalTtsVoiceInfo[] { id, name, language }` (erkannte Stimmen aus `espeak-ng --voices`) |
| `tts_synthesize` | `crate::local_tts::commands::tts_synthesize` | `({ text, voice?, rate?, pitch?, volume? }) → LocalTtsResult { jobId, wavBase64, durationMs? }` |
| `tts_cancel` | `crate::local_tts::commands::tts_cancel` | `(jobId) → ()` |
| `sound_import` | `crate::soundboard::sound_import` | `(path, overlayVideo?, overlayMedia?) → string` mit dem absoluten Pfad der kopierten Datei im App-Medienverzeichnis; `overlayVideo` verlangt WebM bis 32 MiB, `overlayMedia` begrenzt Sound und Bild für OBS auf 32 MiB |
| `youtube_authorize` | `crate::youtube_oauth::youtube_authorize` | `({ requestId, clientId }) → { access_token, refresh_token }`. Öffnet den Systembrowser und tauscht den Code über Desktop-OAuth mit PKCE |
| `youtube_cancel_authorization` | `crate::youtube_oauth::youtube_cancel_authorization` | `(requestId) → ()` beendet die zugehörige laufende Anmeldung |
| `gateway_info` | `crate::overlay_gateway::commands::gateway_info` | `() → GatewayInfo { instanceId, running, port?, baseUrl?, startedAt? }` |
| `gateway_start` | `crate::overlay_gateway::commands::gateway_start` | `() → GatewayInfo` |
| `gateway_stop` | `crate::overlay_gateway::commands::gateway_stop` | `() → GatewayInfo` |
| `gateway_pair` | `crate::overlay_gateway::commands::gateway_pair` | `(route: OverlayRoute) → OverlayPairing { instanceId, overlayId, route, token, url }` |
| `gateway_unpair` | `crate::overlay_gateway::commands::gateway_unpair` | `(overlayId) → OverlayUnpairResult { overlayId, route, removedTokens }` (Rust-Spiegel: `OverlayUnpairDto`) — entwertet den/die Token des Overlays **serverseitig**; `not-paired`, wenn nichts gilt. Pairings leben nur im Prozess, ein App-Neustart leert sie. `gateway_pair` rotiert vorher den Token derselben Route, damit „Neu koppeln" keine gültige Leiche hinterlässt (Welle 14) |
| `deck_pairing_start` | `crate::overlay_gateway::deck::deck_pairing_start` | `() → { code, expiresAtMs }` — einmalig, 5 Minuten, 5 Fehlversuche |
| `deck_status` | `crate::overlay_gateway::deck::deck_status` | `() → { paired, connected }` — Token + Heartbeat |
| `deck_unpair` | `crate::overlay_gateway::deck::deck_unpair` | `() → void` — Token widerrufen |
| `deck_action_result` | `crate::overlay_gateway::deck::deck_action_result` | `(requestId, result?, error?) → void` — App-Aktion bestätigen |
| `device_keylight_request` | `crate::devices::device_keylight_request` | `({ host, port, path, method, scheme?, body? }) → Value` — SSRF-geschützter LAN-HTTP-Proxy auf `/elgato/lights` (GET/PUT); nur private IPv4/ULA/Loopback, `localhost` und `.local` inkl. DNS-Pinning ohne Redirects |
| `device_ulanzi_request` | `crate::devices::device_ulanzi_request` | `({ host, port, path, method, scheme?, body? }) → Value` — SSRF-geschützter LAN-HTTP-Proxy auf `/api/stats` (GET) und `/api/notify` (POST) |

- **Katalogzähler: 40 Commands** (seit 16.11.2026 inkl. `twitch_chat_window_open`). Maßstab ist `IPC_COMMANDS` in
  `packages/contracts/src/ipc.ts`. Bei Änderungen auch `generate_handler![]`
  in `src-tauri/src/lib.rs` und die Tabelle abgleichen.

### 4.7 Rust-Modulgrenzen

- `lib.rs` (Rust-Foundation) deklariert `mod app; mod backup; mod db; mod dbtx; mod devices;
  mod error; mod local_tts; mod overlay_gateway; mod security; mod soundboard; mod state;
  mod youtube_oauth;` und registriert **alle** Commands aus 4.6 in
  `generate_handler![]`. Die Module `security`, `backup`, `local_tts`, `overlay_gateway` werden
  von anderen Modulen als **Verzeichnis-Module** (`src/security/mod.rs` + `commands.rs` …)
  implementiert; die öffentlichen Command-Pfade aus 4.6 sind verbindlich.
- `overlay_gateway` wird in `setup()` via `crate::overlay_gateway::start_managed(app.handle())`
  gestartet (Portrange ab **18455**, tatsächlicher Port via `gateway_info`).
- **Cargo.toml muss alle Dependencies aller Rust-Module enthalten** (Rust-Foundation schreibt
  sie vollständig — Liste in §4.7.1), da die Modul-Agenten Cargo.toml nicht editieren dürfen.

#### 4.7.1 Verbindliche Cargo-Dependencies (Rust-Foundation)

`tauri` (2, features: `["tray-icon"]` — **seit Welle 12 ja**, zuvor „tray-icon? nein";
die Feature-Liste ist heute exakt diese eine, gemessen an `src-tauri/Cargo.toml`),
Plugins: `tauri-plugin-sql` (sqlite),
`tauri-plugin-fs`, `tauri-plugin-dialog`, `tauri-plugin-opener`, `tauri-plugin-autostart`,
`tauri-plugin-notification`, `tauri-plugin-process`, `tauri-plugin-single-instance`,
`tauri-plugin-log`; `tokio` (full), `axum` (0.8), `tower-http` (cors), `sqlx` (sqlite,
runtime-tokio, migrate), `serde`, `serde_json`, `thiserror`, `reqwest` (rustls-tls, json),
`aes-gcm` (0.10), `argon2` (0.5), `sha2`, `zeroize`, `base64` (0.22), `rand`, `uuid` (v4),
`chrono` (serde), `hex`, `subtle`, `include_dir`, `rodio`, `tracing`.
Edition 2021. Genaue Versionen: Best-Effort, beim ersten `cargo check` verifizieren.

**Umkehr zu `tray-icon` (Welle 12, 11.11.2026):** „tray-icon? nein" stützte sich
darauf, dass der Tray zunächst nur als Paket-Anforderung vorkam, nie als
Verhalten. Umgekehrt wurde die Entscheidung aus Produktlogik getroffen: ohne Tray kann der Streamer das Fenster nicht ausblenden, ohne
Gateway, TTS-Queue, Twitch-/YouTube-Verbindungen und Song-Queue-Timer zu beenden
(alles im selben Prozess). Linux-Bedingung: `tray-icon` 0.25.1
(`src-tauri/Cargo.lock`) bindet `libappindicator`, also Ayatana-AppIndicator —
`libayatana-appindicator3-dev` ist Pflicht.
Ohne verfügbaren Tray meldet
`app://close-requested` `trayAvailable: false` und „ausblenden" entfällt (§4.6).

#### 4.7.2 Security-Krypto (Rust-Security-Modul, §10)

- **Argon2id** zur Schlüsselableitung (kein Verschlüsselungsverfahren!), **AES-256-GCM** für
  registrierte Secrets. Parameter DOKUMENTIEREN (Vorschlag OWASP: m=64MiB, t=3, p=1 — final
  in `docs/SECURITY.md` begründen). Salt zufällig je Ableitung, Nonce zufällig je Verschlüsselung,
  beides wird mit dem Ciphertext gespeichert (`EncryptedSecret`). `zeroize` für Schlüsselmaterial.
- Verschlüsselung gilt **nur bei aktivierter App-Sicherheit** — nie behaupten, alles sei ab
  Erststart verschlüsselt. Keine Klartext-Tokens in Logs.
- **Registrierte Secret-Keys:** kanonische Liste `SECRET_KEYS` in `@cactus/contracts`
  (`src/security.ts`). Rust spiegelt dieselbe Liste (`security/registry.rs`) — Parität ist
  Abnahmekriterium. Altbestand: TTS-Credentials können in einem Settings-Blob liegen →
  Migration muss diesen erfassen (Migrations-Case im Rust-Security-Modul).

### 4.8 Overlay-Routen — `@cactus/contracts` (`src/overlays.ts`)

```ts
export const OVERLAY_ROUTES = [
  "song-queue", "alerts", "community", "channel-points", "session-recap",
  "shoutout", "raid-outgoing", "commercial-break", "stream-info", "clip-replay",
  "subathon", "goals", "poll-prediction", "fusion-chat", "audio",
  "audio-visualizer", "emote-gigantify", "kofi",
] as const;
export type OverlayRoute = (typeof OVERLAY_ROUTES)[number];
// zusätzlich existiert "/remote" (kein OverlayRoute, eigene Gateway-Seite)
```

Gateway bedient `GET /overlay/<route>` (eingebettete Assets), `GET /api/state/<route>`,
`POST /api/control/<route>` (Token + Capability-Check je Route). Overlays: **immer dunkel**,
transparente Flächen, Polling + Reconnect mit Backoff, Nutzertexte ausschließlich via
`textContent` (nie `innerHTML`). Origin-/Pairing-/Token-Prüfung je Route; CORS allein ist
keine Authentifizierung; keine App-Secrets in Overlay-URLs (Pairing-Token sind
capability-gebundene Zufalls-IDs, als solche dokumentiert).

### 4.9 Services & Hooks (Dateikarten)

**Services-Platform:** `src/services/ipc.ts`; `src/services/database/{client.ts, index.ts,
repositories/{settings,commands,sounds,rewards,events,songrequests,community,loyalty,dashboard}.ts}`;
`src/services/twitch/{auth.ts, chat.ts, api.ts, eventsub.ts, normalize.ts, connection.ts, types.ts}`;
`src/services/youtube/{auth.ts, chat.ts, normalize.ts}`;
`src/services/obs/{obsWebSocket.ts, client.ts, audio-source.ts}`;
`src/hooks/{use-twitch.ts, use-youtube.ts, use-obs.ts, use-database.ts}`.

**Services-Features:** `src/services/tts/{index.ts, queue.ts, routing.ts,
providers/{system.ts, elevenlabs.ts, polly.ts, piper.ts, local.ts}}`;
`src/services/{soundboard,songrequests}/index.ts`;
`src/services/community/{giveaways,polls,predictions,loyalty,recap}.ts`;
`src/services/gateway/index.ts`; `src/services/security/index.ts` (+ `secret-keys.ts` Re-Export);
`src/services/backup/index.ts`;
`src/services/devices/{index.ts,stream-deck.ts,opendeck.ts,streamdock.ts,ulanzi.ts,keylight.ts}`;
`src/services/discord/index.ts`; `src/services/kofi/index.ts`;
`src/services/cloud/{sync.ts, relay.ts}`;
`src/hooks/**` (alle übrigen, u. a. `use-tts.ts`, `use-commands.ts`, `use-sounds.ts`,
`use-community.ts`, `use-overlays.ts`, `use-settings.ts`, `use-unsaved-changes.ts`,
`use-autosave.ts`).

Wichtige Semantiken:
- **Twitch:** getrennte Zustände `configured / checking / chat connected / events connected`;
  Reconnect mit begrenztem Backoff; Stop bei endgültigem Auth-Fehler; Guard gegen verspätete
  Ergebnisse alter Sitzungen (Session-Generation); Dedupe über `messageId`.
- **YouTube:** Anzeige im gemeinsamen Chat, aber **getrennt** von Twitch-Befehls-/Loyalitäts-/
  Bits-/Kanalpunktepfaden. Providerquota, fehlender Livestream, abgelaufene Auth, leere
  Chat-IDs sind echte Produktzustände (eigene Fehler-/Leerzustände).
- **OBS:** WebSocket v5 (Hello/Identify/Identified, Passwort-Auth korrekt hashen),
  „Verbunden" erst nach Protokollerfolg; Browser-Audioquelle **„Cactus"** erstellen/aktualisieren
  als klar begrenzte Aktion; keine Szenen-/Streaming-Zustandsnebenwirkungen.
- **TTS-Routing — drei getrennte Wege (§14):** (1) lokale Vorschau „Vorlesen testen",
  (2) Stream-/Recording-Ausgabe über OBS-Browser-Audioquelle, (3) Monitoring (unabhängig).
  Queue-Zustände: `queued | speaking | done | aborted | failed`. Keine simulierte Sprechdauer;
  echte `ended`/Fehler-Ereignisse. Linux: natives Rust `tts_synthesize` (eSpeak NG, Text via
  stdin, **nie** Shell-Kommando-Zusammensetzung; RIFF/data-Längen korrigieren; Input-Limits,
  Timeout, Abbruch, Job-IDs; Base64-Größe begrenzen).
- **Cloud/Relay (§18):** Sync-Bridge-Token mit Scopes `sync:read|sync:write|relay:read|relay:write`;
  fremde Tenant-ID nie nur wegen Browser-Mitschrift akzeptieren; HTTPS Standard, Loopback darf
  lokal unverschlüsselt (als Ausnahme ausgewiesen); leerer Relay-Poll ≠ Fehler ≠ keine Antwort
  (drei Zustände unterscheiden); nach URL-/Auth-Wechsel alte Polls verwerfen.

## 5. Design-Regeln (Kurzfassung §08/§09 — Briefing ist maßgeblich)

- Tailwind CSS 4 (CSS-first, `@import "tailwindcss"` + `@theme inline`), **OKLCH**-Tokens.
- Basiswerte Light: `--background: oklch(0.93 0.018 82)`, `--foreground: oklch(0.27 0.028 55)`,
  `--card: oklch(0.958 0.014 78)`, `--popover: oklch(0.965 0.014 78)`, `--field: oklch(0.975 0.012 80)`,
  `--muted-foreground: oklch(0.40 0.035 55)`; Dark: `--background: oklch(0.18 0.02 260)`,
  `--foreground: oklch(0.93 0.01 240)`, `--card/popover: oklch(0.22 0.03 260)`,
  `--muted-foreground: oklch(0.76 0.02 240)`. `color-scheme` je Modus setzen;
  `select option { background-color: var(--popover); color: var(--popover-foreground); }`
  (Dropdown-Bug nie wieder einbauen).
- Fünf Akzentpresets (dark, Primary OKLCH L/C/H): mint `(0.51 0.19 160)`, rosa `(0.54 0.19 340)`,
  blau `(0.51 0.19 240)`, gelb `(0.52 0.19 85)`, lila `(0.53 0.19 280)`; helle Presets separat
  (gleiche C/H, höheres L, so dass Kontrast auf hellem Grund passt).
- Zusätzlich komplette Token-Familien: foreground-/primary-foreground-, secondary-, muted-,
  border-, input-, ring-, destructive-, sidebar-, chart-, glass-Tokens; semantische
  success-/warning-Tokens (OPTION C übernommen).
- Spacing-Stufen: 4/8/12/16/24/32/48 px. Basisradius `0.625rem`, wenige abgeleitete Stufen.
- Schrift: **Geist** (Variable) + **Geist Mono** (technische Kennungen) via `geist`-Paket,
  Fallback-Systemstack. Metadaten ≥ 12px, kleine Bedientexte ≥ 14px. Feste Textrollen
  (page-title, card-title, body, label, caption, meta).
- Reduced Motion respektieren; Fokus sichtbar; lange IDs/URLs umbrechen (Layout nie sprengen);
  eine dominante Hauptaktion pro Region; Gefahr = destructive + Bestätigung/Undo.

## 6. Daten & Fehler (Kurzfassung §06/§10)

- SQLite (Desktop) via plugin-sql; Settings-Schlüssel **zentral registrieren**
  (`SETTINGS_KEYS` in contracts); Fachservices statt SQL in Komponenten.
  **Settings-Registry (Briefing §10) — Zugang zur Fensterpolitik:** `app.closeBehavior`
  ist seit Welle 12 der erste Key der Domäne `app`, Werte `ask | tray | quit`,
  Default `ask` (`DEFAULT_CLOSE_BEHAVIOR`, Type-Guard `isCloseBehavior` in
  `packages/contracts/src/settings.ts`). Gelesen und entschieden wird im
  Renderer (§4.6), nicht in Rust; `tray` und `quit` sind nur Erinnerungen an
  eine bewusste Entscheidung — bei ungespeicherten Änderungen wird trotzdem
  nachgefragt (Briefing md:176). Neue Keys immer in `SETTINGS_KEYS` registrieren,
  nie als Rohstring in die settings-Tabelle schreiben.
  **Vollständigkeit:** die Liste selbst (19 Domänen, 61 Schlüssel — nachgezählt
  15.11.2026) lebt ausschließlich in `SETTINGS_KEYS`; dieses
  Dokument wiederholt sie bewusst nicht, denn eine zweite Liste wäre der
  zweite Ort, der veraltet. Wer sie braucht, liest die Registry oder zählt sie
  aus — beides ist eine Zeile Arbeit und kann nicht falsch werden.
- Migrationen (`001_initial.sql`, `002_maintenance_and_indexes.sql` in
  `src-tauri/src/db.rs::migrations()`) versioniert/wiederholbar, erhalten
  Benutzerprofile; vor destruktiven Schritten Backup-Pfad
  (backup_create/restore mit `preserve|replace`-Policy + Tests). Bestehende
  Migrationen werden nie editiert.
- Kein Demo-Erfolg: keine erfundenen Verbindungen/Zahlen/Saves in Produktivansichten;
  Fixtures nur in Tests.
- Jede wiederholbare Aktion: Retry-/Idempotenzstrategie festlegen (z. B. Teilerfolg behält ID).

## 7. Tests

- `packages/core`: Vitest-Unit-Tests ko-lokal (`*.test.ts`) — Pflicht (reine Regeln sind die
  am besten testbare Schicht): Rollenmatrix inkl. dokumentierter VIP≡Subscriber-Gleichgewichtung,
  Cooldowns, Timer (Uhrzeitränder, Neustart, deaktiviert, gleichzeitig, Retry ohne Doppelzähler),
  Moderationsregeln, TTS-Filter, Template-Variablen.
- UI-/Service-Tests: wo ohne Laufzeit sinnvoll als mitgelieferte Spezifikation; Status ehrlich
  melden (Session ohne Bash → nichts ausgeführt).

## 8. Status-Matrix (Ehrlichkeitsregeln, §01/§20)

Jedes Modul meldet im Abschlussbericht: `implementiert` (Code geschrieben) / `automatisch geprüft`
(in dieser Session gelaufen — seit 11.11.2026 wieder möglich und die
selbstverständliche Mindeststufe) / `nativ geprüft` / `manuell bestätigt`.
Keine erfundenen Testergebnisse. Bekannte Grenzen (Windows/macOS-Handtests zurückgestellt,
Live-Provider nicht abgenommen) übernehmen.
