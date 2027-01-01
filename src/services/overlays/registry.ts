/**
 * Publisher-Registry (§15): bündelt alle Overlay-Datenanbindungen der App.
 *
 * Hintergrund: Nur 4 von 18 Routen wurden historisch gespeist (alerts, audio,
 * song-queue, kofi). Die übrigen Renderer existierten, blieben aber dauerhaft
 * leer. Diese Registry startet ALLE Publisher zentral — idempotent über einen
 * Modul-Guard (StrictMode-sicher), analog `startSongQueueOverlaySync`.
 */

import type { OverlayRoute } from "@cactus/contracts";
import { findTokenForRoute, gatewayService } from "@/services/gateway";

import { publishers as audioPublishers } from "./pub/audio";
import { publishers as chatPublishers } from "./pub/chat";
import { publishers as communityPublishers } from "./pub/community";
import { publishers as streamPublishers } from "./pub/stream";
import type { OverlayPublisher, PublisherContext } from "./types";

const ALL_PUBLISHERS: OverlayPublisher[] = [
  ...communityPublishers,
  ...chatPublishers,
  ...streamPublishers,
  ...audioPublishers,
];

function createPublisherContext(): PublisherContext {
  return {
    isPaired: (route) => findTokenForRoute(route) !== null,
    publish: (route, data) => {
      return gatewayService.publish(route, data).catch((err: unknown) => {
        console.warn(
          "%s", `[overlays] ${route} publish failed (gateway running? route paired?):`,
          err instanceof Error ? err.message : String(err),
        );
      });
    },
  };
}

let publishersStarted = false;

/**
 * Sendet den echten Zustand einer Route erneut (nach einem Overlay-Test). Publisher, die die Route nicht besitzen,
 * ignorieren den Aufruf; ein Fehler eines Publishers stoppt die übrigen nicht.
 */
export async function resyncOverlayRoute(route: OverlayRoute): Promise<void> {
  for (const publisher of ALL_PUBLISHERS) {
    try {
      await publisher.resync?.(route);
    } catch (err) {
      console.warn(
        "%s", `[overlays] publisher "${publisher.id}" could not resync ${route}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

/** Idempotenter Start aller Publisher (App-Lebensdauer). */
export function startOverlayPublishers(): void {
  if (publishersStarted) return;
  publishersStarted = true;
  const ctx = createPublisherContext();
  for (const publisher of ALL_PUBLISHERS) {
    try {
      publisher.start(ctx);
    } catch (err) {
      // Ein fehlerhafter Publisher darf die übrigen nicht mitreißen (§06).
      console.warn(
        "%s", `[overlays] publisher "${publisher.id}" failed to start:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

/**
 * Stoppt alle Publisher und setzt den Modul-Guard zurück — aufgerufen vom
 * Runtime-Teardown in `src/hooks/use-app-runtime.ts` (Unmount, HMR,
 * dbReady-Rückfall). Ohne diesen Aufruf blieb der Guard auf true und die
 * alten Abonnements/Intervalle liefen nach einem erneuten Start DOUBLE weiter
 * (Befund: `stopOverlayPublishers` hatte keinen einzigen Aufrufer).
 */
export function stopOverlayPublishers(): void {
  if (!publishersStarted) return;
  publishersStarted = false;
  for (const publisher of ALL_PUBLISHERS) {
    try {
      publisher.stop();
    } catch {
      // Stop-Fehler sind egal — die Registry ist bereits als gestoppt markiert.
    }
  }
}
