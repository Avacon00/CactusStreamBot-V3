/**
 * Overlay-Laufzeit (§15/§16, Hooks-Schicht): Alert-Publishing und die
 * Song-Queue-Synchronisation — die Anbindung, die songrequestsService und
 * connection.ts als Hooks-Aufgabe dokumentieren.
 *
 * Ehrlichkeit:
 * - publishAlert ist best-effort: ohne laufendes Gateway/Pairing schlägt
 *   publish fehl (Gateway wirft) — Warnung, kein Scheinerfolg (§06). Das
 *   Alert-Overlay selbst rendert nur vorhandene Felder (textContent,
 *   AUTO_HIDE 8s; nichts ableitbar → bleibt unsichtbar).
 * - Song-Queue-Publish ebenfalls best-effort mit 250ms-Debounce (Queue-
 *   Bursts beim Laden/Advance bündeln); Fehler ändern nichts am Store —
 *   die Persistenz-VOR-UI-Regel des Stores bleibt unberührt (§06).
 */

import {
  ALERT_FEED_SIZE,
  ALERT_TEMPLATE_MAX_LENGTH,
  alertTierLabel,
  DEFAULT_ALERT_QUEUE_CONTROL,
  DEFAULT_ALERT_TYPE_CONFIG,
  mediaFileName,
  parseAlertsConfig,
  renderAlertTemplate,
  resolveAlertTypeConfig,
  type AlertFeedEntry,
  type AlertKind,
  type AlertQueueControl,
  type AlertTier,
  type AlertTypeConfig,
  type AlertVariantConfig,
} from "@cactus/contracts";
import { settingsRepo } from "@/services/database/repositories/settings";
import { findTokenForRoute, gatewayService } from "@/services/gateway";
import { songrequestsService } from "@/services/songrequests";
import { useSongRequestStore } from "@/stores/useSongRequestStore";
import { overlayEventScheduler, useOverlayRules } from "@/services/overlays/event-scheduler";

const QUEUE_PUBLISH_DEBOUNCE_MS = 250;

/** Werte für Platzhalter (`{user}` …) — nur, was das Event liefert. */
export type AlertValues = Record<string, string | number | undefined>;

interface AlertPresentation {
  showAlert?: boolean;
  alertText?: string;
  videoPath?: string;
}

/**
 * Feed-Eintrag aus Alert und Einstellungen der Art (rein, testbar).
 * Eine deaktivierte Karte kann weiterhin ein WebM abspielen.
 */
export function buildAlertEntry(
  input: {
    kind: AlertKind;
    title: string;
    message: string;
    values?: AlertValues;
    test?: boolean;
    presentation?: AlertPresentation;
  },
  config: AlertTypeConfig,
  id: string,
  atMs: number,
): AlertFeedEntry | null {
  // Ein Video aus der Belohnung hat Vorrang und spielt wie bisher auch bei ausgeschalteter Karte.
  // Das Video der Alert-Art gehört zur Art: ist die Art aus, bleibt auch das Video aus.
  const webm = (path: string | undefined): string | null => {
    const file = mediaFileName(path ?? "");
    return file !== null && file.endsWith(".webm") ? file : null;
  };
  const rewardVideo = webm(input.presentation?.videoPath);
  const kindEnabled = config.enabled || input.test === true;
  const videoFile = rewardVideo ?? (kindEnabled ? webm(config.videoPath) : null);
  const imageFile = mediaFileName(config.imagePath);
  const wantsCard = kindEnabled && input.presentation?.showAlert !== false;
  if (!wantsCard && !videoFile) return null;
  const values = input.values ?? {};
  const tier = typeof values.tier === "string" ? alertTierLabel(values.tier) : values.tier;
  const template = input.presentation?.alertText?.trim().slice(0, ALERT_TEMPLATE_MAX_LENGTH) || config.template.trim();
  const message = template !== "" ? renderAlertTemplate(template, { ...values, tier }) : input.message;
  const entry: AlertFeedEntry = {
    id,
    kind: input.kind,
    title: wantsCard ? input.title : "",
    message: wantsCard ? message : "",
    atMs,
    durationMs: config.durationMs,
  };
  if (videoFile) {
    entry.videoFile = videoFile;
    entry.volume = config.volume;
  }
  if (!wantsCard) {
    entry.videoOnly = true;
    return entry;
  }
  // Eigenes Design nur mit eigener Datei der Art; das Video einer Belohnung läuft über die Karte.
  if (config.layout !== "card" && rewardVideo === null && (videoFile || imageFile)) {
    entry.layout = config.layout;
    if (config.layout === "media-only") {
      entry.title = "";
      entry.message = "";
      // Ältere, noch geladene OBS-Seiten kennen nur `videoOnly`.
      if (videoFile) entry.videoOnly = true;
    }
  }
  // Ein gewählter Sound ersetzt den Ton des Art-Videos; das Video einer Belohnung behält seinen.
  const soundFile = rewardVideo === null ? mediaFileName(config.soundPath) : null;
  if (soundFile) {
    entry.soundFile = soundFile;
    entry.volume = config.volume;
  }
  if (imageFile) entry.imageFile = imageFile;
  if (config.accent !== "") entry.accent = config.accent;
  return entry;
}

