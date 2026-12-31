# Sicherheit — CactusStreamBot V3

> **Stand 24.11.2026.** Vault, Migrationen 001–007, LAN-SSRF-Proxy, Handy-Fernsteuerung,
> signierte Update-Prüfung, Creator-Launcher und Restore sind mit automatisierten
> Regressionstests (1.576 Vitest- und 188 Rust-Tests) geprüft. Die Live-Abnahme mit dem
> echten Twitch-Hauptkanal sowie physischer Hardware (Stream Deck / Key Light / Ulanzi) steht aus.
> [Generalprobe-Checkliste](GENERALPROBE_CHECKLISTE.md)

## 1. Secrets

- **Registry** `SECRET_KEYS` in `packages/contracts/src/security.ts` ist die
  einzige Wahrheit; Rust (`security/registry.rs`) spiegelt sie inkl.
  Paritäts-Test, der die TS-Datei per `include_str!` parst. Unregistrierte
  Keys werden abgelehnt (`unregistered-secret-key`).
- **App-Sicherheit AUS (v0):** Secrets liegen als Base64-Bundle — faktisch
  UNVERSCHLÜSSELT. Die UI sagt das ehrlich („Secrets werden unverschlüsselt
  gespeichert") — keine Scheinverschlüsselung.
- **Klartext-Modus nur bewusst (Audit 04):** Der Einrichtungsassistent lässt den Sicherheits-Schritt ohne App-Passwort
  nur nach einer ausdrücklichen Bestätigung aus („Ich verstehe, dass meine Zugangsdaten unverschlüsselt auf diesem
  Rechner gespeichert werden“). Sie steht in `security.plaintextAcknowledged`. Wer sie nicht gegeben hat und später
  Zugangsdaten speichert, sieht in den Einstellungen (Konten, OBS) denselben Hinweis mit dem Knopf „Verstanden“. Die
  Bestätigung ändert nichts an der Speicherung; sie hält nur fest, dass der Klartext-Modus bewusst gewählt wurde.
  Aus ungeprüften Sicherungen wird sie nicht übernommen (`security.*` bleibt lokal, §5).
- **App-Sicherheit AN (v1):** Master-Key = Argon2id(Passwort, Verifier-Salt,
  m=64MiB/t=3/p=1, OWASP); Master-Key lebt NUR im Speicher (zeroize).
  Pro Secret: eigener Argon2id-abgeleiteter Schlüssel (16B-Salt) →
  AES-256-GCM; salt/nonce je Secret persistiert. `enable` rüstet v0→v1 hoch,
  `disable(password)` stuft ab, `change_password` verschlüsselt transaktional
  neu. Ein gemeinsamer Vault-Guard koordiniert Schlüsselwechsel, Secret-Zugriffe
  und Backup-Secret-Import. Nach dem Entsperren werden v0-Altzeilen in einem
  geschützten Profil auf v1 umgestellt. Vault-Rate-Limit von 5 Versuchen
  pro 30 Sekunden (`rate-limited`).
- **Legacy-TTS-Migration** (V2-Pfade im „tts.settings"-Blob + eigene Zeilen):
  erst ALLES verschlüsseln, dann löschen; unregistrierte Legacy-Zeilen via
  direktem DELETE (Registry-Schutz des Schreibpfads bleibt intakt).
- **Niemals in Fehlern/Logs/URLs:** Access-/Refresh-Tokens (Twitch/YouTube),
  Discord-Webhook-URL (enthält selbst ein Token), cloud.bridgeToken,
  ElevenLabs-/Polly-/Piper-Credentials. Fehlermeldungen nennen Status/Ursache,
  nie Material (§10).

- **Portable Version (Windows):** Datenbank, Zugänge, Sicherungen, Protokolle und WebView-Speicher liegen im
  Unterordner `data` neben der Programmdatei statt im Benutzerprofil. Wer den Ordner lesen oder kopieren kann, hat
  auch die Zugänge: Ohne App-Passwort sind sie nur Base64. Unter Windows setzt die App keine eigenen Dateirechte.

## 2. Provider-Auth

- **Twitch** verwendet standardmäßig den Device-Code-Flow (optional unterstützt
  die Konto-Karte einen manuellen Token-Import z. B. über `twitchtokengenerator.com`;
  Client-ID und Nutzerkonto werden dabei über `oauth2/validate` / Helix ermittelt).
  Die Herkunft wird beim Import ausdrücklich gewählt und an die geprüfte Client-ID
  gebunden (`twitch.tokenClientId`). Ein Refresh-Token geht nur dann an den
  Generator-Dienst, wenn es für dessen App (`TOKEN_GENERATOR_CLIENT_ID`) ausgestellt
  ist; Altbestände mit anderer oder unbekannter Client-ID verlangen einen neuen Import.
  Die App validiert den User-Token vor dem Start und stündlich, prüft Client-ID und
  Token-Inhaber und versucht bei ungültigem Token einmal den Refresh (bei Fehlen eines
  Refresh-Tokens wird dies in der UI ehrlich ausgewiesen). Scheitert ein Refresh
  dauerhaft, werden IRC und EventSub beendet. Abmelden löscht die lokalen Tokens.
  Die Erstanmeldung fordert nur die **Basisrechte** an (acht Scopes, `BASE_TWITCH_SCOPES`): Chat (`chat:read`,
  `chat:edit`), Kanalpunkte (`channel:read:redemptions`) und die reinen Lese-Rechte der Basis-Ereignisse
  (Abos, Bits, Follower, Hype Train, Werbung). **Verwaltungsrechte kommen je Funktion dazu** (Gruppen in
  `FEATURE_SCOPES`): Moderation samt AutoMod, Entbann-Anfragen, Shield-Mode und Shoutouts, offizielle Umfragen und
  Vorhersagen, Clips, Titel und Kategorie, Raids sowie die Slash-Befehle (Rollen, Werbung, Verwarnen, Beobachten,
  Chatfarbe, Flüstern, Blockieren, Senden mit Anheften). Alle Gruppen zusammen ergeben höchstens **34 zweckgebundene
  Scopes**; jeder ist mit dem konkreten API-/EventSub-Verbraucher belegt. Bewusst **nicht** abonniert ist
  `channel.moderate` v2 (würde über 10 weitere Mod-Scopes ohne aktiven Verbraucher erzwingen).
  Freigeschaltet wird unter Einstellungen → Konten → „Weitere Twitch-Rechte“ (Audit 07):
  Die App meldet per Device-Flow neu an und fordert dabei die Basis, die gewählten Funktionen **und die bisher
  erteilten Rechte desselben Kontos** (gleiche App wie beim Token, gleicher Kanal) an, damit bestehende Funktionen nicht
  ausfallen. „Auf Basisrechte zurücksetzen“ meldet ausdrücklich nur mit der Basis an. Ein importiertes Generator-Token
  trägt die Rechte, die beim Erzeugen gewählt wurden; dafür zeigt das Feld nur den Stand und verweist auf den Generator
  (neues Token mit den gewünschten Rechten erzeugen und importieren), denn die App der Generator-Seite ist vertraulich
  und ihre Tokens erneuert nur der Dienst. Die Anmeldung mit Gerätecode ersetzt ein importiertes Token. EventSub legt nur die Abos an,
  deren Recht das gespeicherte Token trägt (je Abo-Typ das Lese- oder das Verwaltungsrecht). Ein bewusst nicht
  freigegebenes Recht gilt nicht als Fehler und setzt die Verbindung nicht auf `degraded`; fehlt die gespeicherte
  Liste (Altbestand), werden wie bisher alle Abos versucht und Fehlschläge einzeln als `degraded` gemeldet.
  Bestehende Tokens mit allen Rechten bleiben gültig und werden erst durch das Zurücksetzen verkleinert.
  **Restrisiko:** Wer eine Funktion freischaltet, gibt dem Token deren Verwaltungsrechte; ein verlorenes Token kann
  dann genau diese nutzen, nicht mehr. Verbindungen lassen sich zusätzlich bei Twitch unter „Verbindungen“ widerrufen.
  [Twitch-Tokenvalidierung](https://dev.twitch.tv/docs/authentication/validate-tokens/)
- **YouTube** verwendet Desktop-OAuth mit `youtube.readonly`, PKCE S256 und
  einem kurzlebigen IPv4-Loopback-Callback im Systembrowser. Die Sitzung prüft
  den OAuth-State und akzeptiert genau eine gültige Antwort. Nach Abbruch,
  Ablehnung oder Zeitablauf endet der lokale Listener. Die Tokens werden über
  die registrierten Vault-Keys gespeichert. [Google Desktop-OAuth](https://developers.google.com/identity/protocols/oauth2/native-app)
- **Vault-Entsperren** meldet die wieder verfügbaren Credentials an die
  Provider-Laufzeit. Manuell beendete Verbindungen bleiben getrennt.
- **Chat-Rollen** stammen aus Provider-Badges/-Tags, NIE aus Nutzertext.
  YouTube-Nachrichten lösen keine Twitch-Befehls-/Loyalitäts-/Bits-Pfade aus
  (`isCommandEligible`).

## 3. Overlay-Gateway (lokal)

- Nur 127.0.0.1, Port-Range ab 18455. Pairing-Tokens = zufällige Capability-
  IDs (keine Provider-Secrets), gespeichert NUR als sha256-hex; Limit 500.
- Statische Capability-Matrix pro Route; Remote-Token gilt routenübergreifend,
  aber IMMER nur als Schnittmenge mit der Ziel-Matrix (keine Rechteausweitung).
- Origin-Check auf control-POST (nur eigener Origin); CORS-Layer ohne
  Wildcards (Methoden GET/POST/OPTIONS; Header Content-Type, X-Cactus-Token).
- Envelope-Generation ausschließlich serverseits (Client-Generation zählt
  nicht); Overlays rendern nur `textContent` — nie `innerHTML`; keine
  Secrets in Overlay-URLs; URL-Allowlists bei clip-replay/audio/emote-gigantify.
- `gateway_unpair` entwertet ein Pairing serverseitig. Erneutes Koppeln
  rotiert den Token der Route atomar unter demselben Mutex (auch wenn
  `MAX_PAIRINGS` erreicht ist; neue Routen werden ohne Seiteneffekt abgelehnt).
  Die App erkennt URLs aus früheren Gateway-Instanzen oder mit gewechseltem
  Port. Vor Nutzung und vor dem OBS-Setup prüft sie das Pairing am laufenden Gateway.
- **Streamer-Modus** maskiert Pairing-Codes/URL-Query-Params (••••).

### 3a. Handy-Fernsteuerung (eigener Listener im Heimnetz)

Bewusst vom Overlay-Gateway getrennt (`src-tauri/src/remote_control/`): Der Gateway bleibt auf Loopback; Overlay-Tokens,
Medien und Gateway-Routen sind über die Fernsteuerung nie erreichbar. **Aus bei jedem App-Start**, nichts wird dauerhaft
„an“ gespeichert. Die Verbindung ist **unverschlüsselt (HTTP)**; die App und die Seite sagen das offen.

| Gefahr | Gegenmaßnahme |
|---|---|
| Fremde im WLAN erreichen die Seite oder raten den Code | Bindung nur an **eine gewählte private IPv4-Adresse** (10/8, 172.16/12, 192.168/16, 100.64/10), nie `0.0.0.0`, Loopback oder öffentlich; Kopplung nur mit **einmaligem Code** (8 Zeichen, 5 min, 5 Fehlversuche, danach verbraucht) und **Sperre je Quell-IP** nach 5 Fehlversuchen |
| Mitlesen im WLAN | Cookie `HttpOnly; SameSite=Strict`, 256 Bit zufällig, nur als Hash gemerkt, 8 h Höchstalter, 2 h Leerlauf, jederzeit widerrufbar; höchstens 5 Geräte. Restrisiko: Im selben WLAN lässt sich unverschlüsselter Verkehr mitlesen; deshalb nur im eigenen Netz nutzen |
| Webseiten auf dem Handy (DNS-Rebinding, CSRF) | `Host` exakt `<Adresse>:<Port>`; bei POST Pflicht-Header `X-Cactus-Remote: 1` und gleicher `Origin`; `Sec-Fetch-Site` nur `same-origin`/`none`; keine CORS-Freigabe; CSP `default-src 'none'`, Skript nur `'self'`, kein Inline-Skript; `X-Frame-Options: DENY` |
| Missbrauch einer gültigen Sitzung | Nur **Sound, Clip, Marker** (kein Text, keine Szenen, keine Aktionen, kein Shoutout); Freigabe je Art, standardmäßig aus, im Listener **und in der App** geprüft; 10 Befehle je 10 s je Sitzung; Body höchstens 4 KiB; höchstens 32 gleichzeitige Verbindungen; 15 s Zeitlimit |
| Unbemerkter Zugriff | Protokoll (in der App, nur im Speicher, 100 Einträge) von Kopplung, Fehlversuchen, Befehlen und Abmeldung ohne Codes; Geräteliste mit „Beenden“/„Alle beenden“ |
| Wiederherstellung einer Sicherung | `devices.remote.bindHost` steht nicht auf der Erlaubnisliste und bleibt bei ungeprüften Sicherungen lokal (§5) |

Grenzen: Kein TLS; keine Prüfung, ob die gewählte Adresse wirklich zum Heimnetz gehört (ein Hotel-WLAN ist auch „privat“);
Sitzungen und Protokoll leben nur im Speicher und enden mit der App.

**Einsatzgrenze: Nur im eigenen, vertrauenswürdigen Heimnetz verwenden. Nicht in öffentlichen oder geteilten Netzen
(Hotel, Event, Büro).** Die App sagt das in ihrem Hinweis ebenso.

### 3b. Updates (Update-Prüfung)

Ab alpha.8 fragt die App nach abgeschlossener Einrichtung beim Start die öffentlichen GitHub-Releases ab.
Ab alpha.11 warten beide Suchwege, bis du den passwortgeschützten Tresor entsperrst. Bei „Später“ bleibt die Suche aus, bis du ihn entsperrst.
GitHub erhält dabei die IP-Adresse und den Namen der App. Die Startprüfung und die Berücksichtigung von
Alpha-Versionen lassen sich unter „Support & Über“ abschalten. Die manuelle Suche bleibt verfügbar.
Vertrauensmodell (`src-tauri/src/updates.rs`):

- Jedes Paket wird gegen den **in die App eingebrannten öffentlichen Schlüssel** (`plugins.updater.pubkey`) geprüft; ohne
  gültige Signatur wird nichts installiert. Der private Schlüssel liegt nur beim Herausgeber, nie im Repository.
- Die Update-Adresse muss **HTTPS** sein. Mit `requireSignedVersion` muss die im Paket mitsignierte Version zur
  angekündigten passen: ein echtes, aber älteres Paket lässt sich nicht als „neue Version“ zurückspielen.
- Installiert wird erst nach **ausdrücklicher Bestätigung** in der App; vor dem Austausch prüft die App zusätzlich die SHA-256-Prüfsumme und erstellt eine Sicherung ohne Zugangsdaten. Anschließend startet sie neu.
- Die Oberfläche bekommt keinen allgemeinen Updater-Zugriff (kein `updater:default`), nur die drei App-Befehle
  `update_status`, `update_check` und `update_install`.
- Ohne eingetragenen Schlüssel wird das Plugin gar nicht geladen; die App sagt das ehrlich.

Grenzen: Selbst-Installation gibt es im AppImage und unter Windows Portable; ein `.deb` verweist auf die Release-Seite. Die Dateien sind
signiert, aber nicht code-signiert für Windows/macOS (andere Pakete).

### 3c. Lokale OBS-Replays

Alle Saves der App laufen durch eine Stelle (`services/obs/replay-buffer.ts`): höchstens ein Save gleichzeitig, aus
dem Chat (`!clip`, `!replay`) höchstens einer je 60 Sekunden für alle Zuschauer zusammen, und nur wenn OBS auf dem
Aufnahmevolume mindestens 5 GB frei meldet (ohne diese Angabe wird nicht gespeichert). Wer über `!clip` lokal
speichern darf, ist eine eigene Einstellung (`obs.replayOnClipMinRole`, Standard: Moderation). OBS-eigene Hotkeys
laufen nicht durch die App.

### 3d. Öffentliche Ausgaben

Ein gescheiterter Aktionsbefehl (`!clip`, `!marker`, `!replay`, `!raid`, `!unraid`) bringt nur Sätze aus einer festen
Liste in den Chat (`hooks/public-failure.ts`); Fehlertexte von Twitch und OBS sieht nur die Streamerin als Hinweis.
Chat und Overlay bekommen die öffentliche Clip-Adresse, nie den Bearbeitungslink. Discord-Webhooks senden
`allowed_mentions` mit leerer `parse`-Liste und lösen keine Erwähnungen aus.

### 3e. Grenzen gegen Missbrauch durch Zuschauer

- **Slash-Befehle:** Nur das Eingabefeld der App wertet sie aus, nie eine Chat-Nachricht. Unbekanntes mit `/` wird
  weder gesendet noch ausgeführt; `/clear`, `/ban`, `/raid`, `/mod` und `/commercial` verlangen eine Bestätigung.
  Fehlende Rechte und Befehle, die nur dem Kanal-Konto erlaubt sind, prüft die App vor dem Aufruf, damit ein 401 nicht
  das Token erneuert. Die zusätzlichen Rechte stehen in der Scope-Gruppe `chat-commands`.
- **Versand:** `twitchChat.send` ist der einzige Weg in den IRC-Chat. Automatische Nachrichten teilen sich dort ein
  Budget (15 je 30 s, Broadcaster/Moderator 75), Absagen zusätzlich eine Kennung (höchstens eine je 10 s). Nur das
  Eingabefeld der App sendet ohne Grenze.
- **Befehle:** Aktivstatus, Rolle und Abklingzeit werden vor jedem Helix- und Datenbankzugriff geprüft; je Zuschauer
  und Befehl läuft eine Antwort.
- **Songwünsche:** Laufende Prüfungen belegen ihren Queue-Platz (eine je Zuschauer, fünf gesamt); Grenze prüfen und
  speichern laufen als ein Schritt.
- **Warteschlangen:** Aktionen 10 je Aktion/40 gesamt, höchstens 2 min alt; Overlay-Prioritäten 50, höchstens 5 min;
  Alert-Overlay 50 wartende Alerts, höchstens 15 min, 500 gemerkte IDs.
- **Duelle und Punkte:** Eine Einladung ist an beide Twitch-IDs, den Einsatz und eine eigene Kennung gebunden; je
  Person höchstens eine offene (als Herausforderer und als Ziel), insgesamt 100, Verfall nach 2 min. Ein Duell bucht
  beide Konten und beide Ledger-Zeilen in einer Transaktion; beide Seiten müssen den Einsatz dabei noch haben. Auch
  ein Roulette-Gewinn verlangt den gedeckten Einsatz. Unbekannter Text hinter `!duell` kommt nie als Bot-Nachricht
  zurück.

## 4. CSP, Capabilities & Netzgrenzen (`tauri.conf.json` / `capabilities/default.json`)

- **Bildquellen (`img-src`):** außer App und Vorschaubildern nur Twitch, 7TV, BetterTTV und `https://*.giphy.com`
  (GIFs aus dem Twitch-Chat). Aus dem `gifs`-Tag übernimmt die App nur HTTPS-Adressen von GIPHY und lädt sie ohne
  Absenderangabe; GIPHY sieht dabei die IP-Adresse des Rechners, wie bei den Emote-Anbietern auch.
- **CSP (`connect-src`):** erlaubt `'self'`, `ipc:`, `http://ipc.localhost`,
  `ws://127.0.0.1:*`, `ws://localhost:*` (lokales obs-websocket),
  `http://127.0.0.1:*` und `http://localhost:*` (lokales Overlay-Gateway, Piper,
  Cloud-Brücke), beide Twitch-WSS-Hosts und einzeln benannte HTTPS-Hosts der
  Anbieter (kein allgemeines `https:`). Selbst betriebene Server sind deshalb nur
  auf diesem Rechner erreichbar; die Einstellungen lehnen andere Adressen ab
  (`src/lib/local-endpoint.ts`). LAN-IPs (`192.168.*`, `*.local`) werden bewusst
  **nicht** in der WebView-CSP geöffnet. Audio-Wiedergabe nutzt `blob:`.
- **LAN-Hardware-Proxy (Rust IPC `src-tauri/src/devices.rs`):** Requests an
  Elgato Key Light (`device_keylight_request`: nur `/elgato/lights`, `GET`/`PUT`)
  und Ulanzi/AWTRIX (`device_ulanzi_request`: nur `/api/stats` `GET`, `/api/notify`
  `POST`) laufen ausschließlich über Rust. Host-Validierung akzeptiert nur
  private IPv4 (RFC1918), Loopback (`127.0.0.0/8`, `::1`), IPv6-ULA (`fc00::/7`),
  `localhost` sowie `.local`-mDNS-Hostnamen; öffentliche IPs, Cloud-Metadaten
  (`169.254.169.254`), `0.0.0.0`, `fe80::` und IPv4-gemappte Bypass-Adressen
  werden abgewiesen. Domain-Lookups prüfen vorab alle aufgelösten IPs, pinnen
  die Adressen gegen DNS-Rebinding (`resolve_to_addrs`) und verbieten HTTP-Redirects.
- **Dateisystem-Capabilities (`fs:allow-exists`, `fs:allow-read-file`):** seit
  15.11.2026 auf `$APPDATA/media/**` verengt (`$APPCONFIG/**` inkl. `cactus.db`
  und `$APPDATA/backups/**` sind für `plugin-fs` aus dem Renderer gesperrt).
  Das rotierende App-Log (`tauri-plugin-log`, max. 2 MiB × 5 Dateien) liegt in
  `$APPLOG`.

## 5. Backup/Restore

- Der Container enthält `{content, sha256}` und `origin` mit HMAC-SHA256-Signatur
  (Hex-Vergleiche sind case-insensitiv/getrimmt). Vor einem Restore wird die
  Prüfsumme geprüft. Der Export und das Einlesen haben dasselbe Limit von
  64 MiB. Eine Exportdatei erscheint nach vollständigem Schreiben.
  Dateipfade im Restore-Bericht werden bei aktivem Streamer-Modus maskiert.
- **Lesbarer Teil ohne Zugangsdaten:** Last.fm-Key, Ko-fi-URL und beide Altformate
  der TTS-Zugänge (eigene Settings-Zeile, Felder in `tts.settings`) werden vor der
  Serialisierung entfernt, auch beim Wochenbackup. Ein unlesbarer `tts.settings`-Blob
  bleibt ganz weg. Noch nicht migrierte Altwerte reisen nur bei „mit Zugängen“ und
  nur verschlüsselt unter ihrem registrierten Schlüssel.
- **Secret-Teil:** ausschließlich registrierte Secrets, mit dem Backup-Passwort neu
  verschlüsselt. Der Herkunftsschlüssel (`backup.originKey.v2`) ist nicht
  registriert und verlässt die Installation nie. Sein Vorgänger
  (`backup.originKey`) konnte mitexportiert werden; er signiert nichts mehr.
- **Vertrauensstufen beim Restore:**

  | Herkunft | Verhalten |
  |---|---|
  | `verified` (aktueller Schlüssel) | vollständig, inklusive Zugängen |
  | `absent` (ohne Signatur), `legacy` (abgelöster Schlüssel) | eingeschränkt: nur die Erlaubnisliste `UNTRUSTED_RESTORE_SETTINGS` (Darstellung, eigene Inhalte) und aus `tts.settings` nur die Stimmwahl. Konten, Kanal, Empfänger, Endpunkte, Secret-Zuordnung, Befehlsrechte und Moderationsregeln bleiben lokal; keine Zugangsdaten; Aktionen kommen ausgeschaltet an |
  | `invalid` (fremder Schlüssel oder veränderter Inhalt) | Abbruch, nichts wird geändert |

- `BACKUP_TABLES` umfasst die Fachtabellen ohne Vault-Metadaten. Beim Import
  einer eigenen Sicherung werden Secrets nach der Passwortprüfung mit dem
  aktuellen Vault-Schlüssel gespeichert (ein vorhandener Eintrag wird dabei
  ersetzt, auch bei `preserve`).
- `preserve` fügt fehlende Zeilen hinzu und überspringt vorhandene Schlüssel.
  `replace` ersetzt die enthaltenen Tabellen; lokale Zugangsdaten in `settings`
  bleiben dabei erhalten. Bei eingeschränktem Restore löscht `replace` keine
  Einstellungen, sondern überschreibt nur die erlaubten. Fremdschlüsselgruppen
  werden gemeinsam bestätigt und bei Fehler vollständig zurückgesetzt. Der
  Bericht zeigt wiederhergestellte, ausgelassene und fehlgeschlagene Einträge.
  Die Oberfläche lädt die Daten nach ausdrücklicher Bestätigung neu.
- Der kanonische Dateipfad muss im Backup-Verzeichnis liegen. SQLite-Werte
  werden als Parameter gebunden und Spalten gegen das Schema geprüft.

## 6. Eingabevalidierung

- Settings: nur registrierte Keys (Repo-Ebene); JSON-Blobs typgeprüft —
  defekte Blobs WERFEN sichtbar statt stiller Defaults (§06).
- Moderationsregeln: strenge Validierung; Lesefehler → Regel-Cache bleibt
  leer (nie „keine Regeln" speichern).
- TTS: Text-Filter beim Einreihen (blockierte URLs/Begriffe aus der
  Moderations-Blacklist). Unmittelbar vor dem Anbieter wird die fertige Ansage
  samt Anzeigename gegen die gespeicherten Regeln und `maxChars` geprüft
  (Ablehnen statt Kürzen; sind die Regeln nicht lesbar, wird nichts
  gesprochen); local_tts (Rust): args-Array + stdin, NIE
  Shell; Parameter-Grenzen rate 80–450/pitch 0–99/volume 0–200/text ≤5000.
- Chat → Aktionen: nur Provider-IDs (messageId/userId aus Tags), keine
  Nutzertext-Felder in APIs; Helix-Mod-Aktionen brauchen Mod-Rechte — Fehler
  landen ehrlich im mod_log (success=false + Grund).
- Ko-fi-Beträge werden UNVERÄNDERT durchgereicht (keine erfundene Währung).

## 7. Bewusste Nicht-Ziele / Grenzen

- Kein eigener Krypto-Algorithmus (nur Argon2id/AES-GCM/sha256-Standard-
  konstruktionen); kein Trust in Browser-Secrets für die Server-Edition
  (tenantId/bridgeToken nur aus lokaler Konfig, nie aus Server-Antworten).
- IRC-Rate-Limits (20 Msg/2min) sind NICHT gepuffert — NOTICEs erscheinen als
  Systemmeldungen im Feed (ehrlich statt unsichtbar gedrosselt).
- Deck-Integrationen sind Pairing-ANGEBOTE ohne SDK — UI zeigt nie
  Schein-„connected".

## 8. Offene Meldungen in Rust-Abhängigkeiten (Stand 09.12.2026)

Prüfen mit `cargo audit` im Ordner `src-tauri` (einmalig `cargo install cargo-audit`). Mit
`cargo audit --ignore RUSTSEC-2026-0459 --ignore RUSTSEC-2023-0071 --ignore RUSTSEC-2024-0429` bleiben nur neue Meldungen
sichtbar; die drei ausgenommenen sind unten begründet.

- **`libsqlite3-sys` 0.30.1 (RUSTSEC-2026-0459):** Das mitgebaute SQLite kann beim Öffnen einer präparierten
  Datenbank samt `-wal`-Datei Speicherinhalt preisgeben. Die App öffnet nur ihre eigene `cactus.db` im
  Konfigurationsordner (Sicherungen sind JSON); dafür müsste jemand dort bereits schreiben können. Der Fix braucht
  `sqlx` 0.9, das `tauri-plugin-sql` 2.x nicht unterstützt (nur 3.0 als Alpha). Beim nächsten Plugin-Update prüfen.
  **Entscheidung für 3.0.0-alpha (09.12.2026): bewusst akzeptiert.** Der Angriff braucht Schreibzugriff auf den
  Profilordner der angemeldeten Person; wer den hat, kommt ohnehin an die Datenbank und an die Zugänge darin. Unter
  Linux setzt die App den Datenordner auf 0700 und die Datenbank samt `-wal`/`-shm` auf 0600 (`fs_perms.rs`); unter
  Windows schützt das Benutzerprofil, in der portablen Version der Ordner, in dem sie liegt. Update-Pfad: Sobald
  `tauri-plugin-sql` 3.x stabil erscheint und `sqlx` 0.9 mitbringt (geprüft am 09.12.2026: auf crates.io nur
  `3.0.0-alpha.3`), Plugin und `sqlx` gemeinsam anheben; `libsqlite3-sys` ≥ 0.39 folgt daraus. Das ist ein eigenes
  Vorhaben, nicht Teil dieses Releases.
- **`rsa` 0.9.10 (RUSTSEC-2023-0071):** steht nur in `Cargo.lock` (ungenutzter MySQL-Teil von `sqlx`) und wird für
  kein Ziel gebaut (`cargo tree --target all -e normal -i rsa` bleibt leer).
- **`glib` 0.18 (RUSTSEC-2024-0429):** Teil der GTK3-Anbindung, die Tauri unter Linux nutzt; ohne neue
  Tauri-Version nicht zu ändern.
- **Als „unmaintained“ geführt:** `chrono` (direkt genutzt), `proc-macro-error`, `zbus_names`, `zvariant`,
  `zvariant_derive`. Hinweise zur Wartung, keine bekannte Lücke.
- **Als „yanked“ geführt (neu seit 09.12.2026):** `serde`, `serde_core` und `serde_derive` 1.0.229. Die Version ist bei
  crates.io zurückgezogen, das Lockfile baut weiter (`--locked`). Auf eine neuere Patch-Version zu wechseln ist ein
  eigenes, kleines Vorhaben.

## 9. Release-Audit Dezember 2026

Grundlage: Release-Audit vom 09.12.2026 und Nachprüfung am Code. Alle Punkte sind in dieser Version umgesetzt oder dokumentiert.

| Audit-ID | Thema | Status |
|---|---|---|
| 03 | `esbuild` im Stream-Deck-Plugin als Abhängigkeit deklariert | behoben |
| 02 | Abgebrochene TTS-Aufträge werden nach der Frist gelöscht; Querprüfung: auch Songwünsche mit `failed`, `removed`, `rejected` | behoben |
| 01 | Eingebaute Befehle sind bei einem Lesefehler der Regeln gesperrt statt auf Standard | behoben |
| 09 | SQLite-WAL/SHM-Begleitdateien in `.gitignore` | behoben |
| 10 | Discord-Webhook-POST mit Zeitlimit und Redirect-Sperre | behoben |
| 05 | Antwortgröße von LAN-Geräten auf 64 KiB begrenzt | behoben |
| — | `.env.example` mit den Build-Variablen | behoben |
| 04 | Ohne App-Passwort geht der Assistent nur nach ausdrücklicher Bestätigung weiter; Hinweis in den Einstellungen (§1) | behoben (Option B) |
| 06 | SQLite-Meldung RUSTSEC-2026-0459 | für die Alpha akzeptiert und dokumentiert (§8) |
| 08 | Einsatzgrenzen der LAN-Fernbedienung | dokumentiert (§3a, App-Hinweis) |
| 07 | Twitch-Rechte je Funktion | behoben: Erstanmeldung nur mit Basisrechten, Verwaltungsrechte je Funktion (§2) |
| — | Lizenzdatei (`LICENSE`: alle Rechte vorbehalten, wie in der README) | angelegt |
