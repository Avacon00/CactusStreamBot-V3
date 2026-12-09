/**
 * Hybrid-Sync + Relay (§18).
 *
 * Kein vollständiger Desktop-Backuptransfer. Behauptet wird KEINE generelle
 * bidirektionale Echtzeitsynchronisation. Ein erfolgreich beantworteter Relay-Poll
 * mit leerer Aktionsliste ist etwas anderes als keine brauchbare Antwort —
 * deshalb ist RelayPollResult eine explizite Zustands-Union.
 */

import type { CommandWithTimer, CommandAlias } from "./commands";
import type { ModRule } from "./moderation";

export type SyncScope = "sync:read" | "sync:write" | "relay:read" | "relay:write";

export const SYNC_SCOPES: SyncScope[] = ["sync:read", "sync:write", "relay:read", "relay:write"];

/**
 * Bridge-Konfiguration. Ein Sync-Bridge-Token bindet Mandant und Scopes.
 * Fremde Mandanten-IDs werden nie akzeptiert, nur weil der Browser sie mitschickt.
 */
export interface SyncBridgeConfig {
  /** Server auf diesem Rechner; URLs mit eingebetteten Credentials/Query/Fragment werden abgelehnt. */
  baseUrl: string;
  /** Registrierter Secret-Key des Bridge-Tokens. */
  tokenSecretKey: "cloud.bridgeToken";
  tenantId: string;
  scopes: SyncScope[];
  /** Loopback darf lokal unverschlüsselt sein — muss als Ausnahme AUSGEWIESEN werden. */
  allowInsecureLoopback: boolean;
}

/** Richtungsmatrix (§18): welche Daten in welche Richtung maßgeblich sind. */
export type SyncAuthority = "desktop" | "server";

export const SYNC_AUTHORITY: Record<"commands" | "moderation", SyncAuthority> = {
  commands: "desktop",
  moderation: "desktop",
};

export interface SyncPushPayload {
  version: 1;
  tenantId: string;
  commands?: CommandWithTimer[];
  aliases?: CommandAlias[];
  moderationRules?: ModRule[];
  pushedAt: string;
}

export interface SyncPullPayload {
  version: 1;
  tenantId: string;
  commands?: CommandWithTimer[];
  aliases?: CommandAlias[];
  moderationRules?: ModRule[];
  pulledAt: string;
}

export type RelayActionType = "chat-message" | "mod-action" | "tts" | "sound" | "overlay-event";

export interface RelayAction {
  id: string;
  type: RelayActionType;
  payload: Record<string, unknown>;
  createdAtMs: number;
  ackedAt?: number;
}

/**
 * Drei+ Zustände klar getrennt (§18): ok (mit/ohne Aktionen), leer, Auth-Fehler,
 * Netzwerkfehler. Ein alter Poll darf nach URL-/Auth-Wechsel keine neue Fehlermeldung
 * überschreiben — dafür trägt jedes Ergebnis eine Generation.
 */
export type RelayPollResult =
  | { kind: "ok"; actions: RelayAction[]; generation: number }
  | { kind: "empty"; generation: number }
  | { kind: "auth-error"; message: string; generation: number }
  | { kind: "network-error"; message: string; retryable: boolean; generation: number };

export type SyncOperationState =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "ok"; atMs: number }
  | { kind: "empty"; atMs: number }
  | { kind: "error"; message: string; retryable: boolean; atMs: number };

/** Base-Url-Validierung: Ablehnungsgründe sind Produktzustände, keine stillen Defaults. */
export type BaseUrlRejection = "embedded-credentials" | "has-query" | "has-fragment" | "insecure-not-loopback" | "invalid-url" | "not-local";
