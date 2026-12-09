/**
 * obsMonitoringService (§14 / Verbesserungs-BigPrompt §3.8b): OBS-Audio-Monitoring
 * der Browserquelle „Cactus" wird bei OBS GESETZT und von dort ZURÜCKGELESEN.
 *
 * ZU `audio.monitoringEnabled`: Briefing §14 definiert Signalweg 3 — „Das
 * eigene Mithören ist OBS-Monitoring und unabhängig von der Ausgabe an
 * Stream/Aufnahme." Der Schalter IST dieser Auftrag; die Webview-Wiedergabe
 * (use-tts.ts preferredRoute() → route "monitoring" → tts/index.ts
 * playInWebview(audio, 1); docs/TTS_OBS_GUIDE_DE.md §4) ist der Fallback ohne
 * OBS-Routing, nicht die Erfüllung. Angewendet wird er zentral in
 * `src/hooks/use-obs.ts` (`desiredMonitorType` + applyObsMonitoringFromSettings):
 * - nur aus den GESPEICHERTEN Settings, nie aus dem Draft,
 * - nur bei aktivem OBS-Routing (sonst wird OBS gar nicht angefasst),
 * - `MONITOR_AND_OUTPUT` bei an, `NONE` bei aus — NIE `MONITOR_ONLY`, das
 *   nähme den Ton aus Stream/Aufnahme.
 * Die Doppelsignal-Warnung aus §14 bleibt als Hinweis in der UI bestehen:
 * Monitoring plus Erfassung desselben Tons als Desktop-Audio doppelt den Ton.
 *
 * RÜCKLESE-VERTRAG (§3.8 Akzeptanz 2): angezeigt wird ausschließlich, was
 * GetInputAudioMonitorType von OBS liefert. Der Auftrag (desired) ist nie der
 * angezeigte Zustand; „nicht gelesen" ist "unknown"/"failed", NICHT "inactive"
 * („aus"), und ein fehlgeschlagenes Setzen ist kein stiller Erfolg (§08).
 *
 * IDEMPOTENZ (§3.8 Zielbild b): ensure() liest zuerst und sendet
 * SetInputAudioMonitorType nur bei Abweichung — ein Reload der App
 * konfiguriert OBS nicht jedes Mal um. Nach jedem erfolgreichen Set wird
 * erneut gelesen (OBS antwortet beim Setzen nicht mit dem neuen Wert).
 *
 * OBS-BEDINGUNG: beide Requests gehören zu obs-websocket 5.0.0 (RPC 1, OBS
 * Studio 27.0+); gültige Typen sind die drei OBS_MONITORING_TYPE_*-Werte und
 * Get antwortet mit monitorType (Set antwortet ohne Wert → Rücklesen Pflicht).
 * Antworten ältere/härtere Server mit requestStatus.result=false, wirft
 * obsWebSocket.ts mit code+comment — die Codes 5.0.0 selbst kennen: 204
 * UnknownRequestType (Request existiert nicht), 600 ResourceNotFound (Quelle
 * fehlt), 205 GenericError. Hier wird daraus state "failed" mit dem OBS-Text.
 * Es werden keine Fehlermarken erfunden und keine Code-Zahlen gedeutet: die
 * OBS-Meldung geht unverändert in `detail` (§07: nichts erfinden).
 *
 * Verbindung weg → forget(): der zuletzt gelesene Wert darf nicht als
 * „aktiv" weiterleben (§3.8 Akzeptanz 3 für Statistik gilt hier genauso).
 */

import { OBS_TTS_SOURCE_NAME } from "@cactus/contracts";
import { obsClient } from "./client";

/** Monitor-Typen exakt wie von obs-websocket 5.x geliefert/verlangt. */
export type ObsMonitorType =
  | "OBS_MONITORING_TYPE_NONE"
  | "OBS_MONITORING_TYPE_MONITOR_ONLY"
  | "OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT";

const OBS_MONITOR_TYPES: readonly ObsMonitorType[] = [
  "OBS_MONITORING_TYPE_NONE",
  "OBS_MONITORING_TYPE_MONITOR_ONLY",
  "OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT",
];

/**
 * Anzeigbare Zustände. "unknown" = nie gelesen bzw. OBS getrennt;
 * "active"/"inactive" sind NUR gelesene OBS-Werte, nie Wünsche.
 */
export type ObsMonitoringState = "unknown" | "reading" | "active" | "inactive" | "failed";

