# TTS + OBS — Einrichtung (Deutsch)

> **Stand 12.11.2026.** Die Quellenkonfiguration und die Job-Bestätigung
> sind automatisiert geprüft. Die Abnahme mit laufendem OBS steht aus.

## 1. Voraussetzungen

- **OBS Studio ≥ 28** (obs-websocket v5 ist eingebaut): unter
  *Werkzeuge → obs-websocket-Einstellungen* aktivieren; Standard-Port `4455`;
  Passwort optional (wenn gesetzt, in CactusStreamBot hinterlegen).
- **Host muss `127.0.0.1` sein** — die eingefrorene WebView-CSP erlaubt
  `ws://` nur zu 127.0.0.1. Der Hostname „localhost" und LAN-Adressen werden
  blockiert (dokumentierte Grenze, PARITY.md).
- **Gateway läuft**: Overlays-Seite → Gateway starten (Port 18455+). Ohne
  Gateway kein Audio-Pairing → OBS-Route schlägt ehrlich fehl.

## 2. Verbindung (Einstellungen → OBS)

1. Host `127.0.0.1` und Port `4455` eintragen. Wenn OBS ein Passwort verlangt,
   dieses hinterlegen und die Einstellungen speichern.
2. **Verbinden** wählen. Die Anzeige wechselt nach erfolgreichem
   Identified-Handshake auf `connected`.
3. In **Einstellungen → OBS** den Schalter **OBS beim App-Start verbinden**
   speichern. Der Einrichtungsassistent setzt ihn beim Verbinden. Die App
   wiederholt automatische Verbindungsversuche im 45-Sekunden-Takt. Manuelles
   Trennen beendet die Wiederholungen für die laufende Sitzung.

## 3. Browser-Audioquelle „Cactus“ (Einstellungen → OBS)

- **Quelle „Cactus“ erstellen/aktualisieren** legt die Browserquelle in der
  aktuellen Programmszene an (640×360) oder aktualisiert ihre URL.
