/**
 * Geräte-/Deck-Integrationen (§16).
 *
 * Ein Hardwarelabel in der UI ist keine Hardwareabnahme. Trennung zwischen
 * Desktop-Gateway, Stream-Deck-Plugin, OpenDeck (Linux, benötigt lokale Node-Laufzeit),
 * StreamDock/VSD und Ulanzi bleibt erhalten. Elgato Key Light ist ein eigener Geräteadapter.
 */

import type { ProviderConnection } from "./connection";

export type DeckIntegrationId = "stream-deck" | "opendeck" | "streamdock" | "ulanzi";

export const DECK_INTEGRATIONS: DeckIntegrationId[] = ["stream-deck", "opendeck", "streamdock", "ulanzi"];

export interface DeviceConnection extends ProviderConnection {
  integrationId?: DeckIntegrationId;
}

export interface PairingInfo {
  integrationId: DeckIntegrationId;
  /** Pairing-Code/Token für die Plugin-Verbindung mit dem Desktop-Gateway. */
  pairingCode: string;
  port: number;
  pairedAt?: string;
}

/** Elgato Key Light — eigener Geräteadapter (§16). */
export interface KeyLightSettings {
  host: string;
  /** Default 9123. */
  port: number;
  lightName?: string;
}

/** Eine konfigurierte Lampe; mehrere Lampen liegen als Liste unter `devices.keylight.lights`. */
export interface KeyLightEntry {
  /** Anzeigename (leer = „Lampe N“ in der Oberfläche). */
  name: string;
  host: string;
  port: number;
}

export interface KeyLightState {
  on: boolean;
  brightness: number;
  temperature: number;
}

export interface UlanziSettings {
  /** Ulanzi TC001 etc., lokales HTTP. */
  host: string;
  port: number;
  enabled: boolean;
}

/** Discord-Webhooks bleiben klar begrenzt: nur vordefinierte Nachrichtentypen, keine frei ausführbaren Skripte (§16). */
export type DiscordNotificationEvent = "stream-live" | "stream-offline" | "giveaway-winner" | "song-request" | "action";

export interface DiscordSettings {
  webhookEnabled: boolean;
  /** Webhook-URL liegt unter Secret-Key discord.webhookUrl (§10). */
  events: DiscordNotificationEvent[];
}
