/**
 * Overlay-Publisher-Vertrag (§15): Feature-Services speisen ihre Zustände in
 * die Gateway-Routen — BEST-EFFORT und ehrlich.
 *
 * - `isPaired` verhindert Publish-Spam auf ungepairte Routen (die ehrliche
 *   Warnung „no pairing" bleibt für explizite Nutzeraktionen reserviert).
 * - `publish` wirft NIE in den Publisher: Fehler werden gewarnt (§06), ein
 *   Overlay-Fehler darf keine Fachaktion als fehlgeschlagen ausweisen.
 * - Generationen werden NIE clientseitig gesetzt — der Gateway-Server zählt
 *   (server.rs), Publisher liefern nur `data`.
 */

import type { OverlayRoute } from "@cactus/contracts";

export interface PublisherContext {
  /** true, wenn für die Route ein Pairing (exakt oder remote) existiert. */
  isPaired(route: OverlayRoute): boolean;
  /** Best-Effort-Publish: Fehler werden intern gewarnt, nicht geworfen. */
  publish(route: OverlayRoute, data: unknown): void | Promise<void>;
}

export interface OverlayPublisher {
  /** Stabile Id für Logs/Diagnose, z. B. "pub:session-recap". */
  id: string;
  /**
   * Abonnements/Intervalle anmelden. Läuft für die App-Lebensdauer;
   * StrictMode-Doppelaufruf wird vom Registry-Modul-Guard abgefangen.
   */
  start(ctx: PublisherContext): void;
  /** Abonnements/Intervalle abbauen (Neustart-freundlich, idempotent). */
  stop(): void;
  /**
   * Sendet den ECHTEN Zustand der Route erneut, auch ohne Änderung (nach einem Overlay-Test, damit Beispieldaten
   * nicht stehen bleiben). Ein Publisher reagiert nur auf seine eigene Route; ohne echte Daten wird ein leerer
   * Zustand gesendet, nie ein erfundener.
   */
  resync?(route: OverlayRoute): void | Promise<void>;
}
