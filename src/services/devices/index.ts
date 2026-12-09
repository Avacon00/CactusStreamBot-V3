/** Device adapters. Stream Deck pairing and actions: ./deck.ts; Node plugin: integrations/streamdeck. */

import type { KeyLightEntry, KeyLightState, UlanziSettings } from "@cactus/contracts";
import {
  keylightConfigured,
  keylightGetAll,
  keylightGetOne,
  keylightGetState,
  keylightSetAll,
  keylightSetOne,
  keylightSetState,
  type KeyLightStatus,
} from "./keylight";
import { getUlanzi, saveUlanzi, ulanziGetStats, ulanziSendNotify, type UlanziNotifyPayload } from "./ulanzi";

export type { UlanziNotifyPayload, KeyLightStatus };

export const devicesService = {
  /** Konfigurierte Key Lights (mehrere möglich). */
  keylightConfigured(): Promise<KeyLightEntry[]> {
    return keylightConfigured();
  },

  /** Zustand aller Lampen; je Lampe `state: null` = nicht erreichbar. */
  keylightGetAll(): Promise<KeyLightStatus[]> {
    return keylightGetAll();
  },

  keylightGetOne(entry: KeyLightEntry): Promise<KeyLightState | null> {
    return keylightGetOne(entry);
  },

  /** Teilzustand für eine einzelne Lampe setzen. */
  keylightSetOne(entry: KeyLightEntry, patch: Partial<KeyLightState>): Promise<KeyLightState | null> {
    return keylightSetOne(entry, patch);
  },

  /** Teilzustand für alle Lampen setzen. */
  keylightSetAll(patch: Partial<KeyLightState>): Promise<KeyLightStatus[]> {
    return keylightSetAll(patch);
  },

  /** Key-Light-State der ersten Lampe; null = nicht erreichbar/nicht konfiguriert (ehrlich). */
  keylightGetState(): Promise<KeyLightState | null> {
    return keylightGetState();
  },

  /** Teilzustand für alle Lampen setzen; liefert die erste; null = nicht erreichbar. */
  keylightSetState(patch: Partial<KeyLightState>): Promise<KeyLightState | null> {
    return keylightSetState(patch);
  },

  getUlanzi(): Promise<UlanziSettings | null> {
    return getUlanzi();
  },

  saveUlanzi(settings: UlanziSettings): Promise<void> {
    return saveUlanzi(settings);
  },

  ulanziGetStats(): Promise<Record<string, unknown> | null> {
    return ulanziGetStats();
  },

  ulanziSendNotify(payload: UlanziNotifyPayload): Promise<void> {
    return ulanziSendNotify(payload);
  },
};