/** Die letzten Alerts (Overlay spielt unbekannte IDs der Reihe nach ab). */
let alertFeed: AlertFeedEntry[] = [];
/** Steuerung der Warteschlange (Pause, Überspringen, Leeren); geht mit jedem Feed ans Overlay. */
let queueControl: AlertQueueControl = { ...DEFAULT_ALERT_QUEUE_CONTROL };

function alertPayload(): Record<string, unknown> {
  return { alerts: alertFeed, ...queueControl };
}

async function sendAlertEntry(entry: AlertFeedEntry): Promise<void> {
  alertFeed = [...alertFeed, entry].sort((a, b) => a.atMs - b.atMs).slice(-ALERT_FEED_SIZE);
  await gatewayService.publish("alerts", alertPayload());
}

async function loadAlertConfig(kind: AlertKind): Promise<AlertTypeConfig> {
  try {
    const all = await settingsRepo.getAll();
    return parseAlertsConfig(all["alerts.types"])[kind];
  } catch {
    return { ...DEFAULT_ALERT_TYPE_CONFIG }; // Lesefehler: Alert trotzdem zeigen, ohne Extras
  }
}

/**
 * Alert ans Overlay senden (Route „alerts") — mit Sound/Bild/Vorlage der Art.
 * Rückgabe-Promise wirft bei Gateway-Fehlern (Test-Button zeigt sie an);
 * `publishAlert` verschluckt sie als Warnung.
 */
export async function publishAlertNow(
  kind: AlertKind,
  title: string,
  message: string,
  values?: AlertValues,
  test = false,
  presentation?: AlertPresentation,
  /** Abweichend vom Ereignis: Einstellungen dieser Stufe, `null` = die der Art. */
  configTier?: AlertTier | null,
): Promise<void> {
  const atMs = Date.now(); // Reihenfolge = Ereigniszeit, nicht Ladezeit der Settings
  const stored = await loadAlertConfig(kind);
  const config = resolveAlertTypeConfig(stored, configTier === undefined ? values?.tier : configTier);
  const entry = buildAlertEntry({ kind, title, message, values, test, presentation }, config, crypto.randomUUID(), atMs);
  if (!entry) return;
  if (test) return sendAlertEntry(entry);
  const queued = useOverlayRules.getState().enabled;
  await overlayEventScheduler.submit(kind === "raid" ? "raid" : "alerts", () => {
    if (queued) entry.atMs = Date.now();
    return sendAlertEntry(entry);
  }, queueControl.paused ? 0 : entry.durationMs + 1500);
}

/** Alert aus einem Twitch-Event; Fehler = Warnung, kein Wurf. */
export function publishAlert(
  kind: AlertKind,
  title: string,
  message: string,
  values?: AlertValues,
  presentation?: AlertPresentation,
): void {
  void publishAlertNow(kind, title, message, values, false, presentation).catch((err: unknown) => {
    console.warn(
      "[overlays] alert publish failed (gateway running? route paired?):",
      err instanceof Error ? err.message : String(err),
    );
  });
}

export type AlertQueueAction = "pause" | "resume" | "skip" | "clear";

/**
 * Alert-Warteschlange im Overlay steuern. Wirft bei Gateway-Fehlern (der Knopf zeigt sie an).
 * - pause/resume: wartende Alerts anhalten bzw. fortsetzen (der laufende wird zu Ende gespielt)
 * - skip: nur den laufenden Alert abbrechen
 * - clear: laufenden und alle wartenden Alerts verwerfen
 */
export async function controlAlertQueue(action: AlertQueueAction, nowMs: number = Date.now()): Promise<void> {
  const before = queueControl;
  if (action === "pause") queueControl = { ...queueControl, paused: true };
  else if (action === "resume") queueControl = { ...queueControl, paused: false };
  else if (action === "skip") queueControl = { ...queueControl, skipTick: queueControl.skipTick + 1 };
  else {
    queueControl = { ...queueControl, clearBeforeMs: nowMs };
    alertFeed = []; // die verworfenen Einträge sollen nicht erneut im Feed auftauchen
  }
  try {
    await gatewayService.publish("alerts", alertPayload());
  } catch (err) {
    queueControl = before; // nicht gesendet = nicht geändert
    throw err;
  }
}