export interface ObsMonitoringSnapshot {
  state: ObsMonitoringState;
  /** Von OBS gelesener Typ; null, solange der aktuelle Zustand nicht gelesen ist. */
  monitorType: ObsMonitorType | null;
  /** Letzter Setz-Auftrag — Basis für den wiederholbaren Versuch; null = nie. */
  desired: ObsMonitorType | null;
  /** Erklärtext für die UI (bei Fehlern inkl. OBS-Meldung mit code/comment). */
  detail: string;
  /** Schritt, der fehlgeschlagen ist; nur bei state "failed" gesetzt. */
  failedPhase: "read" | "set" | null;
  /** ISO-Zeitpunkt der letzten Zustandsänderung. */
  checkedAt: string;
}

/**
 * Kein Setz-Auftrag: OBS ist getrennt. Bewusst "unknown", nicht "inactive" —
 * die App weiß dann nichts über OBS, behauptet aber kein „aus".
 */
const NOT_CONNECTED_DETAIL =
  "OBS is not connected — the monitoring state has not been read (connect under Settings → OBS)";

function initialSnapshot(): ObsMonitoringSnapshot {
  return {
    state: "unknown",
    monitorType: null,
    desired: null,
    detail: NOT_CONNECTED_DETAIL,
    failedPhase: null,
    checkedAt: new Date().toISOString(),
  };
}

let snapshot: ObsMonitoringSnapshot = initialSnapshot();
const listeners = new Set<() => void>();

