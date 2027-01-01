# Funktionen

Was CactusStreamBot V3 heute kann, je Bereich, und was noch nicht.
Zurück zur [README](../README.de.md) · English: [Features](FEATURES.md)

Stand: **Alpha** (`3.0.0-alpha.12`). Entwickelt und getestet unter Linux.

## Chat und Befehle

- Twitch-Chat mit Emotes (7TV und BTTV) und Twitch-GIFs, Moderation direkt im Chat, Eingabefeld und Pop-out-Fenster. YouTube kommt später (siehe „Noch nicht“).
- Der Kanalname im Chat-Kopf öffnet den Twitch Stream Manager des verbundenen Chat-Kanals. Twitch verwendet dabei die Anmeldung im gewählten Browser.
- Eigene Befehle mit Rollen, Cooldown pro Zuschauer, Aliasen, Import und Export sowie einem Simulator, der nichts sendet.
- Timer mit Intervall, Startverzögerung, Zufallsverzögerung, Mindestzahl an Chat-Nachrichten und „nur wenn live“.
- Variablen: `{user}`, `{touser}`, `{random}`, `{followage}`, `{uptime}`, `{game}`, `{title}`, `{viewers}`, `{points}`, `{count}`, `{text}`, `{channel}`.
- Eingebaute Befehle, die du ausschalten oder einschränken kannst: `!clip`, `!marker`, `!replay`, `!so`, `!raid`, `!unraid`, `!roulette`, `!duell`, `!accept`, `!redeem`, `!vote`, `!watchtime`, `!quote`, `!permit`; bearbeitbar: `!uptime`, `!followage`, `!lurk`, `!points`, `!top`, `!game`, `!coinflip`.
- Der Bot entfernt ein führendes `/` oder `.` aus Antworten mit Zuschauertext, ein Zuschauer kann ihn also keine Chat-Befehle ausführen lassen.

## Aktionen (eigene Abläufe)

- Eine Kette ohne Code: ein **Auslöser**, einfache **Bedingungen**, bis zu 12 **Schritte**. Beispiel: Bei 500 Bits einen Sound abspielen, dem Zuschauer im Chat danken und einen Zähler erhöhen.
- Auslöser: ein Chat-Befehl, ein Twitch-Ereignis (Follow, Sub, Resub, Geschenk-Abos, Bits, eingehender Raid, Kanalpunkte-Belohnung, Stream live oder offline), ein Timer oder nur von Hand.
- Bedingungen: Mindestrolle, nur wenn live, Wahrscheinlichkeit in Prozent, Abklingzeit je Zuschauer und für alle.
- Schritte: Chat-Nachricht, Sound, Alert, OBS-Szene, Sprachausgabe, Zähler, Warten (bis 30 Sekunden), Discord-Nachricht.
- Benannte Zähler (`{counter:tode}`), die Neustarts überleben und im Backup stehen.
- Ein Test-Knopf führt die Kette wirklich aus; ein Protokoll zeigt jeden Schritt und jeden Fehler seit dem App-Start. Eine Stream-Deck-Taste kann jede Aktion auslösen.
- Sicherheit: kein Code und keine Web-Abfragen; ein fehlschlagender Schritt hält die Kette nicht an; alle Aktionen zusammen senden höchstens 6 Chat-Nachrichten in 30 Sekunden; ein schon vergebener Befehlsname wird abgelehnt.

## Moderation

- Regelarten: Großbuchstaben, Links (Erlaubt- und Blocklisten), Wort-Blockliste, Wort-Freigabeliste, wiederholte Nachrichten, Emote-Flut, Symbole, Nachrichtenlänge.
- Aktionen: löschen, Timeout, Bann. Optional eine Eskalationsleiter mit Rücksetz-Zeit. `!permit <Name>` erlaubt einem Zuschauer für eine Weile Links.
- Schutz vor Bot-Wellen (viele Konten, gleicher Text) mit Konto-Alter und Ähnlichkeit.
- Twitch-Seite: AutoMod-Warteschlange und -Stufen, Entbannungsanträge, Shield Mode, Chat-Modi, Ankündigungen.
- Verlauf und ein Test-Tab, der Twitch nie kontaktiert.

## Community

