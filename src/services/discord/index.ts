/**
 * discordService (§16): Webhook-Benachrichtigungen, klar begrenzt auf die
 * vier vordefinierten Ereignistypen (DiscordNotificationEvent) — keine frei
 * ausführbaren Inhalte, keine Embeds mit Fremd-URLs.
 *
 * Sicherheit (§10): Die Webhook-URL ist ein registriertes Secret
 * (discord.webhookUrl) und enthält selbst ein Token — sie darf NIEMALS in
 * Fehlermeldungen/Logs auftauchen. Fehler nennen daher nur HTTP-Status/
 * Ursache, nie die URL.
 *
 * sendTest() wirft (UI zeigt Fehlermeldung); notify() ist für Hintergrund-
 * pfade (Hooks: stream-live/offline, giveaway-winner, song-request) und
 * liefert ehrlich true/false statt zu werfen — ein fehlgeschlagener Webhook
 * darf keine Moderations-/Recap-Aktion killen.
 */

import type { DiscordNotificationEvent, SettingsValue } from "@cactus/contracts";
import { settingsRepo } from "@/services/database";
import { securityService } from "@/services/security";

const TEST_MESSAGE = "CactusStreamBot V3 — Discord-Webhook-Test";
/** Höchstens so lange wartet ein Webhook-POST; sonst hängt z. B. der Testknopf bei einer toten Verbindung. */
const WEBHOOK_TIMEOUT_MS = 10_000;

/**
 * Validiert eine Discord-Webhook-URL (§10/§16). Gibt null zurück bei Gültigkeit,
 * sonst eine ehrliche Fehlermeldung — die URL selbst (enthält ein Token!) wird
 * NIE in die Meldung übernommen.
 */
export function validateDiscordWebhookUrl(raw: string): string | null {
  const value = raw.trim();
  if (value === "") return "empty Discord webhook URL";
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "not a valid URL (expected https://discord.com/api/webhooks/…)";
  }
  if (parsed.protocol !== "https:") {
    return `unsupported protocol "${parsed.protocol}" (only https: is accepted)`;
  }
  if (parsed.hostname !== "discord.com" && parsed.hostname !== "discordapp.com") {
    // Statische Meldung: kein Echo von URL-Bestandteilen (§10 — die URL kann
    // Token-Material enthalten; Hostnamen-Echo wäre zudem Input-Reflektion).
    return "unsupported host (expected discord.com)";
  }
  if (!parsed.pathname.startsWith("/api/webhooks/")) {
    return "path is not a webhook endpoint (expected /api/webhooks/…)";
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return "URL must not contain embedded credentials";
  }
  return null;
}

async function readWebhookUrl(): Promise<string | null> {
  const url = await securityService.decryptSecret("discord.webhookUrl");
  return url !== null && url.trim() !== "" ? url.trim() : null;
}

/** POST auf den Webhook; wirft mit status (ohne URL!) bei Fehlschlag. */
async function postWebhook(content: string): Promise<void> {
  const url = await readWebhookUrl();
  if (url === null) {
    throw new Error("no Discord webhook URL stored (Settings → Local Control)");
  }
  // Defense-in-depth: auch gespeicherte URLs prüfen — kein Roundtrip mit
  // Mülldaten, Fehlermeldung bleibt URL-frei (§10).
  const invalid = validateDiscordWebhookUrl(url);
  if (invalid !== null) {
    throw new Error(`stored Discord webhook URL is invalid: ${invalid}`);
  }
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Leere parse-Liste (Audit N2): Der Text kann von Zuschauern stammen und darf niemanden anpingen.
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      redirect: "error",
    });
  } catch (err) {
    // Die Meldung nennt nur die Ursache, nie die URL (§10).
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new Error(`Discord webhook timed out after ${WEBHOOK_TIMEOUT_MS / 1000} s`);
    }
    throw err;
  }
  // Discord antwortet 204 (ohne wait) — alles 2xx ist Erfolg.
  if (!res.ok) {
    throw new Error(`Discord webhook failed (HTTP ${res.status})`);
  }
}

export const discordService = {
  /** Liest die Webhook-Metadaten mit dem Token. */
  async checkWebhook(input: string, signal: AbortSignal): Promise<boolean> {
    const value = input.trim() || await readWebhookUrl();
    if (value === null || validateDiscordWebhookUrl(value) !== null) return false;
    const url = new URL(value);
    const match = /^\/api\/webhooks\/(\d+)\/[A-Za-z0-9._-]+\/?$/.exec(url.pathname);
    if (!match || url.port !== "") return false;
    const endpoint = new URL(url.pathname.replace(/\/$/, ""), "https://discord.com");
    const response = await fetch(endpoint, { method: "GET", redirect: "error", signal });
    if (!response.ok) return false;
    const webhook = await response.json() as { id?: unknown } | null;
    return webhook?.id === match[1];
  },

  /** Testnachricht senden (UI-Button); wirft bei Fehlern. */
  async sendTest(): Promise<void> {
    await postWebhook(TEST_MESSAGE);
  },

  /**
   * Ereignis senden, WENN Webhooks aktiviert sind und der Ereignistyp in
   * discord.events ausgewählt ist. Liefert false bei deaktiviert/abgewählt/
   * Fehler (console.warn) — Hintergrundpfade werfen nicht (§06: der
   * Primäraktion ist der Webhook nachgeordnet).
   */
  async notify(event: DiscordNotificationEvent, text: string): Promise<boolean> {
    try {
      const all: Record<string, SettingsValue> = await settingsRepo.getAll();
      if (all["discord.webhookEnabled"] !== true) return false;
      const events = Array.isArray(all["discord.events"])
        ? (all["discord.events"] as DiscordNotificationEvent[])
        : [];
      if (!events.includes(event)) return false;
      await postWebhook(text);
      return true;
    } catch (err) {
      console.warn("[discord] notify failed", err instanceof Error ? err.message : String(err));
      return false;
    }
  },
};