function emit(next: ObsMonitoringSnapshot): ObsMonitoringSnapshot {
  snapshot = next;
  for (const listener of listeners) {
    try {
      listener();
    } catch (err) {
      console.warn("[obs-monitoring] listener failed", err);
    }
  }
  return snapshot;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isMonitorType(value: unknown): value is ObsMonitorType {
  return typeof value === "string" && OBS_MONITOR_TYPES.includes(value as ObsMonitorType);
}

/** Stabiler Lesbar-Text für die drei OBS-Typen (detail, kein Übersetzungstext). */
function labelOf(type: ObsMonitorType): string {
  if (type === "OBS_MONITORING_TYPE_NONE") return "monitoring off";
  if (type === "OBS_MONITORING_TYPE_MONITOR_ONLY") return "monitor only";
  return "monitor and output";
}

/**
 * GetInputAudioMonitorType — die einzige Quelle für den angezeigten Zustand.
 * Wirft ehrlich, wenn OBS den Request ablehnt (Alter Server/fehlende Quelle)
 * oder einen unbekannten Typ zurückgibt.
 */
async function readMonitorType(sourceName: string): Promise<ObsMonitorType> {
  const response = await obsClient.request("GetInputAudioMonitorType", { inputName: sourceName });
  const raw = response.monitorType;
  if (!isMonitorType(raw)) {
    throw new Error(`OBS returned an unknown audio monitor type (${String(raw)})`);
  }
  return raw;
}

function readState(type: ObsMonitorType): ObsMonitoringState {
  return type === "OBS_MONITORING_TYPE_NONE" ? "inactive" : "active";
}

function failureSnapshot(
  phase: "read" | "set",
  desired: ObsMonitorType | null,
  err: unknown,
  sourceName: string,
  detailOverride?: string,
): ObsMonitoringSnapshot {
  const detail =
    detailOverride ??
    (phase === "set"
      ? `OBS rejected SetInputAudioMonitorType for "${sourceName}" — ${messageOf(err)}`
      : `OBS monitoring state for "${sourceName}" could not be read — ${messageOf(err)}`);
  // monitorType deliberately null: ohne Lesewert kennt die App OBS' Zustand
  // nicht und darf ihn nicht aus dem Auftrag ableiten (§3.8 Akzeptanz 2).
  return {
    state: "failed",
    monitorType: null,
    desired,
    detail,
    failedPhase: phase,
    checkedAt: new Date().toISOString(),
  };
}

function failSnapshot(
  phase: "read" | "set",
  desired: ObsMonitorType | null,
  err: unknown,
  sourceName: string,
): ObsMonitoringSnapshot {
  return emit(failureSnapshot(phase, desired, err, sourceName));
}

/**
 * Kern: lesen → nur bei Abweichung setzen → erneut lesen.
 * `desired === null` bedeutet „nur zurücklesen, nichts ändern".
 */
async function applyOnce(
  desired: ObsMonitorType | null,
  sourceName: string,
): Promise<ObsMonitoringSnapshot> {
  if (!obsClient.isConnected()) {
    // desired bleibt erhalten: der Auftrag ist damit nicht verloren, sondern
    // über retry() wiederholbar (§08: Fehler sichtbar und wiederholbar).
    return emit({ ...initialSnapshot(), desired: desired ?? snapshot.desired });
  }

  emit({
    state: "reading",
    monitorType: null,
    desired: desired ?? snapshot.desired,
    detail: `reading GetInputAudioMonitorType for "${sourceName}"`,
    failedPhase: null,
    checkedAt: new Date().toISOString(),
  });

  let current: ObsMonitorType;
  try {
    current = await readMonitorType(sourceName);
  } catch (err) {
    // Lesen fehlgeschlagen → KEIN blindes Setzen (ältere OBS-Server kennen
    // beide Requests nicht; ein Set wäre ein Rate, kein Beweis).
    return failSnapshot("read", desired, err, sourceName);
  }

  if (desired === null || desired === current) {
    // Idempotenz: bereits korrekt → kein Set-Request (Test a).
    const alreadyInSync = desired !== null;
    return emit({
      state: readState(current),
      monitorType: current,
      desired: desired ?? snapshot.desired,
      detail: alreadyInSync
        ? `OBS already reports ${labelOf(current)} — no SetInputAudioMonitorType sent`
        : `OBS reports ${labelOf(current)}`,
      failedPhase: null,
      checkedAt: new Date().toISOString(),
    });
  }

  try {
    await obsClient.request("SetInputAudioMonitorType", {
      inputName: sourceName,
      monitorType: desired,
    });
  } catch (err) {
    return failSnapshot("set", desired, err, sourceName);
  }

  // Set war erfolgreich, aber OBS meldet den neuen Wert nicht — Rücklesen ist
  // Pflicht, damit die UI den tatsächlichen OBS-Zustand zeigt.
  let confirmed: ObsMonitorType;
  try {
    confirmed = await readMonitorType(sourceName);
  } catch (err) {
    return emit(
      failureSnapshot(
        "read",
        desired,
        err,
        sourceName,
        `OBS accepted SetInputAudioMonitorType (${labelOf(desired)}) for "${sourceName}" but the read-back failed — ${messageOf(err)}`,
      ),
    );
  }

  const inSync = confirmed === desired;
  return emit({
    state: readState(confirmed),
    monitorType: confirmed,
    desired,
    detail: inSync
      ? `OBS confirms ${labelOf(confirmed)}`
      : `OBS did not apply the request — asked for ${labelOf(desired)}, OBS reports ${labelOf(confirmed)}`,
    failedPhase: null,
    checkedAt: new Date().toISOString(),
  });
}

/**
 * Alle OBS-Monitoring-Abläufe laufen über EINE Kette.
 *
 * Warum nötig: `src/hooks/use-obs.ts` ruft den Auftrag aus zwei unabhängigen
 * Abonnements (Verbindung wird "connected" und gespeicherte Einstellungen
 * ändern sich). Ohne Serie lesen beide parallel den alten OBS-Wert, beide
 * halten ihn für abweichend und beide senden `SetInputAudioMonitorType` — die
 * Idempotenz-Zusage dieses Moduls wäre nur einzeln wahr, nicht bei zwei
 * Auslösern in derselben Phase. Bei zwei verschiedenen Aufträgen entscheidet
 * sonst die Request-Reihenfolge, und OBS kann vom gespeicherten Wert abweichen.
 */
let serialChain: Promise<unknown> = Promise.resolve();

function serializeMonitoring<T>(task: () => Promise<T>): Promise<T> {
  const next = serialChain.then(task, task);
  // Die Kette darf an einem Fehler nicht absterben; der Fehlerpfad wohnt im
  // Snapshot, nicht in der Promise.
  serialChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export const obsMonitoringService = {
  /**
   * Setzt OBS-Monitoring idempotent und liest zurück. Wirft NICHT — der
   * Fehlerpfad steckt im Snapshot (state "failed" + detail), damit die UI ihn
   * zeigen kann, ohne ihn zu erfinden. Aufrufer, die Erfolg brauchen, prüfen
   * `snapshot.state` (siehe obsAudioService.ensureCactusAudioSource).
   */
  async ensure(
    desired: ObsMonitorType,
    sourceName: string = OBS_TTS_SOURCE_NAME,
  ): Promise<ObsMonitoringSnapshot> {
    return serializeMonitoring(() => applyOnce(desired, sourceName));
  },

  /** Nur zurücklesen (Setup-Pfad ohne ausdrücklichen Nutzerbefehl). */
  async refresh(sourceName: string = OBS_TTS_SOURCE_NAME): Promise<ObsMonitoringSnapshot> {
    return serializeMonitoring(() => applyOnce(null, sourceName));
  },

  /**
   * Wiederholung des letzten Auftrags (§3.8: „fehlgeschlagenes Set bleibt
   * sichtbar und wiederholbar"). Ohne je einen Auftrag → reines Lesen.
   */
  async retry(): Promise<ObsMonitoringSnapshot> {
    return serializeMonitoring(() => applyOnce(snapshot.desired, OBS_TTS_SOURCE_NAME));
  },

  /** Verbindung weg: Lesewert vergessen, Zustand zurück auf "unknown". */
  forget(reason?: string): ObsMonitoringSnapshot {
    return emit({
      ...initialSnapshot(),
      desired: snapshot.desired,
      detail: reason ?? NOT_CONNECTED_DETAIL,
    });
  },
};

/** Snapshot für useSyncExternalStore — Referenz bleibt stabil bis zur nächsten Änderung. */
export function getObsMonitoringSnapshot(): ObsMonitoringSnapshot {
  return snapshot;
}

export function subscribeObsMonitoring(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** True nur bei GELESENEM OBS-Wert ungleich NONE — nie aus dem Auftrag abgeleitet. */
export function obsMonitoringIsActive(value: ObsMonitoringSnapshot = snapshot): boolean {
  return value.state === "active";
}

/** StatusBadge-Töne nach CONVENTIONS §4.3 (Icon + Text, Status nie nur über Farbe). */
export type ObsMonitoringBadge = "neutral" | "info" | "success" | "warning" | "danger" | "checking";

export interface ObsMonitoringPresentation {
  /**
   * i18n-Key für den Text. Die Keys liegen in src/languages/{de,en}.json und
   * GEHÖREN dem i18n/Pages-Modul — diese Schicht erfindet keine Nutzer-Strings,
   * sie benennt nur, welche gebraucht werden:
   * settings.audio.obsMonitoring.{active,inactive,notRead,reading,failed}
   */
  labelKey: string;
  badge: ObsMonitoringBadge;
  /** OBS-Rückmeldtext (detail) — unverändert, damit ein Fehler erklärbar bleibt. */
  detail: string;
  /** True, wenn die UI „Erneut versuchen" anbieten muss (§3.8: wiederholbar). */
  retryable: boolean;
  /** true nur wenn OBS Monitoring tatsächlich liefert (gelesen, nicht gewünscht). */
  monitoring: boolean;
}

/**
 * Reiner Auswerter für die UI (§3.8 Akzeptanz 2): bildet den GELESENEN Zustand
 * ab und deckt die Differenz zwischen Auftrag und Lesewert als Warnung auf —
 * ein von OBS akzeptiertes, aber nicht angewendetes Setzen ist kein Erfolg.
 */
export function presentObsMonitoring(value: ObsMonitoringSnapshot): ObsMonitoringPresentation {
  const mismatched =
    value.desired !== null && value.monitorType !== null && value.monitorType !== value.desired;

  if (value.state === "failed") {
    return {
      labelKey: "settings.audio.obsMonitoring.failed",
      badge: "danger",
      detail: value.detail,
      retryable: true,
      monitoring: false,
    };
  }
  if (value.state === "reading") {
    return {
      labelKey: "settings.audio.obsMonitoring.reading",
      badge: "checking",
      detail: value.detail,
      retryable: false,
      monitoring: false,
    };
  }
  if (value.state === "unknown") {
    return {
      labelKey: "settings.audio.obsMonitoring.notRead",
      badge: "neutral",
      detail: value.detail,
      retryable: value.desired !== null,
      monitoring: false,
    };
  }
  const active = value.state === "active";
  return {
    labelKey: active
      ? "settings.audio.obsMonitoring.active"
      : "settings.audio.obsMonitoring.inactive",
    badge: mismatched ? "warning" : active ? "success" : "neutral",
    detail: value.detail,
    retryable: mismatched,
    monitoring: active,
  };
}
