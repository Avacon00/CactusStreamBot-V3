import * as React from "react";
import { remoteService, type RemoteStatus } from "@/services/devices/remote";

interface RemoteSnapshot {
  status: RemoteStatus | null;
  error: string | null;
}

/**
 * Ein gemeinsamer Poller für alle Stellen, die den Zustand der Handy-Fernsteuerung zeigen (Seitenleiste).
 * Eine Abfrage alle 3 s, solange mindestens eine Stelle eingehängt ist; bei verstecktem Fenster ruht sie.
 * Wie `use-deck`: ohne Antwort bleibt der Zustand „unbekannt“, nie ein erfundenes „an“.
 */
const EMPTY: RemoteSnapshot = { status: null, error: null };
let snapshot: RemoteSnapshot = EMPTY;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let refreshing = false;

function publish(next: RemoteSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

async function refresh(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  try {
    const status = await remoteService.status();
    if (listeners.size > 0) publish({ status, error: null });
  } catch (e) {
    if (listeners.size > 0) publish({ status: null, error: e instanceof Error ? e.message : String(e) });
  } finally {
    refreshing = false;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    void refresh();
    timer = setInterval(() => {
      if (document.visibilityState !== "hidden") void refresh();
    }, 3000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      if (timer !== null) clearInterval(timer);
      timer = null;
      snapshot = EMPTY;
    }
  };
}

const getSnapshot = (): RemoteSnapshot => snapshot;

export function useRemoteStatus(): RemoteSnapshot {
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