- Punkte und Shop, Rangliste, Watchtime.
- Gewinnspiele mit Stichwort-Teilnahme, Nur-Abonnenten-Option und Antwort-Frist für Gewinner.
- Umfragen: lokale per Chat und offizielle von Twitch. Vorhersagen: offizielle von Twitch (Affiliate und Partner).
- Ziele, Subathon-Timer, Session-Recap, Hype-Train-Anzeige.

## Overlays (OBS-Browserquellen)

- 20 Quellen über einen lokalen Gateway: Alerts, Hype Train, Chat, Song-Queue, Community, Kanalpunkte, Session-Recap, Shoutout, ausgehender Raid, Werbepause, Stream-Infos, Clip-Replay, Subathon, Ziele, Umfragen und Vorhersagen, Emote Gigantify, Ko-fi, Audio-Visualizer, Musik und TTS-Audio.
- 7 Themes (Neon, Soft, Retro, Glass, Minimal, Broadcast, Seasonal) plus Extra-Looks für einzelne Overlays, Akzentfarbe, Skalierung, Position, Jahreszeit und Dauer. Eine Live-Galerie zeigt jedes Theme mit Beispieldaten.
- Jedes Overlay mit Bild hat einen Knopf **Testalarm senden**, der Beispieldaten in OBS zeigt. Overlays mit laufenden Werten (Ziele, Subathon, Umfrage, Recap, Stream-Info, Chat, Song-Queue und mehr) zeigen nach 12 Sekunden wieder deine echten Werte. Musik und Audio-Player haben kein Bild, teste sie mit Soundboard und Sprachausgabe.
- Alerts für Follow, Sub, Resub, Geschenk-Abo, Bits, Raid, Kanalpunkte, Hype Train, Werbepause und Shield Mode, jeweils mit Text, Sound, Bild, einem WebM-Video (auf Wunsch ohne Karte), Dauer und eigener Akzentfarbe. Während des Streams kannst du Alerts anhalten, den laufenden überspringen oder die Warteschlange leeren.
- Ein Klick legt die OBS-Quellen an und aktualisiert sie.

## Statistik

- Eine Statistik-Seite listet deine Streams mit Dauer, Spitze und Durchschnitt der Zuschauer, neuen Followern, Abos, Bits und Raids, dazu je Stream eine Zuschauer-Kurve sowie häufigste Befehle und Belohnungen. Summen für 7 Tage, 30 Tage oder alles Gespeicherte.
- Nur echte gespeicherte Daten: Zuschauerzahlen werden einmal pro Minute gemessen, solange ein Stream läuft (ältere Streams haben keine und sagen das). Der Verlauf folgt deiner Aufbewahrungs-Einstellung.

## Ton

- Soundboard mit Kategorien, Lautstärke pro Sound und Kanalpunkte-Verknüpfung.
- Sprachausgabe: Systemstimme (`espeak-ng`), ElevenLabs, Piper und Web-Stimmen; Chat, Bits, Re-Subs und Kanalpunkte können sie auslösen. Unter Windows sind die Web-Stimmen voreingestellt (die Stimmen von Windows); sie laufen über den PC-Ton, nicht über die OBS-Quelle.
- Song-Wünsche von YouTube mit Freigabe-Warteschlange, abgespielt über eine OBS-Quelle auf eigener Tonspur.
- Unter Linux mit COSMIC kannst du die [Chromium-Anbindung](../integrations/chromium-music/README.md) separat einrichten. Die Wiedergabe läuft dann über Desktop-Audio. Bei erkannter Werbung wartet die aktualisierte Anbindung bis zu zwei Minuten. Nach einem blockierten Start öffnet „Play“ einen neuen Wiedergabeversuch.

## Geräte und Anbindungen

- OBS über obs-websocket 5: verbinden, Szenen, Replay-Puffer, Statistik, Quellen anlegen.
- Stream-Deck- und OpenDeck-Plugin: Clip, Marker, Shoutout, Sound, Szene.
- Elgato Key Light und Ulanzi TC001/TC53 im lokalen Netz.
- Discord-Webhook für Go-Live- und Gewinnspiel-Ereignisse.
- Handy-Fernsteuerung im Heimnetz: per QR-Code koppeln, dann Sounds, Clips und Marker vom Handy auslösen. Standardmäßig und nach jedem App-Start aus; nur private Adressen, einmaliger Kopplungscode, Geräte jederzeit abmeldbar, Protokoll jedes Befehls. Die Verbindung ist nicht verschlüsselt: nur im eigenen, vertrauenswürdigen Heimnetz nutzen, nicht in öffentlichen oder geteilten Netzen (Hotel, Event, Büro).

