# Generalprobe CactusStreamBot V3 — Checkliste

**Ausgangsstand:** `3.0.0-alpha.0`, `redesign-v3` @ `8601826`.
**Ziel:** Vor dem ersten V3-Stream die Pflichtwege offline auf dem Hauptkanal durchspielen und den geprüften Build festhalten.
**Regel:** Was hier kaputtgeht, wird repariert. Alles andere kommt auf den Zettel „Nach dem ersten Stream“.
**Fallback:** V2 bleibt installiert, bis V3 drei echte Streams ohne Ausfall geschafft hat.

Notiere je Fall Datum, Paket, Betriebssystem, Profil und Ergebnis. Bei einem Fehler zusätzlich Ablauf, erwartetes und beobachtetes Verhalten, möglichst mit Screenshot oder Log ohne Zugangsdaten.

| Nachweis | Stand |
|---|---|
| Ursprüngliche Checkliste | 16.11.2026, `main` @ `6dcda88` |
| Früherer nativer Linux-Sichttest | 22.11.2026, Test-AppImage @ `8601826`, isoliertes Profil. Wizard durchlaufen, Befehlsvorschau, JSON-Backup und Alert-Kopplung geprüft. OBS-Ausfallmeldung geprüft, Tonspuren und echter Livestream offen. |
| Linux-Testpaket, 23.11.2026 | `3.0.0-alpha.0` aus `c5645c10a2c4befca33b4e36f8e0875e996a8928`, lokal unter `release-test/3.0.0-alpha.0-c5645c1/`. AppImage-SHA-256: `22fc698615b638cf6e0a2bc534d6d970a861f7e743b5936d60b95bd552ac9e9c`. DEB-SHA-256: `7ef29f45f1dad6791bd30dac13b1e1e85c1bb7361dafab811ca5c61adda939b8`. Testschlüssel, keine Update-Freigabe. |
| Automatisiert, 23.11.2026 | Saubere Lockdatei-Installation, `verify:all` mit 1.572 Vitest-, 4 Stream-Deck- und 185 Rust-Tests, außerdem `audit:dead` und `audit:contrast` bestanden. |
| Native Linux-Sicht- und Startprobe, 23.11.2026 | Finales AppImage mit frischem und vorbereitetem Testprofil in WebKitGTK. Wizard bei 1100 × 700 und 120 % in Hell und Dunkel, Startknopf betätigt. Vorheriger Kandidat mit identischem Launcher: zwei Browser, Discord und eigener Programmstart mit lokalen Testprogrammen, manuelle Browserdatei über nativen Dialog, Reparaturfokus. Im finalen Paket erneut gespeicherten Browser nach Neustart geöffnet und kein Fallback bei fehlendem gewählten Browser beobachtet. Im extrahierten DEB vor der letzten Welcome-Korrektur zeigte der Wizard nach fehlgeschlagenem OBS-Test zugleich „Gespeichert“ und „Test fehlgeschlagen“. |
| Lokale OBS-Generalprobe unter Linux, 23.11.2026 | Das geprüfte DEB aus `c5645c1` lief mit OBS Studio 32.2.0 in getrennten Testprofilen ohne Internetzugang. Lokaler Testton, konkrete Meldung zu fehlender Browserquelle, bestätigte TTS-Wiedergabe über die Quelle „Cactus“, Wiederverbindung nach OBS-Neustart, Alert-Test und Zweispuraufnahme geprüft. Einzelheiten und Grenzen stehen in Abschnitt 4e. |
| Neuer Linux-Testkandidat, 23.11.2026 | `3.0.0-alpha.0` aus `4436d69`, lokal unter `release-test/3.0.0-alpha.0-4436d69/`. Lockdatei-Installation, `verify:all` (1.574 Vitest-, 4 Stream-Deck- und 185 Rust-Tests), `audit:dead`, `audit:contrast` und Paketprüfsummen bestanden. Signiert mit Testschlüssel. |
| Native Nachprüfung bei 1100 × 700 und 120 %, 23.11.2026 | Im neuen DEB und AppImage in Hell und Dunkel geprüft. Enter öffnete „Ton“ und „Handy“ in den passenden Abschnitten. Tab machte den Fokus am Abschnitt sichtbar. Escape schloss den Dialog beim versuchten Einklappen. Thema und Schriftgröße blieben nach Neustart gespeichert. Der geänderte Monitoring-Wert stand erst nach Klick auf „Speichern“ in der Testdatenbank. Screenshots liegen im neuen Testpaket unter `evidence/`. |
| Linux-Testkandidat mit Wayland-Browser-Aktivierung, 23.11.2026 | `3.0.0-alpha.0` aus `01d4579`, lokal unter `release-test/3.0.0-alpha.0-01d4579/`. AppImage-SHA-256: `8e00c47a803f79d18871b95c99336bb55bed265e1ca3d73082e73085ad33bc38`. DEB-SHA-256: `73bd005801d6eec4fbcbfb37c50e5b34f825e77b7ab082e7c0e53fcde970e8be`. `verify:all` (1.574 Vitest-, 4 Stream-Deck- und 186 Rust-Tests), `audit:dead` und `audit:contrast` bestanden. Signiert mit Testschlüssel. |
| Linux-Testkandidat mit kompaktem UI, Hardware-Modellnamen & Studio-Overlays, 24.11.2026 | `3.0.0-alpha.0` aus `9990e40`, lokal unter `release-test/3.0.0-alpha.0-9990e40/`. AppImage-SHA-256: `2e53a759a6897ae8ec56402f77c4dff069318533e24086cc8cdf97601813abda`. DEB-SHA-256: `c0cf915c731df6c80d972163c65b780db5f8ae4585b0be84b197bad1121e46b3`. `verify:all` (1.576 Vitest-, 4 Stream-Deck- und 188 Rust-Tests), `audit:dead` und `audit:contrast` bestanden, 48 README-Medien (`docs/media`) aktualisiert. Signiert mit Testschlüssel. |
| Twitch-, Windows- und Hardware-Abnahme | Für den neuen Kandidaten offen. Dazu gehören die Probe am eigenen Kanal und den dafür vorgesehenen OBS-Spuren sowie der erste echte Stream. |

