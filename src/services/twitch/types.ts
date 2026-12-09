/**
 * Geteilte Twitch-Typen (§4.9 types.ts): Device-Flow-Vertrag, Credentials,
 * Zustands-Listener. Von auth/api/chat/eventsub/connection importiert —
 * keine Zyklen, keine Logik.
 *
 * DeviceFlowSession ist der PIN aus SetupWizard.tsx + accounts-section.tsx:
 * beide Consumer halten `flow.userCode`/`flow.verificationUri` vor und rufen
 * `poll()` in einer Schleife auf, die bei "pending" SOFORT weiterläuft —
 * poll() muss die Wartezeit (interval) daher selbst überbrücken.
 */

import type { ConnectionState } from "@cactus/contracts";

/** Ergebnis eines poll()-Aufrufs — ehrliche Zustände, keine Simulation (§07). */
export type DeviceFlowPollResult =
  | { status: "pending" }
  | { status: "success"; channelName?: string; channelId?: string }
  | { status: "expired" }
  | { status: "denied" };

/**
 * Laufender Device-Code-Flow. `poll()` blockiert intern bis zum nächsten
 * erlaubten Versuch (interval; bei slow_down +5s) und meldet dann den
 * Twitch-Zustand 1:1 (authorization_pending → pending, expired_token →
 * expired, access_denied → denied, Token erhalten → success).
 */
export interface DeviceFlowSession {
  userCode: string;
  verificationUri: string;
  expiresInSec: number;
  poll: () => Promise<DeviceFlowPollResult>;
}

/** Zustandsmeldung eines Teilkanals (chat/events/api) an den Orchestrator. */
export type TwitchStateListener = (state: ConnectionState, detail?: string) => void;
