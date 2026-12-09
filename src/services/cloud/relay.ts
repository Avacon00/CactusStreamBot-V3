/**
 * Cloud-Relay (§18): Aktions-Poll gegen die Server-Edition.
 *
 * EHRLICHE GRENZE: Die Server-Edition (Stufe F) existiert noch nicht. Dieser
 * Client implementiert den hiermit FESTGELEGTEN Endpunkt-Contract:
 *   GET  {baseUrl}/relay/actions  → 200 {actions: RelayAction[]}
 *   POST {baseUrl}/relay/ack      → 204 (Body {id})
 * Auth: `Authorization: Bearer <cloud.bridgeToken>`, Mandant via Header
 * `X-Tenant-Id` — die Mandants-ID stammt aus der LOKALEN Bridge-Konfiguration
 * und wird nie aus Server-/Browser-Datensätzen übernommen (§18).
 *
 * Generationen (§18): Jeder Poll bekommt eine neue Generation; Konfig-Wechsel
 * erhöhen den Zähler zusätzlich, damit ein laufender (veralteter) Poll die
 * Anzeige nicht mit einer überholten Meldung überschreibt — die Seite
 * vergleicht result.generation mit dem aktuellen Stand.
 *
 * Zustände strikt getrennt: ok (Aktionen) ≠ empty (Antwort ohne Aktionen) ≠
 * auth-error (401/403, fehlendes Token/Scope) ≠ network-error (Netz/5xx).
 */

import type { RelayAction, RelayActionType, RelayPollResult, SyncBridgeConfig } from "@cactus/contracts";
import { securityService } from "@/services/security";

const RELAY_ACTION_TYPES: RelayActionType[] = [
  "chat-message",
  "mod-action",
  "tts",
  "sound",
  "overlay-event",
];

const FETCH_TIMEOUT_MS = 15000;

let generation = 0;

/** Gültige RelayAction aus unbekannten Server-JSON filtern (defensiv). */
function parseAction(raw: unknown): RelayAction | null {
  if (typeof raw !== "object" || raw === null) return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.id !== "string" || v.id === "") return null;
  if (typeof v.type !== "string" || !RELAY_ACTION_TYPES.includes(v.type as RelayActionType)) {
    return null;
  }
  if (typeof v.payload !== "object" || v.payload === null) return null;
  if (typeof v.createdAtMs !== "number" || !Number.isFinite(v.createdAtMs)) return null;
  return {
    id: v.id,
    type: v.type as RelayActionType,
    payload: v.payload as Record<string, unknown>,
    createdAtMs: v.createdAtMs,
    ...(typeof v.ackedAt === "number" ? { ackedAt: v.ackedAt } : {}),
  };
}

async function readToken(config: SyncBridgeConfig): Promise<string | null> {
  const token = await securityService.decryptSecret(config.tokenSecretKey);
  return token !== null && token !== "" ? token : null;
}

/** Fehlermeldung aus HTTP-Body (JSON .error oder Rohtext, gekürzt) — nie Tokens. */
async function readErrorDetail(res: Response): Promise<string> {
  try {
    const text = await res.text();
    try {
      const parsed = JSON.parse(text) as { error?: unknown };
      if (parsed && typeof parsed.error === "string" && parsed.error) return parsed.error;
    } catch {
      // kein JSON — Rohtext (gekürzt)
    }
    return text.slice(0, 200) || res.statusText;
  } catch {
    return res.statusText;
  }
}

export const cloudRelay = {
  /** Aktuelle Generation (zum Vergleich mit Ergebnis-Generationen). */
  getGeneration(): number {
    return generation;
  },

  /**
   * Konfig-Wechsel/Relay-Neustart: Zähler erhöhen — laufende Polls dieser
   * Generation gelten danach als veraltet (Seite verwirft ihre Meldungen).
   */
  bumpGeneration(): void {
    generation += 1;
  },

  /** Ein Poll-Durchlauf; wirft nie (Ergebnis-Zustände statt Exceptions). */
  async pollOnce(config: SyncBridgeConfig): Promise<RelayPollResult> {
    const myGeneration = ++generation;

    if (!config.scopes.includes("relay:read")) {
      return {
        kind: "auth-error",
        message: "bridge token lacks the relay:read scope",
        generation: myGeneration,
      };
    }

    let token: string | null;
    try {
      token = await readToken(config);
    } catch (err) {
      return {
        kind: "auth-error",
        message: `bridge token unreadable: ${err instanceof Error ? err.message : String(err)}`,
        generation: myGeneration,
      };
    }
    if (token === null) {
      return {
        kind: "auth-error",
        message: "no bridge token stored (Settings → Cloud)",
        generation: myGeneration,
      };
    }

    let res: Response;
    try {
      res = await fetch(`${config.baseUrl}/relay/actions`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Tenant-Id": config.tenantId,
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (err) {
      return {
        kind: "network-error",
        message: `relay unreachable: ${err instanceof Error ? err.message : String(err)}`,
        retryable: true,
        generation: myGeneration,
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        kind: "auth-error",
        message: `relay rejected the bridge token (HTTP ${res.status}): ${await readErrorDetail(res)}`,
        generation: myGeneration,
      };
    }
    if (!res.ok) {
      return {
        kind: "network-error",
        message: `relay answered HTTP ${res.status}: ${await readErrorDetail(res)}`,
        retryable: res.status >= 500,
        generation: myGeneration,
      };
    }

    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return {
        kind: "network-error",
        message: "relay answered with invalid JSON",
        retryable: false,
        generation: myGeneration,
      };
    }
    const rawActions = (body as { actions?: unknown } | null)?.actions;
    if (!Array.isArray(rawActions)) {
      // Ohne Aktionsliste ist die Antwort unbrauchbar — das ist etwas anderes als „nichts zu tun“.
      return {
        kind: "network-error",
        message: "relay answered without an action list",
        retryable: false,
        generation: myGeneration,
      };
    }
    const actions = rawActions
      .map(parseAction)
      .filter((a): a is RelayAction => a !== null);

    return actions.length === 0
      ? { kind: "empty", generation: myGeneration }
      : { kind: "ok", actions, generation: myGeneration };
  },

  /**
   * Aktion quittieren (Contract Stufe F). Wirft bei Fehlschlag — der
   * Verbraucher (Hooks-Schicht) entscheidet über Wiederholung; ohne Ack
   * würde der Server die Aktion erneut ausliefern.
   */
  async ack(config: SyncBridgeConfig, actionId: string): Promise<void> {
    if (!config.scopes.includes("relay:write")) {
      throw new Error("bridge token lacks the relay:write scope");
    }
    const token = await readToken(config);
    if (token === null) {
      throw new Error("no bridge token stored (Settings → Cloud)");
    }
    const res = await fetch(`${config.baseUrl}/relay/ack`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Tenant-Id": config.tenantId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ id: actionId }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`relay ack failed (HTTP ${res.status}): ${await readErrorDetail(res)}`);
    }
  },
};