- Die Einrichtung aktiviert **Audio über OBS steuern** und deaktiviert die
  Optionen zum Abschalten bei Unsichtbarkeit und zum Neustart bei Aktivierung.
  Sie liest die wirksamen Werte von OBS zurück. Mixer, Tonspur und Szenenwechsel
  in OBS prüfen. [OBS-WebSocket-Protokoll](https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md#createinput)
- Existiert `Cactus` bereits als ANDERE Quellenart → klarer Fehler
  (umbenennen/entfernen), keine stille Übernahme.
- Hat OBS keine Szenen → Fehler „create a scene in OBS first".
- Die Quelle zeigt auf die gekoppelte Gateway-Route **audio**. Nach einem
  App-Neustart erneut **Quelle „Cactus“ erstellen/aktualisieren** wählen.
  Die App ersetzt dabei ein veraltetes Pairing. Die Overlays-Seite markiert
  ältere Links, die für Browserquellen von Hand kopiert wurden.

## 4. Audio-Routing (Settings → Audio)

| Schalter | Wirkung |
|---|---|
| `obsRoutingEnabled` | Übergibt TTS an die OBS-Browserquelle. Ob der Ton in Aufnahme und Stream ankommt, am Mixer und an der ausgewählten Tonspur prüfen. |
| `monitoringEnabled` | Fordert bei aktivem OBS-Routing Mithören und Ausgabe für die Quelle an. Bei abgeschaltetem OBS-Routing verwendet die App die lokale Wiedergabe mit vollem Pegel. |
| `previewVolume` | Pegel für lokale TTS-Vorschau und Testton. |
| Ausgabegerät | Gilt für lokale TTS mit Audiodaten, Soundboard und Testton. Bei fehlender WebView-Unterstützung meldet die App den Standardausgang. Web Speech folgt der Systemausgabe, die OBS-Quelle dem OBS-Mixer. |

Die Laufzeit priorisiert OBS-Routing, dann Monitoring und dann die lokale
Vorschau. Bei ausgeschaltetem OBS-Routing und Monitoring nutzt sie für
Chat- und Event-TTS die Vorschau-Lautstärke.

## 5. TTS-Einstellungen (Settings → TTS)

- **Provider:** `system` (espeak-ng — Linux-Paketabhängigkeit; Windows separat
  installieren), `webspeech` (Browser-Stimmen; kann auf Linux-WebKitGTK
  fehlen; unterstützt die OBS-Route NICHT — kein übertragbares Audio),
  `elevenlabs` (API-Key als registriertes Secret), `piper` (HTTP-Endpunkt;
  nur auf diesem Rechner: 127.0.0.1 oder localhost), `polly` (dokumentierte SigV4-Grenze — kein
  Fake-Fallback).
- **Chat:** Befehlsnamen (Standard `!tts`, `!speak`, `!say`), `minRole`,
  Cooldown pro Nutzer (zählt ab Abschluss des Jobs), `maxChars`
  (gilt für die fertige Ansage samt Name; Überschreitung → **Ablehnung, keine
  Kürzung**), URL-/Blacklist-Filter (Blacklist-Terme werden aus der
  Moderations-Blacklist abgeleitet). Direkt vor dem Anbieter prüft die App die
  fertige Ansage noch einmal mit den gespeicherten Regeln: Treffer im Namen oder
  gerade ergänzte Begriffe → nichts wird gesprochen.
- **Events** lesen mit `readResubs` den freigegebenen Originaltext eines
  Re-Subs aus `channel.subscription.message`. Der Text durchläuft dieselben
  Längen- und Inhaltsfilter wie andere TTS-Aufträge. `minBits` setzt die
  Schwelle für Cheers mit Text. `readChannelPointRedemptions` aktiviert
  Kanalpunkte-Ansagen.
- **Reward-Mappings** (Soundboard-Seite): pro Reward entweder Sound ODER TTS
  mit eigenen Overrides (Provider/Stimme/Namensansage) — Reward-Pfade prüfen
  bewusst KEINE Chat-Rollen (§13: getrennte Wege).

## 6. Fehlerbilder (ehrlich)

- `audio overlay pairing failed — is the gateway running?` → Gateway auf der
  Overlays-Seite starten, Route „audio" koppeln.
- `provider "webspeech" cannot produce transferable audio for the OBS route`
  → für OBS-Route anderen Provider wählen.
- `TTS is disabled` / `text too long (…)` / `announcement too long (…)` /
  `blocked content` → als **sichtbarer failed-Job** in der TTS-Queue (nichts
  wird still verworfen).
- `done` auf der OBS-Route bedeutet, dass die Browserquelle das Ende der
  Wiedergabe bestätigt hat. Die Quelle nimmt pro Job-ID genau einen Auftrag
  an. Ohne Abnahme innerhalb von 15 Sekunden oder ohne Abschluss innerhalb
  von drei Minuten meldet der Job einen Fehler. Ein Reload nach der Annahme
  wiederholt den Job nicht.
- Insgesamt sind 25 offene TTS-Jobs möglich. Ein Nutzer kann einen offenen
  Job haben. Ein wartender Job verfällt nach zwei Minuten. Ein Ausführungs-
  Timeout beendet den Job nach vier Minuten und gibt die Queue frei.

## 7. Testen ohne Stream

Der TTS-Test verwendet die lokale Vorschau und `previewVolume`. Das
Soundboard spielt lokal mit dem Pegel des jeweiligen Sounds und der gespeicherten Geräteauswahl. Für den
OBS-Pfad bei eingeschaltetem OBS-Routing einen berechtigten TTS-Chatbefehl
im Testkanal auslösen und in einer lokalen OBS-Aufnahme prüfen, ob der Ton
auf der vorgesehenen Spur ankommt. Test-Alerts aus der Remote-Seite prüfen
die Alerts-Route.
