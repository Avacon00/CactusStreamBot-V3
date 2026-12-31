<p align="center">
  <img src="app-icon.png" width="96" alt="CactusStreamBot Logo">
</p>

<h1 align="center">CactusStreamBot V3</h1>

<p align="center">
  <b>Dein Streaming-Kontrollzentrum, direkt auf deinem PC.</b><br>
  Twitch-Chat, Befehle, Moderation, 20 OBS-Overlays, Sprachausgabe, Soundboard und Song-Wünsche in einer schnellen Desktop-App.<br>
  Kein Server. Kein Abo. Deine Daten bleiben bei dir.
</p>

<p align="center">
  <img alt="Status: Alpha" src="https://img.shields.io/badge/Status-Alpha-e0a030">
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-24c8db">
  <img alt="Rust" src="https://img.shields.io/badge/Rust-1.95%2B-b7410e">
  <img alt="Linux und Windows" src="https://img.shields.io/badge/Linux%20%C2%B7%20Windows-Desktop-4c8c4a">
  <img alt="Deutsch und Englisch" src="https://img.shields.io/badge/UI-DE%20%C2%B7%20EN-6f568a">
</p>

<p align="center"><a href="README.md">English</a> · <b>Deutsch</b></p>

<p align="center">
  <img src="docs/media/de/hero.webp" alt="Das CactusStreamBot-Dashboard im dunklen und hellen Modus" width="900">
  <br><sub>Dunkler und heller Modus. Alle Screenshots zeigen erfundene Beispieldaten.</sub>
</p>

## Warum es dir gefällt

- **Lokal zuerst.** Chat, Regeln, Punkte und Einstellungen liegen in einer Datenbank auf deinem PC, mit privaten Dateirechten. Online-Dienste wie ElevenLabs-Stimmen nutzt die App nur, wenn du sie wählst. Schütze deine Zugänge mit einem App-Passwort (Argon2id + AES-256-GCM).
- **20 OBS-Browserquellen, 7 Themes.** Alerts, Hype Train, Chat, Umfragen, Ziele, Subathon, Song-Queue und mehr. Such dir in der Live-Galerie einen Look aus, kopiere eine URL, fertig. Die App kann die OBS-Quellen sogar für dich anlegen.
- **Ein Chat-Schutz, der mitwächst.** Großbuchstaben, Links, Wortlisten, wiederholte Nachrichten, Emote-Flut, Symbolwände, eine Eskalationsleiter (löschen, dann 1 Min., 10 Min., 1 Std.) und `!permit <Name>`, damit ein Zuschauer eine Minute lang Links posten darf.
- **Befehle und Aktionen ohne Code.** Eigene Befehle und Timer mit Variablen (`{user}`, `{followage}`, `{random}` ...), dazu `!quote`, `!uptime`, `!followage`, `!lurk`, Gewinnspiele, Umfragen und ein Punkte-Shop. Auf der Seite **Aktionen** baust du eigene Ketten aus Auslöser, Bedingungen und Schritten (Sound, Alert, Chat, OBS-Szene, Zähler).
- **Ton für deinen Stream.** Soundboard mit Kanalpunkte-Verknüpfung, Sprachausgabe (Systemstimme, ElevenLabs, Piper) und YouTube-Song-Wünsche, die über eine OBS-Quelle laufen.
- **Steuerung per Knopfdruck.** Stream-Deck- und OpenDeck-Tasten für Clip, Marker, Shoutout, Sound und Szene.

## So sieht es aus

| Dunkel | Hell |
|---|---|
| <img src="docs/media/de/dark/dashboard.webp" alt="Dashboard, dunkel"> | <img src="docs/media/de/light/dashboard.webp" alt="Dashboard, hell"> |
| <img src="docs/media/de/dark/overlays-gallery.webp" alt="Overlay-Theme-Galerie, dunkel"> | <img src="docs/media/de/light/overlays-gallery.webp" alt="Overlay-Theme-Galerie, hell"> |
| <img src="docs/media/de/dark/moderation.webp" alt="Moderation mit Eskalationsleiter, dunkel"> | <img src="docs/media/de/light/moderation.webp" alt="Moderation mit Eskalationsleiter, hell"> |

