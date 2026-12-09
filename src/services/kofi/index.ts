/**
 * kofiService (§16/§4.9): Ko-fi-Konfiguration + Overlay-Speisung der Route
 * "kofi". Payload-Vertrag (src-tauri/assets/overlays/kofi.html):
 * {type?, from?, amount?, text?} — Beträge UNVERÄNDERT weiterreichen (keine
 * erfundene Währung/Formatierung, §07).
 *
 * Ehrliche Grenze: Ko-fi liefert Webhooks an eine öffentlich erreichbare URL —
 * die Desktop-App kann KEINE Webhooks empfangen. Echtzeit-Ereignisse speist
 * daher die Server-Edition/Relay (Stufe F); kofi.token (Secret) ist für deren
 * Webhook-Verifikation registriert. Kein Scheinempfang in der Desktop-App.
 *
 * Verdrahtung 13.11.2026 (Klasse E): Die KofiCard (local-control-section)
 * liest über getConfig und schreibt über saveConfig — die Validierung liegt
 * damit auf dem einzigen Persistenzpfad. publishEvent hat mit dem Test-Knopf
 * der Karte seinen ersten echten Aufrufer (sichtbar als Test gekennzeichnet,
 * ohne erfundenen Betrag); der Relay-Pfad bleibt der spätere Echtzeit-Sender.
 */

import type { SettingsValue } from "@cactus/contracts";
import { settingsRepo } from "@/services/database";
import { gatewayService } from "@/services/gateway";

export interface KofiConfig {
  enabled: boolean;
  overlayUrl: string;
}

/** Payload der Overlay-Route "kofi" (Felder laut kofi.html). */
export interface KofiOverlayEvent {
  /** z. B. "donation", "commission", "shop order" — Klartext vom Sender. */
  type?: string;
  from?: string;
  /** Betrag unverändert (String/Number der Quelle), keine Formatierung. */
  amount?: string | number;
  text?: string;
}

/**
 * Validiert die Ko-fi-Overlay-URL (§16). Leer = „nicht gesetzt" und bleibt
 * erlaubt (das Overlay blendet dann nichts ein). Sonst: parsebar, https:,
 * keine eingebetteten Credentials. Der Host bleibt FREI — Ko-fi liefert
 * Overlay-URLs von eigenen Domains/CDNs, eine Hostliste wäre Ratearbeit.
 * Fehlermeldungen nennen den Grund, nie die URL (§10).
 */
export function validateKofiOverlayUrl(raw: string): string | null {
  const value = raw.trim();
  if (value === "") return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "not a valid URL (expected https://…)";
  }
  if (parsed.protocol !== "https:") {
    return `unsupported protocol "${parsed.protocol}" (only https: is accepted)`;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return "URL must not contain embedded credentials";
  }
  return null;
}

export const kofiService = {
  async getConfig(): Promise<KofiConfig> {
    const all: Record<string, SettingsValue> = await settingsRepo.getAll();
    return {
      enabled: all["kofi.enabled"] === true,
      overlayUrl:
        typeof all["kofi.overlayUrl"] === "string" ? (all["kofi.overlayUrl"] as string) : "",
    };
  },

  async saveConfig(config: KofiConfig): Promise<void> {
    const trimmed = config.overlayUrl.trim();
    // Vor dem Persistieren prüfen — keine Müll-URLs in den Settings (§06).
    const invalid = validateKofiOverlayUrl(trimmed);
    if (invalid !== null) {
      throw new Error(`Ko-fi overlay URL is invalid: ${invalid}`);
    }
    await settingsRepo.setMany([
      ["kofi.enabled", config.enabled],
      ["kofi.overlayUrl", trimmed],
    ]);
  },

  /**
   * Ko-fi-Ereignis auf die Overlay-Route publizieren. Wirft bei Gateway-Stopp/
   * fehlendem Pairing — kein Scheinerfolg (§06).
   */
  async publishEvent(event: KofiOverlayEvent): Promise<void> {
    const payload: Record<string, unknown> = {};
    if (event.type !== undefined) payload.type = event.type;
    if (event.from !== undefined) payload.from = event.from;
    if (event.amount !== undefined) payload.amount = event.amount;
    if (event.text !== undefined) payload.text = event.text;
    await gatewayService.publish("kofi", payload);
  },
};