---

## 0. Vorbereitung

- [ ] Build aus dem passenden Commit mit sauberer Lockdatei-Installation erstellen. Automatisiert: `npm ci`, `npm run verify:all`, `npm run audit:dead` und `npm run audit:contrast`. Exit und Datum je Lauf festhalten.
- [ ] Das native Linux-Paket in einem frischen und einem bereits eingerichteten Testprofil starten. Paketformat, Version, Commit und SHA-256 notieren. Ein Start per `npm run tauri dev` zählt als Entwicklungsprüfung.
- [x] Bei 1100 × 700 und 120 % Schriftgröße in Hell und Dunkel prüfen: Wizard-Steuerung erreichbar, Hauptnavigation und Einstellungsabschnitt verfügbar, sichtbarer Fokus beim Tastaturwechsel und Escape schließt Dialoge. Der Wizard wurde im Vorläufer geprüft, die Einstellungsnavigation und der Dialog im neuen Kandidaten.
- [x] Im Testprofil eine manuell zu speichernde Option ändern und die Schriftgröße wechseln. Der Schriftwechsel wird gespeichert, der andere Wert bleibt bis zum bewussten Speichern ein Entwurf.
- [ ] OBS ist geöffnet
- [ ] Twitch-Chat deines Kanals ist in einem Browserfenster offen (Popout-Chat), damit du dort tippen kannst
- [ ] V2 ist **beendet** (sonst antworten zwei Bots im Chat)
- [ ] Ein Terminal läuft mit, damit Fehler sichtbar sind:
  `RUST_LOG=info` beim Start setzen, die Logs liegen außerdem im App-Log-Ordner

## 1. Twitch-Login (Token von twitchtokengenerator)

- [ ] Auf twitchtokengenerator.com ein neues Token mit allen benötigten Scopes erzeugen (für offizielle Umfragen/Vorhersagen auch `channel:manage:polls` und `channel:manage:predictions`)
- [ ] Einstellungen → **Konten & Plattformen** → **Manueller Token-Import** → Access-Token, Refresh-Token (und Client-ID) einfügen → Herkunft **twitchtokengenerator.com** wählen → **Token prüfen & verbinden**
- [ ] Erfolgsmeldung erscheint, Kanalname stimmt
- [ ] Im Wizard zeigt ein begrenztes Test-Token die fehlenden Berechtigungen pro Funktion. Danach wieder das für die Probe vorgesehene Token verwenden.
- [ ] Dashboard: Ein verbundener Twitch-Chat allein reicht für „Bereit“ nicht aus. Chat, API und EventSub werden als verbunden erkannt, sobald alle drei laufen.
- [ ] Dashboard: Token-Anzeige zeigt **„Token: noch X h Y min“** (grau, nicht gelb oder rot)
- [ ] Mit der Maus über die Token-Anzeige fahren: Der Tooltip sagt **„Wird kurz vor Ablauf automatisch erneuert“**
  (steht dort „Kein Refresh-Token gespeichert“, wurde das Refresh-Token nicht übernommen ❌)

