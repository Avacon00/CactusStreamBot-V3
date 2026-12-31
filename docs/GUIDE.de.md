# Anleitung

CactusStreamBot Schritt für Schritt einrichten. Zu jedem Schritt gibt es einen kurzen **Ein-Schritt-Fix**, falls etwas nicht klappt.
Zurück zur [README](../README.de.md) · English: [Guide](GUIDE.md) · Offline und interaktiv: [guide/index.html](guide/index.html)

**Deine Checkliste**

- [ ] [1. App starten](#1-app-starten)
- [ ] [2. Twitch verbinden](#2-twitch-verbinden)
- [ ] [3. OBS verbinden](#3-obs-verbinden)
- [ ] [4. Overlays in OBS einfügen](#4-overlays-in-obs-einfügen)
- [ ] [5. Befehle und Timer](#5-befehle-und-timer)
- [ ] [6. Chat schützen](#6-chat-schützen)
- [ ] [7. Ton: Soundboard, Stimme, Songs](#7-ton-soundboard-stimme-songs)
- [ ] [8. Stream Deck](#8-stream-deck-und-opendeck)
- [ ] [9. Backup und Sicherheit](#9-backup-und-sicherheit)
- [ ] [Tastenkürzel](#tastenkürzel)
- [ ] [Statistik](#statistik)

---

## 1. App starten

Der einfache Weg: Lade das `.deb`, das `.AppImage` oder das Windows-ZIP von der [Releases-Seite](https://github.com/Avacon00/CactusStreamBot-V3/releases) und starte es (siehe [README](../README.de.md#schnellstart)). Wenn du lieber selbst baust:

```sh
git clone https://github.com/Avacon00/CactusStreamBot-V3.git
cd CactusStreamBot-V3
npm ci
npm run tauri dev
```

Beim ersten Start öffnet sich der Einrichtungsassistent. **Einrichtung später fortsetzen** merkt sich, wo du aufgehört hast; das Dashboard führt dich zurück.

<details>
<summary><b>Es baut oder startet nicht</b></summary>

| Das siehst du | Ein-Schritt-Fix |
|---|---|
| `cargo` oder `tauri dev` bricht unter Linux wegen einer fehlenden Bibliothek ab | `sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev libxdo-dev libssl-dev librsvg2-dev` |
| `npm ci` meckert über die Node-Version | Node.js ab 22.22 installieren |
| Rust ist zu alt | `rustup update` (ab 1.95 nötig) |
| Das Fenster öffnet sich, bleibt aber weiß | Terminal-Ausgabe ansehen; mit `RUST_LOG=info npm run tauri dev` starten und den Log-Ordner über **Öffnen** neben *Logs* unter *Einstellungen, Support & Über* öffnen |

</details>

---

## 2. Twitch verbinden

Du hast zwei Wege. Nimm einen davon.

**A. Device-Code (am einfachsten).** Im Assistenten *Twitch* wählen, **Device-Code anfordern** drücken, die angezeigte Seite öffnen, den Code eingeben und bestätigen.

**B. Token-Import.** Erzeuge auf [twitchtokengenerator.com](https://twitchtokengenerator.com) einen Token, öffne dann *Einstellungen, Konten & Plattformen, Manueller Token-Import* und füge Access-Token, Refresh-Token und (optional) Client-ID ein. Wähle unter **Woher stammt der Token?** *twitchtokengenerator.com* (der Refresh-Token geht zum Erneuern an deren Dienst) oder *Eigene Twitch-App* (Erneuern direkt bei Twitch). Drücke **Token prüfen & verbinden**. Deinen Kanal findet die App selbst.

Token vom Generator halten etwa vier Stunden. Die App erneuert sie im Hintergrund; die Token-Anzeige im Dashboard zeigt die Restzeit.

<details>
<summary><b>Diese Scopes brauchst du</b></summary>

Für Chat, Befehle und Moderation reichen die Standard-Scopes. Für diese Funktionen kommen weitere dazu:

| Funktion | Scope |
|---|---|
| `!followage` | `moderator:read:followers` |
| Offizielle Twitch-Umfragen | `channel:manage:polls` |
| Offizielle Twitch-Vorhersagen | `channel:manage:predictions` |
| Slash-Befehle für Rollen, Werbung, Verwarnen, Beobachten, Farbe, Flüstern, Blockieren, Anheften | `channel:manage:moderators`, `channel:manage:vips`, `channel:edit:commercial`, `moderator:manage:warnings`, `moderator:manage:suspicious_users`, `user:manage:chat_color`, `user:manage:whispers`, `user:manage:blocked_users`, `user:write:chat` |

Fehlt ein Scope, steht das betroffene Ereignis auf *degraded*, statt stillschweigend auszufallen.
</details>

<details>
<summary><b>Twitch verbindet nicht</b></summary>

| Das siehst du | Ein-Schritt-Fix |
|---|---|
| „Twitch chat login failed“ | Der Token ist falsch oder abgelaufen. Neuen erzeugen und erneut importieren |
| Chat geht, aber Alerts kommen nie an | Ein Scope fehlt. Neuen Token mit allen Scopes aus der Tabelle oben erzeugen |
| Zwei Bots antworten im Chat | Den alten CactusStreamBot (V2) schließen, bevor du V3 nutzt |
| „Kein Refresh-Token gespeichert“ im Tooltip der Token-Anzeige | Token erneut importieren und auch den **Refresh-Token** einfügen |

</details>

---

## 3. OBS verbinden

1. In OBS unter *Werkzeuge, WebSocket-Server-Einstellungen* den Server aktivieren (Standard-Port `4455`, Passwort optional).
2. In CactusStreamBot unter *Einstellungen, OBS* den Host `127.0.0.1` und Port `4455` eintragen, ein gesetztes Passwort eingeben und **Jetzt mit OBS verbinden** drücken.
3. Schalte **OBS beim App-Start verbinden** ein, wenn du magst. Ist OBS noch nicht offen, versucht die App es alle 45 Sekunden erneut.

<details>
<summary><b>OBS verbindet nicht</b></summary>

| Das siehst du | Ein-Schritt-Fix |
|---|---|
| Verbindung abgelehnt | Läuft OBS und ist der WebSocket-Server an? Version 28 oder neuer ist nötig |
| Mit `127.0.0.1` geht es, mit `localhost` oder einer Adresse im Netzwerk nicht | Genau `127.0.0.1` verwenden. OBS auf einem anderen PC wird noch nicht unterstützt |
| Falsches Passwort | Passwort aus OBS kopieren und unter *Einstellungen, OBS* neu speichern |
| „create a scene in OBS first“ | In OBS mindestens eine Szene anlegen |

</details>

---

## 4. Overlays in OBS einfügen

**Pausierte Alerts:** Das Overlay merkt sich höchstens 50 wartende Alerts, die ältesten fallen zuerst weg. Nach mehr als 15 Minuten Wartezeit wird ein Alert nicht mehr gezeigt.

**Ein Klick:** Mit verbundenem OBS **Overlay** öffnen, eine Quelle wählen und **In OBS einrichten** drücken. Die App legt die Browserquelle an oder aktualisiert sie und lässt deine Szenen in Ruhe. Eine neue Quelle liegt nur in der gerade aktiven Szene; für weitere Szenen in OBS kopieren und mit **Referenz einfügen** hinzufügen.

**Von Hand:** **Overlay** öffnen, eine Quelle wählen, **OBS-Daten kopieren** drücken, dann in OBS eine *Browserquelle* hinzufügen und Name, Größe und URL einfügen.

Den Look wählst du mit **Ändern** neben *Theme* (sieben Themes, Live-Vorschau). Akzentfarbe, Skalierung, Position und Dauer stellst du daneben ein, die URL passt sich selbst an. Mit **Designvorschau** siehst du das Ergebnis auf transparentem Hintergrund.

| Für diese Quellen | Zusätzlich in OBS |
|---|---|
| Alerts, Musik | In den Eigenschaften der Browserquelle **Audio über OBS steuern** anhaken |
| Musik | **Quelle herunterfahren, wenn nicht sichtbar** ausschalten und die Quelle nicht auf die VOD-Tonspur legen (Erweiterte Audioeigenschaften) |

<details>
<summary><b>Ein Overlay bleibt leer</b></summary>

| Das siehst du | Ein-Schritt-Fix |
|---|---|
| In OBS erscheint nichts | Läuft der Gateway? Die Overlay-Seite zeigt oben rechts **Lokaler Gateway aktiv** |
| OBS lief schon, bevor die App gestartet wurde | Die App mit OBS verbinden (oder **OBS beim App-Start verbinden** einschalten). Nach etwa 20 Sekunden lädt sie die leeren Quellen selbst neu |
| Es ging, nach einem Neustart nicht mehr | Noch einmal **In OBS einrichten** drücken. Die App ersetzt veraltete URLs und markiert alte Links |
| Du hast eine neue URL erzeugt | Die neue URL in die Browserquelle einfügen. Die alte wird absichtlich ungültig |
| Kein Ton bei Alerts | **Audio über OBS steuern** anhaken und den OBS-Mixer prüfen |
| Die Vorschau ist leer, OBS aber geht | Bei eingeschaltetem *Streamer-Modus* ist die Vorschau aus. In der Seitenleiste ausschalten |

</details>

---

## 5. Befehle und Timer

Öffne **Chat-Befehle**, drücke **Chat-Befehl erstellen**, gib einen Namen (zum Beispiel `discord`) und eine Antwort ein. In der Antwort kannst du Variablen nutzen:

| Variable | Ergebnis |
|---|---|
| `{user}` | Der Zuschauer, der den Befehl schreibt |
| `{touser}` | Das erste Wort nach dem Befehl, sonst der Zuschauer |
| `{random}` | Eine Zahl von 1 bis 100 |
| `{followage}` | Wie lange der Zuschauer dir folgt |
| `{uptime}`, `{game}`, `{title}`, `{viewers}` | Live-Infos zu deinem Stream |
| `{points}`, `{count}`, `{text}` | Punkte, Aufrufzähler, Text nach dem Befehl |

Fertig dabei: `!uptime`, `!followage`, `!lurk`, `!points`, `!top`, `!coinflip` und `!quote` (Moderation fügt Zitate mit `!quote add <Text>` hinzu). Timer posten einen Befehl automatisch; stelle Intervall und eine Mindestzahl an Chat-Nachrichten ein, damit sie nie in einen leeren Chat sprechen.

**Duelle:** `!duell @Name <Einsatz>` fordert eine Person heraus, sie nimmt innerhalb von zwei Minuten mit `!accept` an. Jede Person kann höchstens eine Herausforderung offen haben und höchstens einmal gleichzeitig herausgefordert sein; eine zweite ersetzt die erste nicht. Gebucht wird nur, wenn beide den Einsatz beim Annehmen noch haben. Dasselbe gilt für `!roulette`: Gewonnen wird nur mit Punkten, die noch da sind.

**Schutz vor Chat-Spam:** Alle automatischen Antworten teilen sich ein Sendelimit: höchstens 15 Nachrichten je 30 Sekunden, mit deinem Kanal-Konto oder einem Moderator-Konto 75. Ist es erreicht, schweigt der Bot kurz und meldet das im App-Chat; was du selbst in der App schreibst, geht immer raus. Dieselbe Absage oder derselbe Nutzungshinweis kommt höchstens alle 10 Sekunden.

Probiere einen Befehl vorher gefahrlos im **Chat-Befehl Simulator** auf derselben Seite. Es wird nichts gesendet.

**Wenn ein Befehl scheitert:** Bei `!clip`, `!marker`, `!replay`, `!raid` und `!unraid` bekommt der Chat nur einen kurzen Satz. Den genauen Grund zeigt dir die App als Hinweis. Nach `!clip` stehen in Chat und Overlay nur der öffentliche Clip-Link, nie der Bearbeiten-Link.

### Aktionen: eigene Abläufe

Öffne **Aktionen** und drücke **Neue Aktion**. Wähle einen **Auslöser** (einen Chat-Befehl wie `!tod`, ein Twitch-Ereignis wie Bits, einen Timer oder nur von Hand), stelle bei Bedarf Bedingungen ein und füge **Schritte** hinzu: Chat-Nachricht, Sound, Alert, OBS-Szene, Stimme, Zähler, Warten, Discord-Nachricht. Discord-Nachrichten der App benachrichtigen niemanden, auch wenn ein Zuschauertext `@everyone` enthält.

Lösen viele Zuschauer auf einmal aus, warten höchstens 10 Läufe je Aktion und 40 insgesamt. Was nach zwei Minuten noch nicht dran war, verfällt. Beides steht im Aktionsprotokoll.

Beispiel: Auslöser *Chat-Befehl* `tod`; Schritte *Zähler ändern* `tode` +1, dann *Chat-Nachricht* `Tode heute: {counter:tode}`.

Mit **Testen** läuft die Kette wirklich (Chat-Nachrichten werden gesendet). Das **Protokoll** zeigt jeden Schritt und jeden Fehler seit dem App-Start. Im Stream-Deck-Plugin löst die Taste **Aktion** jede Aktion aus.

---

## 6. Chat schützen

Öffne **Moderation**. Schalte die gewünschten Filter ein: Wörter, Links, Großbuchstaben, wiederholte Nachrichten, Emote-Flut, Symbole und Nachrichtenlänge. Eigene Regeln legst du unter **Eigene Regeln** an.

**Eskalationsleiter:** Öffne die Karte *Eskalation* und schalte sie ein. Jeder Verstoß innerhalb der Rücksetz-Zeit schiebt einen Zuschauer eine Stufe höher: Nachricht löschen, dann 1 Minute, 10 Minuten und 1 Stunde Timeout. Eine Regel mit Bann wird nie abgeschwächt.

**Link-Filter:** Er erkennt Adressen mit und ohne `http://`, zum Beispiel `www.beispiel.de` oder `beispiel.com/seite`. Ohne `www.` oder `/` zählen nur gängige Endungen, damit Tippfehler wie „ok.so" durchgehen. Eine seltene Endung ohne beides rutscht deshalb durch. Einträge in Erlaubt- und Blockliste gelten auch für Unterdomains.

**`!permit <Name>`:** Ein Moderator tippt es, damit ein Zuschauer kurz Links posten darf (Standard 60 Sekunden).

**Gesperrt heißt unsichtbar:** Eine Twitch-Nachricht, die gegen eine Regel verstößt, erscheint weder im Chat-Feed der App noch im Overlay und löst nichts aus, auch wenn Twitch das Löschen ablehnt. Löscht Twitch oder ein Moderator später eine Nachricht, verschwindet sie ebenfalls. YouTube-Nachrichten werden nicht gefiltert.

**GIFs im Chat-Widget:** GIFs, die Abonnenten (Stufe 2 und 3) über Twitchs GIF-Tastatur senden, zeigt das Chat-Widget als Bild; die App lädt sie dafür bei GIPHY. Lädt ein Bild nicht, steht der Titel in Klammern da. Dein Filter für Großbuchstaben, Sonderzeichen, Länge und Links sowie der Bot-Schutz bewerten den Titel nicht mit, deine Wortliste schon. Die Chat-Overlays in OBS zeigen weiterhin nur den Titel.

**Löschen im Chat-Widget:** Der Papierkorb steht nur bei Nachrichten, die Twitch auch löschen lässt. Nachrichten vom Kanalinhaber und von Moderatoren kann Twitch nicht per App löschen, ebenso wenig die Zeilen, die du oder der Bot gerade selbst aus der App gesendet habt (für sie hat die App keine Twitch-Nachrichten-ID). Auch Nachrichten, die älter als 6 Stunden sind, lehnt Twitch ab.

**Slash-Befehle im Chat-Widget:** Tippe `/`, dann erscheint eine Liste mit Erklärung. Wähle mit den Pfeiltasten, übernimm mit Tab oder Enter und sende mit Enter. Vor `/clear`, `/ban`, `/raid`, `/mod` und `/commercial` fragt die App nach.

| Bereich | Befehle |
|---|---|
| Moderation | `/clear`, `/ban <Name> [Grund]`, `/timeout <Name> [Dauer] [Grund]`, `/unban`, `/untimeout`, `/warn <Name> <Grund>`, `/block`, `/unblock` |
| Beobachten | `/monitor`, `/restrict`, aufheben mit `/unmonitor` oder `/unrestrict` |
| Ankündigung und Anheften | `/announce <Text>` mit den Farbvarianten, `/pin <Text>` (20 Minuten), `/unpin` |
| Chat-Modi | `/slow [Sekunden]`, `/followers [Mindestdauer]`, `/subscribers`, `/emoteonly`, `/uniquechat`, jeweils mit `…off` zum Ausschalten |
| Kanal | `/shield`, `/shieldoff`, `/shoutout <Kanal>`, `/raid <Kanal>`, `/unraid`, `/commercial [Sekunden]`, `/marker [Beschreibung]` |
| Rollen | `/mod`, `/unmod`, `/mods`, `/vip`, `/unvip`, `/vips` |
| Dein Konto | `/w <Name> <Text>`, `/color <Farbe>`, `/me <Text>` |

Twitch nimmt solche Befehle nicht mehr aus dem Chat an, deshalb führt die App sie selbst über dein verbundenes Konto aus.

- **Nur mit dem Kanal-Konto:** Rollen und Werbung. Raid und Markierung gehen in der Regel auch nur damit.
- **Werbung** läuft nur, während du live bist, und nur bei Affiliates und Partnern.
- **Flüstern** verlangt eine bestätigte Telefonnummer. Twitch meldet nicht, ob die Nachricht ankommt.
- **Fehlende Rechte:** Die App nennt das Recht, das dem Token fehlt. Erzeuge dann unter *Einstellungen, Konten* ein neues Token.

`/delete`, `/poll`, `/prediction`, `/usercard` und `/gift` gibt es in der App nicht, ebenso wenig 7TV-Befehle. Ein unbekannter oder unvollständiger Befehl wird nie in den Chat geschrieben.

**Lokale Replays:** `!clip` speichert nur dann zusätzlich auf deinem Rechner, wenn du das unter *Einstellungen, OBS* einschaltest; ab Werk dürfen das nur Moderatoren. Für alle Auslöser aus dem Chat gilt höchstens ein Save pro Minute, und unter 5 GB freiem Platz wird nicht gespeichert.

Regeln gefahrlos testen: Öffne **Testen** auf der Moderationsseite, tippe eine Nachricht wie `https://twitch.tv/test` und sieh, welche Regel reagieren würde. Zu Twitch wird nichts gesendet.

<details>
<summary><b>Die Moderation greift nicht ein</b></summary>

| Das siehst du | Ein-Schritt-Fix |
|---|---|
| Eine Regel reagiert nie | Mods und Streamer sind ausgenommen. Mit einem normalen Zuschauer-Konto oder im Test-Tab prüfen |
| Der **Verlauf** zeigt fehlgeschlagene Aktionen | Dem Token fehlen Moderations-Scopes. Neuen Token mit den Moderations-Scopes erzeugen |
| Zu viele Löschungen | Grenzwerte erhöhen oder die Eskalationsleiter einschalten, damit einzelne Ausrutscher mild bleiben |

</details>

---

## 7. Ton: Soundboard, Stimme, Songs

**Soundboard.** Füge MP3-, WAV- oder FLAC-Dateien hinzu, stelle die Lautstärke ein und verknüpfe einen Sound mit einer Kanalpunkte-Belohnung. Die Dateien werden in den App-Ordner kopiert.

**Stimme (Sprachausgabe).** Öffne *Einstellungen, TTS*. Wähle einen Anbieter: Systemstimme (braucht `espeak-ng`), ElevenLabs, Piper oder die Web-Stimmen deines Systems. Damit die Stimme zu OBS geht, richte auf der **Overlay**-Seite die Audioquelle **Cactus** ein und schalte unter *Einstellungen, Audio* das OBS-Routing an. Zuschauer nutzen `!tts <Text>`. Vor dem Vorlesen prüft die App die fertige Ansage mit den aktuellen Wortregeln. Steht ein gesperrtes Wort im Anzeigenamen oder wurde es erst nach dem Einreihen ergänzt, wird nichts vorgelesen. Ein schon bekanntes Wort im Nachrichtentext schneidet sie wie bisher heraus. Die Zeichengrenze gilt für die Ansage samt Name.

**Song-Wünsche.** Öffne *Einstellungen, Song-Wünsche* und stelle die Wiedergabe auf OBS. Richte auf der Overlay-Seite die Quelle **Musik** ein. Zuschauer nutzen `!sr <YouTube-Link>`. Ist OBS zu, warten die Songs in der Warteschlange. Je Zuschauer prüft die App einen Wunsch nach dem anderen, insgesamt höchstens fünf gleichzeitig.

<details>
<summary><b>Kein Ton</b></summary>

| Das siehst du | Ein-Schritt-Fix |
|---|---|
| Die Stimme ist unter Linux stumm | `sudo apt install espeak-ng` |
| „audio overlay pairing failed“ | Den Gateway auf der Overlay-Seite starten und die Audioquelle neu einrichten |
| Web-Stimmen scheitern auf dem OBS-Weg | Web-Stimmen lassen sich nicht an OBS senden. Anderen Anbieter wählen |
| Text wird abgelehnt | Er ist zu lang. Die Grenze lehnt ab, sie kürzt nie |
| Musik liegt auf der VOD-Spur | Die Musikquelle in den Erweiterten Audioeigenschaften auf eine eigene Spur legen |

</details>

---

## 8. Stream Deck und OpenDeck

```sh
npm run build --workspace=@cactus/streamdeck
```

1. Installiere den ganzen Ordner `integrations/streamdeck/com.cactusstreambot.deck.sdPlugin`. Für OpenDeck unter Linux verlinkst du ihn: `ln -s "$PWD/integrations/streamdeck/com.cactusstreambot.deck.sdPlugin" ~/.config/opendeck/plugins/` und startest OpenDeck neu (es braucht Node 20 oder neuer im Pfad).
2. In der App *Einstellungen, Lokale Steuerung & Geräte* öffnen, dein Deck wählen und **Jetzt koppeln** drücken.
3. Gib den angezeigten Code samt Port (zum Beispiel `ABCD-EFGH:18455`) innerhalb von fünf Minuten im Property Inspector der Taste ein.

Aktionen: Clip, Marker, Shoutout, Sound, Szene und deine eigenen **Aktions**-Ketten. App und Deck-Software müssen auf demselben PC laufen.

### Handy-Fernsteuerung

Unter *Einstellungen, Lokale Steuerung & Geräte, Handy-Fernsteuerung* löst du von deinem Handy im Heimnetz einen Sound, einen Clip oder einen Marker aus.

1. Schalte unter **Was das Handy darf** Sounds und/oder Clips und Marker ein (alles ist standardmäßig aus).
2. Prüfe die Adresse (die App schlägt die gefundene vor) und drücke **Einschalten**.
3. Drücke **Handy koppeln** und scanne den QR-Code mit der Handy-Kamera, oder öffne die angezeigte Adresse und tippe den Code ein.
4. Mit **Beenden** oder **Alle beenden** meldest du Geräte ab, mit **Ausschalten** stoppst du die Fernsteuerung.

Die Verbindung ist **nicht verschlüsselt**: nutze sie nur im eigenen WLAN. Nach jedem App-Start ist sie aus. Szenen und Aktionen lassen sich vom Handy aus nicht starten.

---

## 9. Backup und Sicherheit

- *Einstellungen, Backup* erstellt eine Sicherung. Eine Sicherung mit Zugängen braucht ein Passwort mit mindestens 12 Zeichen.
- *Einstellungen, App-Sicherheit* setzt ein App-Passwort, das deine Zugänge auf der Platte verschlüsselt. Ohne es liegen sie in einfacher Form dort (die Dateien sind aber nur für deinen Benutzer lesbar).
- Vollständig wiederhergestellt werden nur Sicherungen, die diese Installation selbst signiert hat. Sicherungen ohne oder mit älterer Signatur (auch alle, die vor dem Update vom 27.11.2026 entstanden sind) bringen nur Inhalte und Darstellung zurück: Zugänge, Kanal, Adressen, Berechtigungen und Moderationsregeln bleiben, wie sie sind, importierte Aktionen sind ausgeschaltet. Erstelle nach dem Update eine neue Sicherung.

### Updates

Nach der Einrichtung sucht der Bot beim Start auf GitHub nach Updates. Unter Einstellungen → Support & Über kannst du die Startprüfung und Alpha-Versionen einzeln abschalten oder manuell suchen. Ab alpha.11 warten beide Suchwege, bis du den passwortgeschützten Tresor entsperrst. Bei „Später“ bleibt die Suche aus, bis du ihn entsperrst.

Beim Wechsel von alpha.8 bis alpha.10 entsperrst du zuerst den Tresor. Verdeckt der Update-Dialog die Passwortabfrage, schließe ihn mit dem X und suche nach dem Entsperren erneut.

AppImage und Windows Portable installieren signierte Updates erst nach deiner Bestätigung und starten neu. Debian-Pakete aktualisierst du manuell.

---

## Tastenkürzel

Drücke überall **Strg+K** (auf dem Mac Cmd+K), um die Befehlspalette zu öffnen. Tippe eine Seite, einen Einstellungs-Bereich oder den Namen einer Aktion und drücke Enter. „Aktion ausführen: ...“ führt die Aktion wirklich aus; eine Meldung zeigt das Ergebnis.

| Tasten | Wirkung |
|---|---|
| **Strg/Cmd+K** | Befehlspalette (geht auch beim Tippen in einem Feld) |
| **?** | Kürzel-Liste (nicht beim Tippen in einem Feld) |
| **Strg/Cmd+1 bis 9** | Seiten in der Reihenfolge der Seitenleiste öffnen |
| **Strg/Cmd+,** | Einstellungen |
| **Strg/Cmd+Umschalt+T** | Hell und Dunkel wechseln |
| **Strg/Cmd+Umschalt+L** | Streamer-Modus ein oder aus |

Die Kürzel sind im Einrichtungsassistenten und bei offenem Dialog aus.

---

## Statistik

Öffne **Statistik** (Strg/Cmd+6 bei der Standard-Seitenleiste), um auf deine Streams zurückzuschauen: Dauer, Spitze und Durchschnitt der Zuschauer, neue Follower, Abos, Bits und Raids, dazu je Stream eine Zuschauer-Kurve sowie deine häufigsten Befehle und Belohnungen. Wähle 7 Tage, 30 Tage oder alles Gespeicherte.

- Zuschauerzahlen werden einmal pro Minute gemessen, solange ein Stream läuft. Streams von vor dieser Funktion haben keine Kurve und sagen das.
- Der Verlauf reicht so weit zurück, wie es *Einstellungen, Sicherheit* erlaubt (30, 90 oder 180 Tage).
- „Zuschauer mit den meisten Punkten“ sortiert nach verdienten Treuepunkten. Chatnachrichten werden nicht gezählt.

---

## Ein-Schritt-Fixes

| Problem | Fix |
|---|---|
| Nach einem Update geht nichts | App neu starten; noch einmal **In OBS einrichten** drücken |
| Der Chat antwortet doppelt | Zweiten Bot oder zweite App-Kopie schließen |
| Overlay-URL ist durchgesickert | Bei der Quelle **Neue URL erzeugen** drücken und in OBS einfügen |
| Logs gesucht | *Einstellungen, Support & Über*, dann **Öffnen** neben *Logs* |

Immer noch hängen? Eröffne ein Issue auf GitHub mit dem Log-Ausschnitt (vorher Tokens entfernen).
