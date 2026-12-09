/**
 * useTwitchTokenStore (16.11.2026): Restlaufzeit und Erneuerungszustand des
 * Twitch-Tokens für die Anzeige (Cockpit, Konten). Geschrieben ausschließlich
 * vom Token-Wächter (hooks/use-twitch-token.ts) — reine Anzeigedaten.
 */

import { create } from "zustand";
import type { TwitchTokenSource } from "@/services/twitch/auth";

export interface TwitchTokenState {
  /** unknown = noch nicht geprüft; none = kein Token gespeichert. */
  status: "unknown" | "none" | "ok" | "error";
  /** Ablaufzeitpunkt laut Twitch; null = unbekannt oder läuft nicht ab. */
  expiresAtMs: number | null;
  source: TwitchTokenSource | null;
  hasRefreshToken: boolean;
  /** Letzter Fehler beim Prüfen/Erneuern (sichtbar, §06). */
  error: string | null;
  checkedAtMs: number | null;
  update: (next: Partial<Omit<TwitchTokenState, "update">>) => void;
}

export const useTwitchTokenStore = create<TwitchTokenState>((set) => ({
  status: "unknown",
  expiresAtMs: null,
  source: null,
  hasRefreshToken: false,
  error: null,
  checkedAtMs: null,
  update: (next) => set(next),
}));
