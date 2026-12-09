/**
 * useConnectionStore (§4.4/§4.5/§11): getrennte Verbindungszustände.
 * Twitch hält chat/events/api getrennt — ein gespeichertes Token ist kein
 * „verbunden". Reine Setter; die Connection-Services melden Zustände.
 *
 * Entscheidung 13.11.2026 (Klasse E): Der Zweig `deck`/`setDeck` ist ENTFERNT.
 * Die App hat kein Deck-SDK/Plugin; seit dem Umbau zeigt jede Deck-Anzeige
 * (Sidebar, Dashboard, LocalControl-Karte) den festen Wahrzustand
 * „disconnected" mit devices.noSdk als Grund. Ein Store-Feld ohne Schreiber
 * und ohne Leser wäre toter Bestand, der nur zu Scheinzuständen einlädt.
 * Kehrt ein echtes Plugin zurück, bekommt es hier einen eigenen Zweig MIT
 * Schreiber — dann, nicht vorher.
 */

import { create } from "zustand";
import type { ConnectionState, ProviderConnection } from "@cactus/contracts";

function initial(state: ConnectionState = "not-configured"): ProviderConnection {
  return { state };
}

/** Setter ersetzen den Zustand komplett (kein Merging von Alt-Werten). */
function withUpdate(state: ConnectionState, detail?: string): ProviderConnection {
  return { state, detail, checkedAt: new Date().toISOString() };
}

export interface TwitchConnections {
  chat: ProviderConnection;
  events: ProviderConnection;
  api: ProviderConnection;
  activeChannel?: string;
}

export interface ConnectionStateStore {
  twitch: TwitchConnections;
  youtube: { chat: ProviderConnection };
  obs: ProviderConnection;

  setTwitch: (part: "chat" | "events" | "api", state: ConnectionState, detail?: string) => void;
  setTwitchIdentity: (login: string, activeChannel: string | undefined) => void;
  setYoutube: (part: "chat", state: ConnectionState, detail?: string) => void;
  setObs: (state: ConnectionState, detail?: string) => void;
  /** Alle Zustände zurück (z. B. bei Abmelden/Neustart der Verbindungsdienste). */
  resetAll: () => void;
}

export const useConnectionStore = create<ConnectionStateStore>((set) => ({
  twitch: { chat: initial(), events: initial(), api: initial() },
  youtube: { chat: initial() },
  obs: initial(),

  setTwitch: (part, state, detail) =>
    set((s) => ({
      twitch: {
        ...s.twitch,
        [part]: withUpdate(state, detail),
        ...(part === "api" && state !== "connected" ? { activeChannel: undefined } : {}),
      },
    })),

  setTwitchIdentity: (login, activeChannel) =>
    set((s) => ({ twitch: { ...s.twitch, api: withUpdate("connected", login), activeChannel } })),

  setYoutube: (part, state, detail) =>
    set((s) => ({ youtube: { ...s.youtube, [part]: withUpdate(state, detail) } })),

  setObs: (state, detail) => set({ obs: withUpdate(state, detail) }),

  resetAll: () =>
    set({
      twitch: { chat: initial(), events: initial(), api: initial() },
      youtube: { chat: initial() },
      obs: initial(),
    }),
}));
