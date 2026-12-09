import * as React from "react";
import { deckService, type DeckStatus } from "@/services/devices/deck";
import { settingsRepo } from "@/services/database/repositories/settings";

interface DeckSnapshot {
  status: DeckStatus | null;
  enabled: boolean;
  dismissed: boolean;
  error: string | null;
}

/**
 * Ein gemeinsamer Poller für alle Stellen, die den Deck-Zustand zeigen (Seitenleiste, Hero-Hinweis,
 * Verbindungen-Widget, Einstellungen). Vorher startete jede Stelle ihre eigene Abfrage alle 3 s;
 * beim Öffnen des Dashboards waren das vier gleichzeitige `deck_status`-Aufrufe. Jetzt läuft
 * genau eine Abfrage, solange mindestens eine Stelle eingehängt ist.
 */
const EMPTY: DeckSnapshot = { status: null, enabled: false, dismissed: true, error: null };
let snapshot: DeckSnapshot = EMPTY;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let refreshing = false;
/** Einstellungen ändern sich selten: nur beim Start und jeden 5. Takt lesen statt alle 3 s die ganze Tabelle. */
const SETTINGS_EVERY_N_TICKS = 5;
let tick = 0;
let cachedFlags: { enabled: boolean; dismissed: boolean } | null = null;

function publish(next: DeckSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

async function refresh(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  try {
    const needSettings = cachedFlags === null || tick % SETTINGS_EVERY_N_TICKS === 0;
    tick += 1;
    const [status, settings] = await Promise.all([deckService.status(), needSettings ? settingsRepo.getAll() : null]);
    if (listeners.size === 0) return; // everyone left while the query ran: keep the next mount unknown
    if (settings !== null) {
      cachedFlags = {
        enabled: settings["devices.deck.enabled"] === true,
        dismissed: settings["devices.deck.nudgeDismissed"] === true,
      };
    }
    publish({ status, enabled: cachedFlags?.enabled ?? false, dismissed: cachedFlags?.dismissed ?? true, error: null });
  } catch (e) {
    if (listeners.size === 0) return;
    publish({ ...snapshot, status: null, error: e instanceof Error ? e.message : String(e) });
  } finally {
    refreshing = false;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    tick = 0;
    cachedFlags = null;
    void refresh();
    // Bei verstecktem Fenster (Tray) fragt niemand die Anzeige ab.
    timer = setInterval(() => {
      if (document.visibilityState !== "hidden") void refresh();
    }, 3000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      if (timer !== null) clearInterval(timer);
      timer = null;
      snapshot = EMPTY; // the next mount starts honestly "unknown", never with a stale state
    }
  };
}

const getSnapshot = (): DeckSnapshot => snapshot;

export function useDeck() {
  const state = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const dismiss = React.useCallback(async () => {
    await settingsRepo.setMany([["devices.deck.nudgeDismissed", true]]);
    if (cachedFlags !== null) cachedFlags = { ...cachedFlags, dismissed: true };
    publish({ ...snapshot, dismissed: true });
  }, []);
  return { ...state, dismiss };
}