## 2. Chat lesen und schreiben

- [ ] Im Twitch-Chat etwas schreiben → es erscheint im Chat-Widget des Dashboards
- [ ] Aus dem Dashboard eine Nachricht schicken → sie erscheint im Twitch-Chat, **als dein Account**

## 3. Befehle und Timer

- [ ] Unter **Befehle** deine V2-Befehle eintragen (unter 30, von Hand)
- [ ] Im Chat 3–4 davon auslösen → der Bot antwortet richtig, Platzhalter wie `{user}` sind ersetzt
- [ ] Cooldown prüfen: denselben Befehl zweimal schnell hintereinander auslösen → die zweite Antwort bleibt aus
- [ ] Einen Timer anlegen, **„Nur wenn live“ für den Test ausschalten**, kurzes Intervall (z. B. 2 min) → der Timer postet im Chat
- [ ] Nach dem Test: das Timer-Intervall zurückstellen und „Nur wenn live“ wieder einschalten, wo es gewünscht ist

## 4. Overlays in OBS einrichten

Für die Alert- und Musikquelle gilt: Overlays-Seite → **Gateway läuft** → bei der Route **URL erzeugen** → **OBS-Daten kopieren** → in OBS eine **Browserquelle** anlegen und die URL einfügen.

### 4a. Alerts

- [ ] Route **Alerts** gekoppelt, Browserquelle „Alerts“ in OBS angelegt
- [ ] In den Eigenschaften der Browserquelle **„Audio über OBS steuern“** angehakt (sonst hört OBS den Alert-Sound nicht)
- [ ] Die Quelle erscheint im OBS-Audiomixer

### 4b. Musik (Song-Wünsche)

- [ ] Route **Musik (Song-Wünsche)** gekoppelt, Browserquelle „Musik“ in OBS angelegt
- [ ] **„Audio über OBS steuern“** angehakt
- [ ] **„Quelle herunterfahren, wenn nicht sichtbar“** ist **aus**
- [ ] Die Quelle erscheint im OBS-Audiomixer als **eigene Quelle**
- [ ] OBS → Erweiterte Audioeigenschaften: Die Quelle „Musik“ ist **nicht** auf der Spur, die du als Twitch-VOD-Spur verwendest
- [ ] Die Quelle ist im Bild **unsichtbar** (sie soll nur Ton liefern)
- [ ] Die URL steht **nur in einer** Browserquelle (eine zweite würde nur „Standby“ zeigen und stumm bleiben)

### 4c. Neustart-Test (wichtig)

- [ ] App komplett beenden und neu starten, OBS bleibt offen
- [ ] Die Overlays-Seite zeigt die Pairings weiter als gültig, **ohne** „Neu koppeln“
- [ ] Ein Test-Alert (siehe 5) kommt nach dem Neustart in OBS an, **ohne** die URL neu einzutragen

### 4d. Ton prüfen

Einstellungen → **Audio & Ausgabe → Ton prüfen**.

- [ ] Ein getrennter OBS-WebSocket führt zu einer konkreten Fehlermeldung. Im Wizard kann die Adresse trotzdem gespeichert werden, die Übersicht zeigt „Gespeichert“ und den fehlgeschlagenen Test. Erst eine aktive Verbindung erscheint als „Verbunden“.
- [ ] **Lokal anhören:** Testton und Sprachprobe sind am Rechner hörbar. Beim lokalen Test bleibt die OBS-Browserquelle stumm.
- [ ] **OBS-Ausgabe prüfen:** Fehlende Sprach-Engine, getrenntes OBS und fehlende Quelle separat prüfen. Danach die Browserquelle „Cactus“ verbinden und die Bestätigung der Wiedergabe sehen. In OBS den Mixerpegel kontrollieren.
- [ ] **Monitoring und Spuren prüfen:** Eine kurze Aufnahme enthält Alert/TTS und Musik auf den vorgesehenen Spuren, die Twitch-VOD-Spur enthält keine Musik. Lokale Hörbarkeit und OBS-Rückmeldung getrennt notieren.
- [ ] Die vor dem Test gewählte Ausgaberoute bleibt nach beiden Tests erhalten.