<p align="center">
  <img src="docs/media/overlay-themes.webp" alt="Derselbe Alert in allen sieben Overlay-Themes" width="760"><br>
  <sub>Derselbe Alert in sieben Themes. Overlays sind immer dunkel und transparent, gemacht für deinen Stream.</sub>
</p>

<details>
<summary><b>Weitere Screenshots</b></summary>
<br>

| Dunkel | Hell |
|---|---|
| <img src="docs/media/de/dark/actions.webp" alt="Aktionen: eigene Abläufe, dunkel"> | <img src="docs/media/de/light/actions.webp" alt="Aktionen: eigene Abläufe, hell"> |
| <img src="docs/media/de/dark/commands.webp" alt="Chat-Befehle, dunkel"> | <img src="docs/media/de/light/commands.webp" alt="Chat-Befehle, hell"> |
| <img src="docs/media/de/dark/community.webp" alt="Community: Gewinnspiel und Umfrage, dunkel"> | <img src="docs/media/de/light/community.webp" alt="Community: Gewinnspiel und Umfrage, hell"> |
| <img src="docs/media/de/dark/soundboard.webp" alt="Soundboard, dunkel"> | <img src="docs/media/de/light/soundboard.webp" alt="Soundboard, hell"> |
| <img src="docs/media/de/dark/overlays.webp" alt="Overlay-Quellen, dunkel"> | <img src="docs/media/de/light/overlays.webp" alt="Overlay-Quellen, hell"> |

<img src="docs/media/overlay-set.webp" alt="Sechs verschiedene Overlays" width="760">

</details>

## Schnellstart

