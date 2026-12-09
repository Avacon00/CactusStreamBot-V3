/**
 * useOverlayStore (§4.4/§15): Overlay-Gateway-Status + Pairings.
 * - gateway_info/start/stop/pair/unpair laufen über den Gateway-Service (IPC nach Rust).
 * - Pairings werden lokal (localStorage) gemerkt, damit die Overlays-Seite die
 *   zuletzt erzeugten URLs anzeigen kann. Tokens sind Pairing-Material für den
 *   lokalen Gateway — keine Provider-Secrets (diese bleiben im verschlüsselten
 *   Secret-Store, §10). Pairings überleben App-Neustarts (pairing_store.rs,
 *   16.11.2026); ändert sich der Port, bietet die Seite „Neu koppeln" an (ehrlicher Zustand statt Cache-Glaube).
 * - `unpair` ist die einzige Stelle, die einen Token SERVERSEITIG entwertet
 *   (§05/3): der Kommando-Aufruf kommt ZUERST, der Lokaleintrag fällt ERST nach
 *   der Bestätigung des Gateways. Ein echter Fehler lässt den Eintrag stehen und
 *   bleibt wiederholbar (§08); meldet der Server „not-paired" (Token entfernt
 *   oder aus einer Version vor dem 16.11.2026), ist der
 *   Local-Eintrag nachweislich veraltet und wird entfernt — sichtbar gemeldet,
 *   nicht stillschweigend als Erfolg (§06).
 */

import { create } from "zustand";
import type { GatewayInfo, OverlayPairing, OverlayRoute } from "@cactus/contracts";
import { REMOTE_ROUTE } from "@cactus/contracts";
import { gatewayService, isNotPairedError } from "@/services/gateway";
import { withSourceHost } from "@/services/gateway/overlay-url";
import { createGenerationGuard, runAsync, saveDraft } from "@/lib/async-action";

/** Overlay-Routen plus die separate Remote-Seite (§15). */
type PairableRoute = OverlayRoute | typeof REMOTE_ROUTE;

const refreshGuard = createGenerationGuard();
const PAIRINGS_KEY = "cactus.overlay.pairings.v3";

/** OverlayPairing trägt route bereits selbst (contracts) — hier nur der Zeitstempel. */
export type StoredPairing = OverlayPairing & { storedAtMs: number };

/**
 * Rückgabe von `unpair` — drei Zustände, weil "der Server kennt den Token
 * nicht mehr" etwas anderes ist als "der Entpaar-Aufruf ist fehlgeschlagen":
 * - `unpaired`: Rust hat den Token entwertet (`removedTokens ≥ 1`), Local-
 *   eintrag danach entfernt. Der Toast darf "entfernt" sagen.
 * - `staleRemoved`: Rust meldete `not-paired` — es gab serverseitig nichts mehr
 *   zu entpaaren (Neustart). Der Local-Eintrag ist nachweislich veraltet und
 *   wird entfernt, aber SICHTBAR als eigener Fall gemeldet (§06).
 * - `failed`: Aufruf fehlte (IPC/Netz/Validierung). Der Local-Eintrag bleibt
 *   stehen, `saveError` gesetzt, die Aktion ist wiederholbar (§08).
 */
type OverlayUnpairOutcome =
  | { status: "unpaired"; removedTokens: number }
  | { status: "staleRemoved" }
  | { status: "failed"; error: string };

