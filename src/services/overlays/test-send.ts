/**
 * Overlay-Test („Testalarm senden“): schickt je Overlay Beispieldaten an die gekoppelte Route, damit man in OBS
 * sieht, ob Quelle, URL und Aussehen stimmen, ohne auf ein echtes Ereignis zu warten.
 *
 * Zwei Arten von Routen:
 * - Ereignis-Overlays (Raid, Shoutout, Clip, Emote, Werbepause, Ko-fi) zeigen den Impuls einmal und blenden sich
 *   selbst aus. Hier genügt das Senden.
 * - Zustands-Overlays (Ziele, Subathon, Umfrage, Recap, Stream-Info, Community, Kanalpunkte, Chat, Song-Queue)
 *   werden vom Bot dauernd mit den echten Werten gespeist und senden nur bei Änderung. Ein Beispiel bliebe sonst
 *   stehen. Darum stellt der Test nach `TEST_VIEW_MS` den echten Zustand wieder her (`resyncOverlayRoute`); ohne
 *   echte Daten wird ein leerer Zustand gesendet, nie ein erfundener.
 *
 * Reine Audio-Quellen (`audio`, `music`) haben keinen Bildtest: Sie testest du über Soundboard und Sprachausgabe.
 * `alerts` und `hype-train` haben ihre eigenen Tests.
 *
 * Die Beispieltexte sind englisch, wie die Renderer der Overlays. Es steht nie ein Betrag oder eine Währung drin
 * (Ko-fi-Regel).
 */

import type { OverlayRoute } from "@cactus/contracts";
import { publishSongQueueNow } from "@/hooks/use-overlays";
import { findTokenForRoute, gatewayService } from "@/services/gateway";
import { kofiService } from "@/services/kofi";

import { triggerCommercialBreakOverlay } from "./pub/stream";
import { resyncOverlayRoute } from "./registry";

/** So lange bleibt das Beispiel eines Zustands-Overlays sichtbar, bevor die echten Werte zurückkommen. */
export const TEST_VIEW_MS = 12_000;
/** Dauer der Beispiel-Animation des Audio-Visualizers. */
const VISUALIZER_TEST_MS = 5_000;
const VISUALIZER_TICK_MS = 150;
const SAMPLE_EMOTE_URL = "https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/3.0";

/** Overlays mit „Testalarm senden“-Knopf (ohne `alerts` und `hype-train`, die eigene Tests haben). */
export const OVERLAY_TEST_ROUTES: readonly OverlayRoute[] = [
  "shoutout",
  "raid-outgoing",
  "commercial-break",
  "clip-replay",
  "emote-gigantify",
  "kofi",
  "stream-info",
  "goals",
  "subathon",
  "poll-prediction",
  "session-recap",
  "community",
  "channel-points",
  "fusion-chat",
  "song-queue",
  "audio-visualizer",
];

/** Zustands-Overlays: Der Test endet mit der Wiederherstellung der echten Werte. */
const RESTORED_ROUTES: ReadonlySet<OverlayRoute> = new Set<OverlayRoute>([
  "stream-info",
  "goals",
  "subathon",
  "poll-prediction",
  "session-recap",
  "community",
  "channel-points",
  "fusion-chat",
  "song-queue",
]);

export type OverlayTestResult =
  /** Beispiel gesendet; Ereignis-Overlays blenden es selbst aus. */
  | "sent"
  /** Beispiel gesendet; nach `TEST_VIEW_MS` kommen die echten Werte zurück. */
  | "sent-restoring"
  /** Für die Route gibt es noch keine Kopplung (URL erzeugen). */
  | "unpaired";

const restoreTimers = new Map<OverlayRoute, ReturnType<typeof setTimeout>>();

export function hasOverlayTest(route: OverlayRoute): boolean {
  return OVERLAY_TEST_ROUTES.includes(route);
}

/** Zustands-Overlay: Nach dem Test kommen die echten Werte zurück. */
export function restoresRealState(route: OverlayRoute): boolean {
  return RESTORED_ROUTES.has(route);
}

async function restoreRealState(route: OverlayRoute): Promise<void> {
  try {
    if (route === "song-queue") await publishSongQueueNow();
    else await resyncOverlayRoute(route);
  } catch (error) {
    console.warn(
      "%s", `[overlays] ${route}: real state could not be restored after the test:`,
      error instanceof Error ? error.message : String(error),
    );
  }
}

function runVisualizerTest(): void {
  const start = Date.now();
  const timer = setInterval(() => {
    const elapsed = Date.now() - start;
    const done = elapsed >= VISUALIZER_TEST_MS;
    const level = done ? 0 : Math.min(1, Math.max(0.05, 0.5 + 0.4 * Math.sin(elapsed / 180) * Math.cos(elapsed / 700)));
    void gatewayService.publish("audio-visualizer", { label: "", level }).catch(() => undefined);
    if (done) clearInterval(timer);
  }, VISUALIZER_TICK_MS);
}