**1. Installieren.** Hol dir die neueste Alpha von der [Releases-Seite](https://github.com/Avacon00/CactusStreamBot-V3/releases). **Sie startet bei null:** keine Konten, keine Daten, keine Einstellungen. Beim ersten Start öffnet sich der Einrichtungsassistent, und du kannst direkt loslegen.

| System | Download | So geht's |
|---|---|---|
| Linux (Debian, Ubuntu) | das `.deb` | `sudo apt install ./CactusStreamBot_*_amd64.deb` |
| Linux (alle) | das `.AppImage` | `chmod +x CactusStreamBot_*.AppImage`, dann starten |
| Windows 10 / 11 | das portable `.zip` | Das ganze ZIP entpacken, `CactusStreamBot.exe` starten. Ohne Installer: Einstellungen, Zugänge, Sounds und Sicherungen bleiben im Ordner `data` daneben, es läuft also auch vom USB-Stick. Die App ist nicht signiert, Windows warnt deshalb eventuell („Der Computer wurde durch Windows geschützt“): *Weitere Informationen*, dann *Trotzdem ausführen*. Braucht WebView2 (in Windows 11 enthalten). Autostart ist optional unter *Einstellungen, Darstellung*. |

Vergleiche den Download mit `SHA256SUMS` von derselben Seite. Zum Aktualisieren lädst du die neue Version herunter und installierst sie über die alte (Windows: das neue ZIP über den alten Ordner entpacken, `data` bleibt erhalten).

**Alpha.11** wartet bei aktivem Passwortschutz mit der Update-Suche, bis du den Tresor entsperrt hast. Das gilt auch für die manuelle Suche.

**Alpha.10** prüft Twitch-Verbindungsziele und Befehle von Handy und Stream Deck strenger. Lange Chatnachrichten und Platzhalter werden effizienter verarbeitet.

**Alpha.9** korrigiert Wochenbackups nach dem Entsperren, gleichzeitige Erstexporte und den Umgang mit vorhandenen Zugangsdaten beim Wiederherstellen. Prüfe ältere Sicherungen vor der Nutzung. Schlägt die Prüfung fehl, erstelle eine neue Sicherung aus dem ursprünglichen Profil.

Ab alpha.8 sucht der Bot nach abgeschlossener Einrichtung beim Start auf GitHub nach neuen Versionen. Unter Einstellungen → Support & Über kannst du die Startprüfung und Alpha-Versionen einzeln abschalten oder manuell suchen. AppImage und Windows Portable installieren signierte Updates nach Bestätigung und starten neu. Debian-Pakete aktualisierst du manuell.

Von alpha.7 auf alpha.8 ist noch ein manueller Wechsel nötig. Die optionale [Chromium-Anbindung](integrations/chromium-music/README.md) wird separat aktualisiert.

<details>
<summary>Stattdessen selbst bauen</summary>

```sh
git clone https://github.com/Avacon00/CactusStreamBot-V3.git
cd CactusStreamBot-V3
npm ci
npm run tauri dev
```

Optional: Kopiere `.env.example` nach `.env`, um Build-Variablen zu setzen, zum Beispiel eine voreingestellte Twitch-Client-ID.

Du brauchst Node.js ab 22.22 und Rust ab 1.95. Unter Debian/Ubuntu:

```sh
sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev libxdo-dev libssl-dev librsvg2-dev
sudo apt install espeak-ng   # optional: lokale Sprachausgabe
```

Unter Windows brauchst du WebView2 (in Windows 11 enthalten) und die Rust-Werkzeuge. Mehr in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
</details>

**2. Twitch verbinden.** Beim ersten Start öffnet sich der Einrichtungsassistent. Wähle *Twitch* und drücke **Device-Code anfordern**, oder füge unter *Einstellungen, Konten & Plattformen* einen Token von [twitchtokengenerator.com](https://twitchtokengenerator.com) ein. Dann **Testen**.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/de/dark/wizard.webp">
    <img src="docs/media/de/light/wizard.webp" alt="Der Einrichtungsassistent beim ersten Start: Wähle die Plattformen, die du nutzt" width="760">
  </picture>
  <br><sub>Der Einrichtungsassistent beim ersten Start. YouTube ist in dieser Alpha noch nicht verfügbar.</sub>
</p>

**3. Overlays in OBS einfügen.** Öffne **Overlay**, wähle eine Quelle, drücke **OBS-Daten kopieren** und füge sie in OBS als neue *Browserquelle* ein. Oder verbinde OBS unter *Einstellungen, OBS* und drücke **In OBS einrichten**: Die App legt die Quelle für dich in der aktiven Szene an. Für weitere Szenen kopierst du sie in OBS und nimmst **Referenz einfügen**.

Hakt es irgendwo? In der [Schritt-für-Schritt-Anleitung](docs/GUIDE.de.md) steht für jedes übliche Problem ein Ein-Schritt-Fix.

## Anleitungen und Doku

| | |
|---|---|
| **[Anleitung](docs/GUIDE.de.md)** | Einrichtung Schritt für Schritt, mit aufklappbaren Lösungen und kopierfertigen Befehlen |
| **[Interaktive Anleitung](docs/guide/index.html)** | Eine Offline-HTML-Seite: Checkliste mit gespeichertem Fortschritt, Kopier-Knöpfe, Suche „Was hakt?“. Nach dem Klonen im Browser öffnen |
| [Funktionen](docs/FEATURES.de.md) | Was die App kann, je Bereich, und was noch nicht |
| [Sicherheit](docs/SECURITY.md) | Wo Geheimnisse liegen, App-Passwort, Backups |
| [Entwicklung](docs/DEVELOPMENT.md) | Bauen, testen, Projektaufbau (englisch) |
| [Architektur](docs/ARCHITECTURE.md) | Wie die Teile zusammenspielen |

## Stand

CactusStreamBot V3 ist in **Alpha** (`3.0.0-alpha.11`). Entwickelt und getestet wird unter Linux. Chat-Antworten, die Twitch-Ereignisabos, Probe-Alerts in OBS und Stream-Deck-Tasten (über OpenDeck) sind an einem echten Aufbau bestätigt. Die portable Windows-Version ist unter Windows 11 in einer virtuellen Maschine geprüft (Einrichtung, Sounds, Overlays, Sicherungen, Verschieben des Ordners, echtes OBS 33), dort noch nicht mit Twitch oder Stream Deck; macOS wird noch nicht unterstützt. Das Elgato Key Light ist unter Linux mit dem echten Gerät getestet. Die ehrliche Liste steht in den [Funktionen](docs/FEATURES.de.md).

## Lizenz

Copyright (c) 2026 Avacon00. **Alle Rechte vorbehalten.** Du darfst die veröffentlichten Programme kostenlos für deine eigenen Streams und Kanäle herunterladen und nutzen. Der Quellcode ist zur Ansicht einsehbar; über diese Nutzung hinaus wird keine Lizenz zum Kopieren, Ändern, Weitergeben oder Verkaufen der Software oder ihres Quellcodes erteilt. Ohne Gewährleistung, „wie sie ist“. Volltext: [LICENSE](LICENSE).
