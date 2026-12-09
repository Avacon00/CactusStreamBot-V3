# CactusStreamBot Stream Deck / OpenDeck

Lokales Node-Plugin mit `@elgato/streamdeck` 2.x und SDKVersion 2. Die App muss auf demselben Rechner laufen: Der Gateway bindet ausschließlich Loopback. Keine Twitch-/OBS-Zugangsdaten verlassen die App.

## Bauen und installieren

Vom Repository-Verzeichnis:

```sh
npm ci
npm run build --workspace=@cactus/streamdeck
```

Den gesamten Ordner `com.cactusstreambot.deck.sdPlugin` einschließlich `bin/plugin.js` installieren, nicht nur die JS-Datei. Für OpenDeck (Linux) liegt das Plugin-Verzeichnis unter `~/.config/opendeck/plugins/`; jeder Unterordner ist ein Plugin, der Ordnername ist die Plugin-UUID. OpenDeck folgt Symlinks, für die Entwicklung genügt deshalb `ln -s "$PWD/integrations/streamdeck/com.cactusstreambot.deck.sdPlugin" ~/.config/opendeck/plugins/` und danach ein Neustart von OpenDeck. Ein Neubau des Plugins braucht dann nur noch einen OpenDeck-Neustart. Das Manifest nennt nur Windows und macOS; OpenDeck startet ein Plugin mit `CodePath` auf `.js` trotzdem nativ mit `node` (nicht über Wine) und verlangt dafür Node ≥ 20 im `PATH` von OpenDeck (`/usr/bin/node` v18 reicht nicht). Keine bestehende Installation überschreiben, solange sie noch läuft. Bei Elgato Stream Deck den Ordner über den lokalen Plugin-Entwicklungsworkflow verlinken bzw. als `.streamDeckPlugin` verpacken. Node 20 ist die Plugin-Laufzeit; die Repository-Prüfungen brauchen Node >=22.22.

## Koppeln

1. App → Einstellungen → Lokale Steuerung: Elgato Stream Deck oder OpenDeck wählen, Integration aktivieren.
2. „Jetzt koppeln“ anklicken. Den vollständigen Code inklusive Port-Suffix (z. B. `ABCD-EFGH:18455`) innerhalb von fünf Minuten im Property Inspector einer Cactus-Taste eingeben und dort „Jetzt koppeln“ anklicken. Nach fünf falschen Versuchen neuen Code erzeugen.
3. Die App zeigt „Verbunden“. Der Plugin-Token liegt in den Global Settings des Hosts. Die App speichert nur den Token-Hash. Neues Pairing ersetzt das alte; „Entkoppeln“ widerruft den Token. Beim Öffnen fragt der Property Inspector den Stand bei der App ab: gekoppelt, aufgehoben oder App nicht erreichbar.
4. Taste konfigurieren: Clip ohne Ziel; Marker mit optionaler Beschreibung; Shoutout mit Twitch-Login; Sound und Szene über „Sounds / Szenen laden“ auswählen. OBS muss für die Szenenliste verbunden sein.

Bei ausgeschalteter Integration lehnt die App Aktionen ab. Nach 60 Sekunden ohne Plugin-Heartbeat zeigt die App „Gekoppelt – Plugin offline“. „Später einrichten“ blendet nur den Hero-Hinweis dauerhaft aus. Codes werden im Streamer-Modus nicht angezeigt.

## Rückmeldungen

Grüner Haken erst nach Provider-Bestätigung; beim Sound nach bestätigtem Wiedergabestart. Fehler erscheinen im Property Inspector und als Warnsymbol auf der Taste. Nach acht Sekunden ohne App-Antwort lautet das Ergebnis „unbekannt“. Mutierende Aktionen werden nicht automatisch wiederholt, damit ein Timeout keine doppelten Clips oder Shoutouts erzeugt.

## Hardware-Abnahme

App und OpenDeck starten, eine OBS-Szenen-Taste koppeln und eine echte Szene wechseln. Dabei prüfen: Dashboard wird verbunden, OBS wechselt Szene, Taste meldet Erfolg. Danach OpenDeck schließen (nach 60 Sekunden offline), neu starten (Token bleibt gültig), App neu starten (Pairing bleibt gültig), entkoppeln (Taste muss scheitern). Twitch-Aktionen benötigen passende Rechte und ggf. einen laufenden Stream. Diese Abnahme benötigt die reale Host-/Gerätesitzung und wird durch die automatisierten Tests nicht ersetzt.