### 4e. Ergebnis der lokalen OBS-Generalprobe

Am 23.11.2026 lief OBS Studio 32.2.0 mit dem entpackten Linux-DEB aus `c5645c1`. Für den isolierten X11-Test war die Hardwarebeschleunigung der OBS-Browserquelle deaktiviert. Die Aufnahme enthielt ausschließlich Testsignale. OBS meldete vor und nach der Aufnahme, dass kein Stream aktiv war.

| Prüfung | Beobachtung |
|---|---|
| Fehlende Browserquelle | Cactus meldete bei aktivem OBS-WebSocket konkret, dass die Quelle „Cactus“ fehlt. |
| Lokaler Testton | 440 Hz am virtuellen Rechnerausgang gemessen. In demselben Testfenster blieben beide OBS-Aufnahmespuren stumm. |
| OBS-Sprachprobe | Die Browserquelle bestätigte die Wiedergabe. Die Sprachprobe war in der 8,9 Sekunden langen Aufnahme auf beiden Spuren messbar. OBS meldete für „Cactus“ den Monitoring-Modus „Aus“. |
| Spurtrennung | Ein künstlicher Musik-Referenzton erschien auf Spur 1 „Stream-Test“. Spur 2 „VOD-Test“ blieb während des Referenztons stumm. Der Referenzton lief über eine separate OBS-Medienquelle. |
| Wiederanlauf | OBS separat neu gestartet. Cactus verband sich erneut und die vorhandene Audio-Browserquelle spielte die Sprachprobe ab, ohne sie erneut zu koppeln. |
| Alerts und Musikquellen | Cactus legte beide lokalen OBS-Browserquellen an. OBS bestätigte „Audio über OBS steuern“ und deaktiviertes Herunterfahren. Ein künstlicher Follow-Alert war im Szenenbild sichtbar. Nach dem Neuladen blieb der alte Alert aus. |

Messprotokoll, Aufnahme und Screenshots liegen im lokalen Testpaket unter `release-test/3.0.0-alpha.0-c5645c1/evidence/obs-generalprobe/`. Offen bleiben die Hörprobe auf realer Hardware, Alert-Sounds, die Wiedergabe eines echten Song-Wunsches und die Kanalprobe mit dem eigenen OBS-Profil und Twitch-VOD.

## 5. Alerts

Einstellungen → **Alerts**

- [ ] Für Follow, Abo, Resub, Geschenk-Abos, Bits, Raid und Kanalpunkte je einen Sound (und wenn gewünscht ein Bild oder GIF) wählen
- [ ] Bei 1–2 Arten eine eigene Textvorlage setzen, z. B. Resub: `{user} ist seit {months} Monaten dabei!`
- [ ] Pro Art **Testen** klicken → in OBS erscheint der Alert mit dem richtigen Text, Bild und Sound
- [ ] Lautstärke pro Art passt (im OBS-Mixer gegenhören)
- [ ] **Warteschlange:** 3–4 verschiedene Test-Buttons schnell hintereinander klicken → alle Alerts erscheinen **nacheinander**, keiner fehlt, keiner überschreibt den anderen
- [ ] Eine Art ausschalten → dieser Alert erscheint bei echten Events nicht mehr (Testen geht trotzdem)
- [ ] Echter Follow, falls möglich (z. B. ein Bekannter folgt kurz) → der Alert kommt mit Sound
- [ ] OBS-Quelle „Alerts“ neu laden → alte Alerts werden **nicht** noch einmal abgespielt

## 6. Song-Wünsche

Einstellungen → **Song-Wünsche**