/** Aktueller Pausenzustand (für die Beschriftung des Knopfs). */
export function isAlertQueuePaused(): boolean {
  return queueControl.paused;
}

/** Nur für Tests: Feed und Steuerung zurücksetzen. */
export function resetAlertFeedForTests(): void {
  alertFeed = [];
  queueControl = { ...DEFAULT_ALERT_QUEUE_CONTROL };
}

let songSyncUnsub: (() => void) | null = null;
let songSyncTimer: ReturnType<typeof setTimeout> | null = null;

/** Sendet die echte Warteschlange sofort (nach einem Overlay-Test); ohne Kopplung passiert nichts. */
export async function publishSongQueueNow(): Promise<void> {
  if (findTokenForRoute("song-queue") === null) return;
  const current = useSongRequestStore.getState();
  await songrequestsService.publishQueue(current.queue, current.current, current.progress);
}

/**
 * Idempotenter Start der Song-Queue→Overlay-Synchronisation (Modul-Guard
 * gegen StrictMode-Doppelaufruf). Läuft für die App-Lebensdauer.
 */
export function startSongQueueOverlaySync(): void {
  if (songSyncUnsub !== null) return;
  songSyncUnsub = useSongRequestStore.subscribe((state) => {
    if (songSyncTimer !== null) clearTimeout(songSyncTimer);
    songSyncTimer = setTimeout(() => {
      songSyncTimer = null;
      if (findTokenForRoute("song-queue") === null) return; // nicht gekoppelt: niemand schaut zu
      const current = useSongRequestStore.getState();
      void songrequestsService
        .publishQueue(current.queue, current.current, current.progress)
        .catch((err: unknown) => {
          console.warn(
            "[overlays] song queue publish failed (gateway running? route paired?):",
            err instanceof Error ? err.message : String(err),
          );
        });
    }, QUEUE_PUBLISH_DEBOUNCE_MS);
    void state; // Sub-Signatur genutzt; Snapshot oben frisch gelesen
  });
}

/** Beispielwerte für den Test-Button je Art (nur erlaubte Platzhalter). */
const TEST_VALUES: AlertValues = {
  user: "CactusViewer",
  tier: "1000",
  months: 12,
  streak: 3,
  count: 5,
  amount: 100,
  viewers: 42,
  reward: "Hydrate!",
  message: "Hallo Chat!",
  level: 2,
  total: 1500,
  goal: 2000,
  seconds: 90,
};

/**
 * Test-Alert einer Art mit ihren echten Einstellungen (Sound, Bild, Vorlage),
 * auch wenn die Art abgeschaltet ist. Wirft bei Gateway-/Pairing-Fehlern.
 */
export function sendTestAlert(
  kind: AlertKind,
  title: string,
  message: string,
  tier: AlertTier | null = null,
): Promise<void> {
  const values = { ...TEST_VALUES, tier: tier ?? TEST_VALUES.tier };
  return publishAlertNow(kind, title, message, values, true, undefined, tier);
}

/** Alert für die Vorschau in den Einstellungen: echte Regeln, Beispielwerte, nichts wird gesendet. */
export function previewAlertEntry(
  kind: AlertKind,
  variant: AlertVariantConfig,
  title: string,
  message: string,
  tier: AlertTier | null,
): AlertFeedEntry {
  const values = { ...TEST_VALUES, tier: tier ?? TEST_VALUES.tier };
  const input = { kind, title, message, values, test: true };
  // Eine eingeschaltete Art ohne Belohnungs-Vorgaben ergibt immer einen Eintrag.
  return buildAlertEntry(input, { ...variant, enabled: true }, `preview-${kind}-${variant.layout}`, 0)!;
}

/** Builds the same test card for an isolated preview without publishing it. */
export async function prepareTestAlert(kind: AlertKind, title: string, message: string): Promise<AlertFeedEntry> {
  const input = { kind, title, message, values: TEST_VALUES, test: true };
  const id = crypto.randomUUID();
  const at = Date.now();
  const config = resolveAlertTypeConfig(await loadAlertConfig(kind), TEST_VALUES.tier);
  return buildAlertEntry(input, config, id, at) ?? buildAlertEntry(input, DEFAULT_ALERT_TYPE_CONFIG, id, at)!;
}

export function publishPreparedTestAlert(entry: AlertFeedEntry): Promise<void> {
  return sendAlertEntry({ ...entry, atMs: Date.now() });
}