async function publishSample(route: OverlayRoute): Promise<void> {
  const now = Date.now();
  switch (route) {
    case "shoutout":
      return gatewayService.publish(route, { displayName: "CactusFriend", message: "Go and say hi!", isTest: true });
    case "raid-outgoing":
      return gatewayService.publish(route, { target: "CactusFriend", viewers: 42, isTest: true });
    case "commercial-break":
      // Der Renderer zählt nicht selbst: Der Publisher tickt von 15 Sekunden bis 0 (ein neuer Klick startet neu).
      triggerCommercialBreakOverlay(15, "Ad break (test)");
      return;
    case "clip-replay":
      // Ohne Clip-Adresse: Das Overlay zeigt seine Testkarte (wie im Stream-Probelauf).
      return gatewayService.publish(route, {
        isTest: true,
        testId: crypto.randomUUID(),
        expiresAtMs: now + 6_000,
        message: "Clip replay (test)",
      });
    case "emote-gigantify":
      return gatewayService.publish(route, { emoteUrl: SAMPLE_EMOTE_URL, text: "Test", durationMs: 6000, isTest: true });
    case "kofi":
      // Bewusst ohne Betrag und Währung.
      return kofiService.publishEvent({ type: "donation", from: "Cactus supporter", text: "Thank you for the stream!" });
    case "stream-info":
      return gatewayService.publish(route, { title: "Playing with the bot (test)", game: "Just Chatting", viewers: 123, uptime: 42, isTest: true });
    case "goals":
      return gatewayService.publish(route, {
        goals: [
          { label: "Follower goal", current: 37, target: 50 },
          { label: "Sub goal", current: 8, target: 20 },
        ],
        isTest: true,
      });
    case "subathon":
      return gatewayService.publish(route, { label: "Subathon (test)", endsAtMs: now + 45 * 60_000, current: 12, goal: 50, isTest: true });
    case "poll-prediction":
      return gatewayService.publish(route, {
        title: "Which game next? (test)",
        status: "running",
        options: [
          { label: "Cactus Quest", votes: 12 },
          { label: "Desert Run", votes: 7 },
          { label: "Pot Plant", votes: 3 },
        ],
        isTest: true,
      });
    case "session-recap":
      return gatewayService.publish(route, {
        stats: [
          { label: "Followers", value: 12 },
          { label: "Subscriptions", value: 5 },
          { label: "Gifted subs", value: 3 },
          { label: "Bits", value: 500 },
          { label: "Raids", value: 1 },
          { label: "Events total", value: 21 },
        ],
        isTest: true,
      });
    case "community":
      return gatewayService.publish(route, {
        feed: [
          { text: "New follower: CactusViewer", atMs: now - 60_000 },
          { text: "New subscription: CactusFan (tier 1)", atMs: now - 30_000 },
          { text: "Raid from CactusFriend (42 viewers)", atMs: now - 5_000 },
        ],
        isTest: true,
      });
    case "channel-points":
      return gatewayService.publish(route, {
        feed: [{ user: "CactusViewer", title: "Hydrate!", message: "Cheers", atMs: now }],
        isTest: true,
      });
    case "fusion-chat":
      return gatewayService.publish(route, {
        messages: [
          { platform: "twitch", user: "CactusViewer", colorHex: "#6ee7b7", text: "Hello from the test message!" },
          { platform: "youtube", user: "CactusFan", text: "Looks great in OBS." },
        ],
        isTest: true,
      });
    case "song-queue":
      return gatewayService.publish(route, {
        queue: [
          {
            videoId: "test-now",
            title: "Cactus Song (test)",
            channelTitle: "Test Channel",
            requestedBy: { userId: "test-1", displayName: "CactusViewer" },
            state: "playing",
            durationSec: 180,
            positionSec: 42,
          },
          {
            videoId: "test-next",
            title: "Desert Groove (test)",
            channelTitle: "Test Channel",
            requestedBy: { userId: "test-2", displayName: "CactusFan" },
            state: "queued",
            durationSec: 210,
          },
        ],
      });
    case "audio-visualizer":
      runVisualizerTest();
      return;
    default:
      throw new Error(`no overlay test for route "${route}"`);
  }
}

/**
 * Schickt das Beispiel der Route. Wirft ehrlich, wenn das Gateway oder OBS-Seite nicht antwortet; ohne Kopplung
 * wird nichts gesendet (`unpaired`).
 */
export async function sendOverlayTest(route: OverlayRoute): Promise<OverlayTestResult> {
  if (!hasOverlayTest(route)) throw new Error(`no overlay test for route "${route}"`);
  if (findTokenForRoute(route as Parameters<typeof findTokenForRoute>[0]) === null) return "unpaired";
  await publishSample(route);
  if (!RESTORED_ROUTES.has(route)) return "sent";
  // Ein zweiter Klick verlängert die Anzeige: nur die jüngste Wiederherstellung zählt.
  const pending = restoreTimers.get(route);
  if (pending !== undefined) clearTimeout(pending);
  restoreTimers.set(
    route,
    setTimeout(() => {
      restoreTimers.delete(route);
      void restoreRealState(route);
    }, TEST_VIEW_MS),
  );
  return "sent-restoring";
}