- [ ] Musik-Anzeige und Song-Wunsch-Einstellungen öffnen sich ohne Fehler
- [ ] **!sr im Chat aktivieren** ist an
- [ ] **Wiedergabe** steht auf **OBS-Musikquelle (empfohlen)**
- [ ] Im Chat `!sr <YouTube-Link>` → der Bot bestätigt, der Song steht in der Warteschlange
- [ ] Die Musik startet **in OBS** (Pegel im Mixer bei der Quelle „Musik“), **nicht** im App-Fenster
- [ ] Unten rechts im App-Fenster steht „Spielt über die OBS-Musikquelle“
- [ ] Pause / Weiter / Überspringen / Lautstärke im Dashboard wirken in OBS
- [ ] Am Songende startet der nächste Wunsch von selbst
- [ ] **OBS-Ausfall-Test:** die OBS-Quelle „Musik“ ausblenden oder OBS schließen, dann einen Song wünschen → der Song **wartet** mit dem Hinweis „OBS music source is not connected“ und wird **nicht** übersprungen. Nach dem Wiederöffnen spielt er.
- [ ] Ein ungültiger oder nicht einbettbarer YouTube-Link → der Song wird mit Grund als fehlgeschlagen markiert, danach geht es weiter
- [ ] **Kanalpunkte für Songwünsche** (falls genutzt): Zuordnung einrichten. Die Einlösung lässt sich offline vermutlich nicht testen → **im ersten Livestream abnehmen**

## 7. Moderation

> Einschränkung: Du hast nur deinen Hauptaccount. Als Broadcaster bist du von Filtern ausgenommen, deshalb lassen sich Filter und Timeouts hier nicht wirklich auslösen.

- [ ] Unter **Moderation** die Regeln vorsichtig einstellen: Link-Filter mit **kurzem Timeout**, **keine automatischen Banns**
- [ ] Die Regeln speichern, die App neu starten → die Regeln sind noch da
- [ ] Im ersten Livestream gezielt beobachten: Greifen die Filter bei Zuschauern? Gibt es Fehlalarme?

## 8. Token-Erneuerung (läuft über Stunden)

- [ ] Die App einige Stunden laufen lassen (z. B. während du etwas anderes machst)
- [ ] Wenn die Token-Anzeige unter etwa 20 min fällt, erneuert die App selbst → die Anzeige springt wieder auf mehrere Stunden
- [ ] Ging das schief: Die Anzeige wird rot, der Tooltip nennt den Grund → **Grund notieren** ❌

## 9. Abschluss der Generalprobe

- [ ] Im Log stehen keine `ERROR` oder `panic`
- [ ] Alle ❌ notiert, mit Was / Wann / Was passiert
- [ ] Entscheidung: **Live gehen mit V3** oder erst reparieren

---

## Erster echter Stream (danach)

- [ ] V2 ist installiert und startklar als Fallback (aber **nicht** parallel laufen lassen)
- [ ] Vor dem Livegang: Twitch und OBS sind verbunden, Pflicht-Overlays sind startklar, der Token läuft und der Ton ist in OBS geprüft.
- [ ] Im Stream abnehmen, was offline nicht ging: Kanalpunkte-Songwünsche, echte Alerts, Moderation bei Zuschauern
- [ ] Falls Teil deines Ablaufs: offizielle Twitch-Umfrage und Deck-Tasten unter den vorgesehenen Bedingungen praktisch prüfen.
- [ ] Nach dem Stream: Was hat gefehlt, was war kaputt? → daraus entsteht die nächste Arbeitsliste
- [ ] Zähler „Streams ohne Ausfall“: ☐ 1 ☐ 2 ☐ 3 → erst danach V2 deinstallieren

## Optionale Creator-Funktionen nach dem ersten Stream

Diese Fälle gehören in eine eigene manuelle Abnahme je Plattform. Ergebnisse unter Linux und Windows separat festhalten.

- [ ] Klick oder Enter auf `#Kanalname` öffnet den Twitch Stream Manager für genau den verbundenen Chat-Kanal. Nach Kanalwechsel stimmt die Adresse, nach Entkopplung gibt es keinen aktiven Manager-Link.
- [ ] „Creator-Schnellzugriff“ ist zunächst verborgen. Widget aktivieren und über „Bearbeiten“ zur Einrichtung springen.
- [ ] Discord erkennen und starten. Ein eigenes Programm über den nativen Dateidialog wählen, starten und nach einem Neustart erneut öffnen.
- [ ] Zwei Webziele in zwei verschiedenen Browsern öffnen. Fehlt der ausdrücklich gewählte Browser, bleibt der Link geschlossen. Anschließend im Editor einen verfügbaren Browser auswählen.
- [ ] Lange Namen, Tastatur und 120 % Schriftgröße prüfen. Lokale Programmdateien und Browserfreigaben werden auf einer anderen Installation erneut gewählt.
