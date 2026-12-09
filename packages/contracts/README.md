# @cactus/contracts

Plattformübergreifende Daten- und Aktionsverträge für CactusStreamBot V3 (Briefing §06).

**Grenzen (verbindlich):**
- Keine Imports von React, Zustand, Tauri, Datenbanktreibern oder Node-APIs.
- Keine Runtime-Logik außer reinen Konstanten und wenigen Type-Guards.
- Desktop- und Server-Adapter implementieren gegen diese Verträge; Änderungen hier sind
  Architekturwechsel und benötigen eine begründete Entscheidung (docs/DECISIONS.md).

**Verifikationsstatus:** implementiert (Code geschrieben, nicht ausgeführt) — in der Bau-Session
war kein `npm install`/`tsc` möglich.