function readPairings(): StoredPairing[] {
  try {
    const raw = localStorage.getItem(PAIRINGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredPairing[];
    // Früher gespeicherte Musik-URLs nutzten 127.0.0.1 — Token bleibt, nur der Hostname wechselt.
    return Array.isArray(parsed)
      ? parsed.map((p) => (typeof p.url === "string" ? { ...p, url: withSourceHost(p.route, p.url) } : p))
      : [];
  } catch {
    return [];
  }
}

function writePairings(pairings: StoredPairing[]): void {
  try {
    localStorage.setItem(PAIRINGS_KEY, JSON.stringify(pairings));
  } catch {
    // localStorage nicht verfügbar — Pairings bleiben für die Session im Store.
  }
}

/**
 * Entfernt einen Pairing-Eintrag aus Store UND localStorage — AUSSCHLIESSLICH
 * nach der Bestätigung des Gateways (Aufrufer entscheidet den Zeitpunkt).
 */
function dropStoredPairing(current: StoredPairing[], overlayId: string): StoredPairing[] {
  const remaining = current.filter((p) => p.overlayId !== overlayId);
  writePairings(remaining);
  return remaining;
}

export interface OverlayState {
  gateway: GatewayInfo | null;
  pairings: StoredPairing[];
  loading: boolean;
  error: string | null;
  saveError: string | null;

  refresh: () => Promise<void>;
  start: () => Promise<boolean>;
  stop: () => Promise<boolean>;
  pair: (route: PairableRoute) => Promise<StoredPairing | null>;
  unpair: (overlayId: string) => Promise<OverlayUnpairOutcome>;
  /**
   * Merkt die zuletzt kopierte/geöffnete URL (mit den gewählten Darstellungs-Optionen) am Pairing der
   * Route. Der Token bleibt gleich; die Seite zeigt daran, was zuletzt in OBS eingefügt wurde.
   */
  rememberUrl: (route: PairableRoute, url: string) => void;
}

export const useOverlayStore = create<OverlayState>((set, get) => ({
  gateway: null,
  pairings: readPairings(),
  loading: false,
  error: null,
  saveError: null,

  refresh: async () => {
    await runAsync(() => gatewayService.getInfo(), {
      guard: refreshGuard,
      set: (p) => {
        if (p.loading !== undefined) set({ loading: p.loading });
        if (p.error !== undefined) set({ error: p.error });
        if (p.data) set({ gateway: p.data });
      },
    });
  },

  start: async () => {
    const result = await saveDraft(() => gatewayService.start());
    if (result.ok) {
      set({ gateway: result.value, error: null, saveError: null });
      return true;
    }
    set({ saveError: result.error });
    return false;
  },

  stop: async () => {
    const result = await saveDraft(() => gatewayService.stop());
    if (result.ok) {
      set({ gateway: result.value, saveError: null });
      return true;
    }
    set({ saveError: result.error });
    return false;
  },

  pair: async (route) => {
    const result = await saveDraft(() => gatewayService.pair(route));
    if (result.ok) {
      const stored: StoredPairing = {
        ...result.value,
        url: withSourceHost(route, result.value.url),
        route,
        storedAtMs: Date.now(),
      };
      // Gleiches Overlay erneut gekoppelt → altes Pairing ersetzen (Token rotiert).
      const pairings = [...get().pairings.filter((p) => p.route !== route), stored];
      set({ pairings, saveError: null });
      writePairings(pairings);
      return stored;
    }
    set({ saveError: result.error });
    return null;
  },

  rememberUrl: (route, url) => {
    const pairings = get().pairings.map((p) => (p.route === route ? { ...p, url } : p));
    set({ pairings });
    writePairings(pairings);
  },

  unpair: async (overlayId) => {
    // Kein saveDraft: der Aufrufer muss das FEHLEROBJEKT prüfen können
    // (isNotPairedError arbeitet auf IpcCallError, nicht auf einem String).
    let removedTokens: number;
    try {
      removedTokens = (await gatewayService.unpair(overlayId)).removedTokens;
    } catch (err) {
      if (isNotPairedError(err)) {
        // Server bestätigt: kein aktiver Token mehr. Local-Eintrag entfernen,
        // aber als eigenen Fall melden — kein als Erfolg ausgegebener No-op.
        set({ pairings: dropStoredPairing(get().pairings, overlayId), saveError: null });
        return { status: "staleRemoved" };
      }
      const message = err instanceof Error ? err.message : String(err);
      // Eintrag bleibt stehen (der Token gilt womöglich weiter) — §08: Fehler
      // ist sichtbar und die Aktion wiederholbar.
      set({ saveError: message });
      return { status: "failed", error: message };
    }
    set({ pairings: dropStoredPairing(get().pairings, overlayId), saveError: null });
    return { status: "unpaired", removedTokens };
  },
}));
