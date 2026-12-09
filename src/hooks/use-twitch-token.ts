/**
 * Twitch-Token-Wächter (16.11.2026, Entscheidung aus der Grill-Runde):
 * Tokens von twitchtokengenerator.com laufen nach wenigen Stunden ab. Statt
 * erst nach einem 401 mitten im Stream zu reagieren, prüft der Wächter die
 * Restlaufzeit alle 5 Minuten (oauth2/validate, von Twitch ohnehin stündlich
 * verlangt) und erneuert vorsorglich kurz vor Ablauf. Scheitert das, steht es
 * sichtbar im Cockpit — vor dem Livegang, nicht erst mittendrin.
 *
 * Entscheidungen (wann erneuern, wann warnen) liegen in @cactus/core.
 */

import {
  TWITCH_TOKEN_CHECK_INTERVAL_MS,
  twitchTokenExpiresAt,
  twitchTokenRefreshDue,
} from "@cactus/core";
import { isIpcCallError } from "@/services/ipc";
import { TwitchTokenRejected, twitchAuth } from "@/services/twitch/auth";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useTwitchTokenStore } from "@/stores/useTwitchTokenStore";

let inFlight: Promise<void> | null = null;

async function validateFresh(token: string): Promise<number | null> {
  const config = await twitchAuth.loadConfig();
  const validation = await twitchAuth.validateAccessToken(token, config.clientId);
  return twitchTokenExpiresAt(validation.expiresInSec, Date.now());
}

async function runCheck(): Promise<void> {
  const store = useTwitchTokenStore.getState();
  try {
    const token = await twitchAuth.getValidAccessToken();
    if (token === null) {
      store.update({ status: "none", expiresAtMs: null, source: null, hasRefreshToken: false, error: null, checkedAtMs: Date.now() });
      return;
    }
    const [source, hasRefreshToken] = await Promise.all([twitchAuth.tokenSource(), twitchAuth.hasRefreshToken()]);
    store.update({ source, hasRefreshToken });

    let expiresAtMs: number | null;
    try {
      expiresAtMs = await validateFresh(token);
    } catch (err) {
      // Bereits abgelaufen: ein Refresh-Versuch, sonst ehrlich melden.
      if (!(err instanceof TwitchTokenRejected) || !hasRefreshToken) throw err;
      expiresAtMs = await validateFresh(await twitchAuth.refreshAccessToken());
    }
    store.update({ expiresAtMs });

    if (twitchTokenRefreshDue(expiresAtMs, Date.now(), hasRefreshToken)) {
      expiresAtMs = await validateFresh(await twitchAuth.refreshAccessToken());
    }
    store.update({ status: "ok", expiresAtMs, error: null, checkedAtMs: Date.now() });
  } catch (err) {
    // Gesperrter Tresor ist kein Token-Fehler: nichts anzeigen, nach dem Entsperren wird neu geprüft.
    if (isIpcCallError(err) && err.kind === "locked") {
      store.update({ status: "unknown", error: null });
      return;
    }
    // Ablaufzeit bleibt stehen: die Anzeige zählt weiter herunter und warnt.
    store.update({ status: "error", error: err instanceof Error ? err.message : String(err), checkedAtMs: Date.now() });
  }
}

/** Sofort prüfen (z. B. nach einem Token-Import); parallele Aufrufe teilen sich einen Lauf. */
export function checkTwitchTokenNow(): Promise<void> {
  inFlight ??= runCheck().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** Startet die regelmäßige Prüfung; Rückgabe stoppt sie (Runtime-Teardown). */
export function startTwitchTokenWatch(intervalMs = TWITCH_TOKEN_CHECK_INTERVAL_MS): () => void {
  void checkTwitchTokenNow();
  const timer = setInterval(() => void checkTwitchTokenNow(), intervalMs);
  // Frisch verbunden (entsperrt, neu eingerichtet): nicht erst beim nächsten Takt prüfen.
  const unsubscribe = useConnectionStore.subscribe((state, previous) => {
    if (state.twitch.api.state !== "connected" || previous.twitch.api.state === "connected") return;
    // Ein noch laufender Durchgang stammt von vorher; danach neu prüfen.
    void (inFlight ?? Promise.resolve()).then(() => checkTwitchTokenNow());
  });
  return () => {
    clearInterval(timer);
    unsubscribe();
  };
}
