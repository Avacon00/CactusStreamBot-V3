/**
 * Provider "piper" (§23): separat betriebener HTTP-Endpunkt (keine gebündelte
 * Engine). POST {text, voice?} → Audio-Bytes; Content-Type der Antwort wird
 * übernommen (üblich: audio/wav).
 *
 * - Token optional: nur wenn tokenSecretKey gesetzt IST, wird ein
 *   gespeichertes Secret erwartet (immer `tts.piper.token`, nie ein anderes) — konfiguriert-aber-nicht-gespeichert ist
 *   ein ehrlicher Fehler (kein anonymer Fallback hinter dem Rücken).
 * - Endpoint-URL wird validiert (http/https); Fehlermeldungen tragen nie
 *   das Token.
 * - Erreichbar ist nur ein Endpunkt auf diesem Rechner (lib/local-endpoint.ts, passend zur WebView-CSP).
 *   Andere Hosts werden mit klarer Meldung abgelehnt, statt erst beim Senden blockiert zu werden.
 */

import { TTS_PROVIDER_SECRETS } from "@cactus/contracts";
import { isLocalEndpoint } from "@/lib/local-endpoint";
import { securityService } from "@/services/security";
import type { TtsProviderAdapter } from "../queue";
import { bytesToBase64 } from "./local";

export const piperAdapter: TtsProviderAdapter = {
  id: "piper",

  async synthesizeAudio(text, ctx) {
    const s = ctx.settings.providers.piper;
    const endpoint = (s.endpointUrl ?? "").trim();
    if (endpoint === "") {
      throw new Error("Piper: no endpoint URL configured");
    }
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      throw new Error(`Piper: invalid endpoint URL: ${endpoint}`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error(`Piper: unsupported protocol ${url.protocol} (expected http/https)`);
    }

    if (!isLocalEndpoint(url)) {
      throw new Error("Piper: only an endpoint on this computer (127.0.0.1 or localhost) is reachable");
    }

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (s.tokenSecretKey !== "") {
      const token = await securityService.decryptSecret(TTS_PROVIDER_SECRETS.piperToken);
      if (token === null || token === "") {
        throw new Error("Piper: a token secret key is configured but no token is stored");
      }
      headers.Authorization = `Bearer ${token}`;
    }

    const model = (s.model ?? "").trim();
    const res = await fetch(url, {
      method: "POST",
      signal: ctx.signal,
      headers,
      body: JSON.stringify({ text, ...(model !== "" ? { voice: model } : {}) }),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 200);
      throw new Error(`Piper HTTP ${res.status}: ${detail}`);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0) {
      throw new Error("Piper returned no audio data");
    }
    const rawMime = res.headers.get("content-type");
    const mime = rawMime ? (rawMime.split(";")[0] ?? rawMime).trim() : "audio/wav";
    return {
      blob: new Blob([bytes], { type: mime }),
      base64: bytesToBase64(bytes),
      mime,
    };
  },
};
