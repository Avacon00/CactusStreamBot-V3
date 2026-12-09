# @cactus/core

Reine Regeln für CactusStreamBot V3 (§06, §21 Etappe A: "Core bleibt klein und ohne
Frameworkbindung").

**Grenzen (verbindlich, §06):**
- Darf ausschließlich `@cactus/contracts` importieren — kein React, kein Zustand,
  kein Tauri, keine Datenbanktreiber.
- Alle Funktionen sind rein: keine Clock, kein Zufall, keine IO direkt.
  `nowMs` und `rng` werden als Parameter injiziert (Determinismus in Tests).

**Dokumentierte Einschränkung (§12):** Die TTS-/Befehlspolicy gewichtet VIP und
Subscriber gleich (Originalverhalten). `evaluateRoleSet` bietet die explizite
Rollenmengen-Variante als Grundlage für OPTION A — ohne automatische Umsetzungsvollmacht.

**Verifikationsstatus:** implementiert (Code geschrieben, nicht ausgeführt). Die
Vitest-Suiten sind die Abnahmespezifikation; Ausführung stand in der Bau-Session nicht
zur Verfügung (Bash blockiert).
