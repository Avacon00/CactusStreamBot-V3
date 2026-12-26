# Chromium-Musik für COSMIC

Optionale lokale Erweiterung für CactusStreamBot V3 unter Linux. Der Bot steuert über seinen Musikkanal ein eigenes YouTube-Fenster in Ungoogled Chromium. Die Erweiterung liest Wiedergabestatus und Titel über MPRIS, regelt den neuen Stereo-Audiostream über PulseAudio und schließt das zugehörige Fenster über COSMIC. Sie ist separat vom AppImage installierbar.

## Voraussetzungen

- COSMIC unter Wayland, systemd-Benutzersitzung, Python 3 mit PyGObject, Gio und AT-SPI (gir1.2-atspi-2.0), pactl und Flatpak mit io.github.ungoogled_software.ungoogled_chromium im Standardprofil
- Zum Bauen werden ein C-Compiler, curl, sha256sum, pkg-config, wayland-scanner, wayland-protocols und die Wayland-Client-Entwicklungsdateien benötigt. Das Skript lädt zwei festgelegte COSMIC-Protokolldateien und prüft ihre SHA-256-Summen.
- Der lokale Bot läuft als cactusstreambot-v3.service mit dem Gateway auf Port 18455.

## Einrichtung

Aus diesem Verzeichnis im Benutzerkonto ausführen. Für die geheime Eingabe nur den Wert des token-Parameters der Musikquellen-URL verwenden. Den Schlüssel lokal behalten.

```bash
./build.sh
dest="$HOME/.local/share/cactus-chromium-music"
units="$HOME/.config/systemd/user"
install -d -m 700 "$dest" "$units/cactusstreambot-v3.service.d"
install -m 600 bridge.py mpris.py youtube_start.py "$dest/"
install -m 755 build/nativewin "$dest/"
install -m 644 cactus-chromium-music.service "$units/"
install -m 644 40-chromium.conf "$units/cactusstreambot-v3.service.d/"
(umask 077; read -rs -p 'Musik-Token ' key && test -n "$key" && printf '%s' "$key" > "$dest/token")
systemctl --user daemon-reload
```

1. In OBS die bisherige Musik-Browserquelle ausblenden und das Schließen bei Inaktivität aktivieren. Sonst kann sie den Musikkanal weiter belegen. Desktop-Audio muss das Wiedergabegerät von Chromium erfassen. Andere Cactus-Quellen bleiben aktiv.
2. Im Bot unter Einstellungen → Musik-Anzeige die **OBS-Musikquelle** als Wiedergabeziel wählen. Das App-Fenster verwendet einen eigenen Player.
3. Bei laufendem Bot einmal `systemctl --user start cactus-chromium-music.service` ausführen. Bei folgenden Bot-Starts übernimmt das die systemd-Konfiguration.
4. Offline einen Song freigeben, Pause und Fortsetzen prüfen und den Pegel von Desktop-Audio kontrollieren. Beim Überspringen sollte das Musikfenster schließen. Status über `journalctl --user -u cactus-chromium-music.service -n 20` prüfen.

## Grenzen und Rückkehr zur OBS-Quelle

Desktop-Audio enthält auch andere Systemtöne und gegebenenfalls YouTube-Werbung. Es gibt keine getrennte Musikspur. Eine Anmeldeaufforderung, ein langer Vorspann oder abweichende Titel können die Erkennung verzögern. Bei mehreren gleichzeitig gestarteten Chromium-Fenstern oder Audiostreams ist die Zuordnung nicht zuverlässig. Die Fensterkennung ist auf das oben genannte Flatpak mit Standardprofil abgestimmt.

Zum Zurückwechseln den Dienst mit `systemctl --user stop cactus-chromium-music.service` stoppen, die installierte Datei `40-chromium.conf` entfernen und `systemctl --user daemon-reload` ausführen. Anschließend die OBS-Musikquelle wieder einschalten.

## Wiedergabestart nach Werbung

Chromium wird mit aktivierter Barrierefreiheit gestartet. Wenn vor dem ersten Abspielen noch keine zum Titel passende MPRIS-Sitzung existiert, prüft die Erweiterung über AT-SPI den YouTube-Player im neu geöffneten Fenster. Sie drückt nur bei einem noch nicht gestarteten Video mit der angeforderten ID auf „Wiedergeben“. Werbeanzeigen und manuelle Pausen nach dem Start bleiben unberührt. Die Prüfung endet nach spätestens zwei Minuten oder zwei Startversuchen. Falls die Bedienungshilfen in einer bereits laufenden Chromium-Instanz fehlen, kann ein manueller Klick nötig sein.

Ab alpha.7 wartet der Bot bei erkannter Werbung bis zu zwei Minuten auf den Start. Für ein Update von alpha.6 die Dateien `bridge.py` und `youtube_start.py` im Installationsordner ersetzen, den vorhandenen Token behalten und bei gestoppter Wiedergabe `systemctl --user restart cactus-chromium-music.service` ausführen.