## Creator-Schnellzugriff

- Optionales Dashboard-Widget über **Widgets verwalten**. In **Einstellungen → Lokale Steuerung & Geräte → Creator-Schnellzugriff** legst du deine Ziele an und bringst sie in die gewünschte Reihenfolge.
- Vorlagen für Discord, Instagram, X/Twitter, Twitch Stream Manager und YouTube Studio. Eigene HTTPS-Links und lokal ausgewählte Programme lassen sich ergänzen. Posts und Uploads erledigst du auf der geöffneten Website.
- Die App bietet erkannte Discord- und Browserinstallationen an. Einen anderen Programmpfad wählst du im Dateidialog. Webziele können die Browser-Vorgabe übernehmen oder einen anderen Browser nutzen. Ist der gewählte Browser nicht verfügbar, bleibt das Ziel geschlossen.
- Einträge und Programmfreigaben bleiben auf dieser Installation. Separat für jede Plattform abnehmen: Installationserkennung, Programmstart, Browserwahl und Fehler bei fehlender Datei. Die [Generalprobe](GENERALPROBE_CHECKLISTE.md) führt diese Fälle getrennt von der Live-Abnahme auf.

## Datenschutz und Sicherheit

- Lokal zuerst: kein Cloud-Konto, keine Telemetrie.
- Zugänge lassen sich mit einem App-Passwort schützen (Argon2id und AES-256-GCM). Datenordner und Datenbank haben unter Linux private Dateirechte.
- Overlay-URLs tragen ein Token je Quelle; der Gateway lauscht nur auf `127.0.0.1`, prüft den Host-Header und bremst falsche Tokens aus.
- Backups, mit Zugängen nur, wenn du ein Passwort mit mindestens 12 Zeichen setzt.
- Oberfläche in DE und EN, heller und dunkler Modus, bedienbar per Tastatur und Screenreader.
- Tastenkürzel und eine Befehlspalette (**Strg/Cmd+K**): zu jeder Seite oder jedem Einstellungs-Bereich springen, Theme oder Streamer-Modus wechseln und eine eingeschaltete Aktion ausführen. **?** zeigt die Liste.

## Noch nicht

- Nach der Einrichtung sucht der Bot beim Start auf GitHub nach Updates. Unter Einstellungen → Hilfe & Diagnose kannst du die Startprüfung und Alpha-Versionen einzeln abschalten oder manuell suchen. Ab alpha.11 warten beide Suchwege, bis du den passwortgeschützten Tresor entsperrst. Bei „Später“ bleibt die Suche aus, bis du ihn entsperrst. AppImage und Windows Portable installieren signierte Updates erst nach deiner Bestätigung und starten neu. Debian-Pakete aktualisierst du manuell.
- Für Windows gibt es eine portable Version ohne Installer (alle Daten im Unterordner `data`), unter Windows 11 in einer virtuellen Maschine geprüft (auch mit einem echten OBS 33), dort noch nicht mit Twitch oder Stream Deck. Der Autostart ist wählbar (Einstellungen, Darstellung) und zieht beim Verschieben des Ordners mit. macOS wird noch nicht unterstützt.
- Keine Skripte oder Web-Abfragen als Variablen. Aktionen haben keine Verzweigungen oder Schleifen und keinen grafischen Ablaufplan.
- YouTube ist in dieser Alpha gesperrt („Kommt später“): Es lässt sich weder in der Ersteinrichtung noch unter Konten & Plattformen verbinden, und der YouTube-Livechat startet nicht. Der Fokus liegt zuerst auf Twitch. Song-Wünsche per YouTube-Link bleiben verfügbar. YouTube kann bei der Wiedergabe eine Anmeldung verlangen.
- Eigene Cloud-Adressen blockt die Sicherheitsrichtlinie der App; die optionale Server-Edition gibt es noch nicht, Cloud-Sync hat also kein Gegenstück.
- Ko-fi-Ereignisse können noch nicht ankommen (die App hat keinen Webhook-Empfänger); das Ko-fi-Overlay zeigt nur dein Widget.
- Stream-Deck-Tasten sind über OpenDeck unter Linux bestätigt, nicht mit Elgatos eigener Software. Das Elgato Key Light ist unter Linux mit dem echten Gerät getestet.
- OBS auf einem anderen PC wird nicht unterstützt (nur localhost).
