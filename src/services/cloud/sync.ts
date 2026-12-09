/**
 * cloudSyncService (§18): Hybrid-Sync mit der Server-Edition.
 *
 * EHRLICHE GRENZE: Die Server-Edition (Stufe F) existiert noch nicht. Dieser
 * Client legt den Endpunkt-Contract fest:
 *   POST {baseUrl}/sync/push  ← SyncPushPayload   → 2xx
 *   POST {baseUrl}/sync/pull  → SyncPullPayload
 * Auth: `Authorization: Bearer <cloud.bridgeToken>`, Mandant via `X-Tenant-Id`
 * aus der LOKALEN Konfiguration (nie aus Server-Datensätzen, §18).
 *
 * Richtungsautorität (SYNC_AUTHORITY): commands/moderation sind DESKTOP-
 * autoritativ. Konsequenzen:
 * - push exportiert den vollen lokalen Stand (commandsRepo + moderation.rules).
 * - pull importiert über commandsRepo.importCommands — Namenskollisionen
 *   werden ÜBERSPRUNGEN (lokale Befehle nie überschrieben), Integrierte
 *   bleiben geschützt; moderationRules aus dem Pull werden IGNORIERT.
 *
 * §06: Lesefehler lokal → Fehlerzustand, NIEMALS leerer Push. Zustände:
 * SyncOperationState (idle/running/ok/empty/error) — die Seite fängt
 * zusätzlich unerwartete Würfe ab.
 *
 * getLastSyncMs ist SYNCHRON (Pin cloud-sync-section): Zeitstempel im Speicher
 * seit App-Start — SETTINGS_KEYS (gefroren) hat keinen Persistenz-Key dafür,
 * also kein über Neustarts hinweg vorgetäuschter „letzte Synchronisation"-Wert.
 */

import type {
  BaseUrlRejection,
  ModRule,
  RelayPollResult,
  SettingsValue,
  SyncBridgeConfig,
  SyncOperationState,
  SyncPullPayload,
  SyncPushPayload,
  SyncScope,
} from "@cactus/contracts";
import { SYNC_SCOPES } from "@cactus/contracts";
import { isLocalEndpoint } from "@/lib/local-endpoint";
import { commandsRepo, settingsRepo } from "@/services/database";
import { securityService } from "@/services/security";
import { cloudRelay } from "./relay";

const FETCH_TIMEOUT_MS = 20000;

/** Letzter erfolgreicher Sync (push/pull) — nur im Speicher seit App-Start. */
let lastSyncMs: number | null = null;

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/**
 * SYNCHRONE Base-Url-Prüfung (Pin: cloud-sync-section ruft vor dem Speichern).
 * Ablehnungsgründe sind Produktzustände (BaseUrlRejection), keine Defaults.
 * http: ist nur auf Loopback UND mit ausgewiesener Ausnahme erlaubt — alles
 * andere ablehnen heißt „insecure-not-loopback".
 */
export function validateBaseUrl(
  url: string,
  opts: { allowInsecureLoopback: boolean },
): BaseUrlRejection | null {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return "invalid-url";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "invalid-url";
  if (parsed.username !== "" || parsed.password !== "") return "embedded-credentials";
  if (parsed.search !== "") return "has-query";
  if (parsed.hash !== "") return "has-fragment";
  if (parsed.protocol === "http:") {
    const host = parsed.hostname.toLowerCase();
    if (!LOOPBACK_HOSTS.includes(host) || !opts.allowInsecureLoopback) {
      return "insecure-not-loopback";
    }
  }
  if (!isLocalEndpoint(parsed)) return "not-local";
  return null;
}

interface BridgeConfigResult {
  config: SyncBridgeConfig | null;
  /** Menschenlesbarer Grund, warum die Konfiguration unbrauchbar ist. */
  reason: string | null;
}

async function readBridgeConfig(): Promise<BridgeConfigResult> {
  const all: Record<string, SettingsValue> = await settingsRepo.getAll();
  const baseUrl = typeof all["cloud.baseUrl"] === "string" ? (all["cloud.baseUrl"] as string).trim() : "";
  const tenantId =
    typeof all["cloud.tenantId"] === "string" ? (all["cloud.tenantId"] as string).trim() : "";
  const allowInsecureLoopback = all["cloud.allowInsecureLoopback"] === true;
  const rawScopes = Array.isArray(all["cloud.scopes"]) ? (all["cloud.scopes"] as unknown[]) : [];
  const scopes = rawScopes.filter(
    (s): s is SyncScope => typeof s === "string" && SYNC_SCOPES.includes(s as SyncScope),
  );

  if (baseUrl === "") {
    return { config: null, reason: "no bridge base URL stored (Settings → Cloud)" };
  }
  const rejection = validateBaseUrl(baseUrl, { allowInsecureLoopback });
  if (rejection !== null) {
    return { config: null, reason: `bridge base URL rejected: ${rejection}` };
  }
  if (tenantId === "") {
    return { config: null, reason: "no tenant ID stored (Settings → Cloud)" };
  }
  return {
    config: {
      baseUrl,
      tokenSecretKey: "cloud.bridgeToken",
      tenantId,
      scopes,
      allowInsecureLoopback,
    },
    reason: null,
  };
}

function errState(message: string, retryable: boolean, atMs: number): SyncOperationState {
  return { kind: "error", message, retryable, atMs };
}

async function readToken(config: SyncBridgeConfig): Promise<string | null> {
  const token = await securityService.decryptSecret(config.tokenSecretKey);
  return token !== null && token !== "" ? token : null;
}

/** Fehlerdetail aus HTTP-Body (JSON .error oder Rohtext, gekürzt) — nie Tokens. */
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

/** HTTP-Fehler in SyncOperationState übersetzen (401/403 nie retryable). */
function httpErrState(res: Response, detail: string, atMs: number): SyncOperationState {
  if (res.status === 401 || res.status === 403) {
    return errState(`bridge token rejected (HTTP ${res.status}): ${detail}`, false, atMs);
  }
  return errState(`server answered HTTP ${res.status}: ${detail}`, res.status >= 500, atMs);
}

/**
 * Prüft die Pull-Antwort VOR dem Import — eine Typzusicherung prüft zur Laufzeit nichts. Fehlende Listen sind
 * laut Contract erlaubt, falsche Formen nicht. `null` = brauchbar.
 */
function pullProblem(body: unknown, tenantId: string): string | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "server answered without a sync object";
  const payload = body as Record<string, unknown>;
  if (payload.version !== 1) {
    return `unsupported sync payload version: ${String(payload.version)} — only 1 is supported`;
  }
  if (payload.tenantId !== tenantId) return "server answered for a different tenant — nothing was imported";
  if (typeof payload.pulledAt !== "string") return "sync payload has no pulledAt timestamp";
  for (const field of ["commands", "aliases"]) {
    const list = payload[field];
    if (list === undefined) continue;
    if (!Array.isArray(list) || !list.every((entry) => typeof entry === "object" && entry !== null)) {
      return `sync payload field "${field}" is not a list of entries — nothing was imported`;
    }
  }
  return null;
}

export const cloudSyncService = {
  /** SYNCHRON (Pin): letzter erfolgreicher Sync seit App-Start, sonst null. */
  getLastSyncMs(): number | null {
    return lastSyncMs;
  },

  /** Lokalen Stand auf den Server schieben; liefert Zustände statt Würfe. */
  async push(): Promise<SyncOperationState> {
    let cfg: BridgeConfigResult;
    try {
      cfg = await readBridgeConfig();
    } catch (err) {
      return errState(
        `cloud settings unreadable: ${err instanceof Error ? err.message : String(err)}`,
        false,
        Date.now(),
      );
    }
    if (cfg.config === null) {
      return errState(cfg.reason ?? "cloud sync is not configured", false, Date.now());
    }
    if (!cfg.config.scopes.includes("sync:write")) {
      return errState("bridge token lacks the sync:write scope", false, Date.now());
    }

    let token: string | null;
    try {
      token = await readToken(cfg.config);
    } catch (err) {
      return errState(
        `bridge token unreadable: ${err instanceof Error ? err.message : String(err)}`,
        false,
        Date.now(),
      );
    }
    if (token === null) {
      return errState("no bridge token stored (Settings → Cloud)", false, Date.now());
    }

    // Payload aus lokalen Quellen — Lesefehler → Fehlerzustand, nie leerer Push (§06).
    let payload: SyncPushPayload;
    try {
      const commands = await commandsRepo.list();
      const aliases = await commandsRepo.listAliases();
      const all: Record<string, SettingsValue> = await settingsRepo.getAll();
      const rulesRaw = all["moderation.rules"];
      payload = {
        version: 1,
        tenantId: cfg.config.tenantId,
        commands,
        aliases,
        ...(Array.isArray(rulesRaw) ? { moderationRules: rulesRaw as ModRule[] } : {}),
        pushedAt: new Date().toISOString(),
      };
    } catch (err) {
      return errState(
        `local data could not be read — nothing was pushed: ${err instanceof Error ? err.message : String(err)}`,
        false,
        Date.now(),
      );
    }

    let res: Response;
    try {
      res = await fetch(`${cfg.config.baseUrl}/sync/push`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Tenant-Id": cfg.config.tenantId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (err) {
      return errState(
        `sync server unreachable: ${err instanceof Error ? err.message : String(err)}`,
        true,
        Date.now(),
      );
    }
    const atMs = Date.now();
    if (!res.ok) {
      return httpErrState(res, await readErrorDetail(res), atMs);
    }
    lastSyncMs = atMs;
    return { kind: "ok", atMs };
  },

  /**
   * Server-Stand ziehen und desktop-autoritativ importieren: Kollisionen
   * werden übersprungen, moderationRules ignoriert (SYNC_AUTHORITY, §18).
   */
  async pull(): Promise<SyncOperationState> {
    let cfg: BridgeConfigResult;
    try {
      cfg = await readBridgeConfig();
    } catch (err) {
      return errState(
        `cloud settings unreadable: ${err instanceof Error ? err.message : String(err)}`,
        false,
        Date.now(),
      );
    }
    if (cfg.config === null) {
      return errState(cfg.reason ?? "cloud sync is not configured", false, Date.now());
    }
    if (!cfg.config.scopes.includes("sync:read")) {
      return errState("bridge token lacks the sync:read scope", false, Date.now());
    }

    let token: string | null;
    try {
      token = await readToken(cfg.config);
    } catch (err) {
      return errState(
        `bridge token unreadable: ${err instanceof Error ? err.message : String(err)}`,
        false,
        Date.now(),
      );
    }
    if (token === null) {
      return errState("no bridge token stored (Settings → Cloud)", false, Date.now());
    }

    let res: Response;
    try {
      res = await fetch(`${cfg.config.baseUrl}/sync/pull`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Tenant-Id": cfg.config.tenantId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ version: 1, tenantId: cfg.config.tenantId }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (err) {
      return errState(
        `sync server unreachable: ${err instanceof Error ? err.message : String(err)}`,
        true,
        Date.now(),
      );
    }
    const atMs = Date.now();
    if (!res.ok) {
      return httpErrState(res, await readErrorDetail(res), atMs);
    }

    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return errState("server answered with invalid JSON", false, atMs);
    }
    const problem = pullProblem(body, cfg.config.tenantId);
    if (problem !== null) return errState(problem, false, atMs);
    const payload = body as SyncPullPayload;

    try {
      const result = await commandsRepo.importCommands({
        version: 1,
        exportedAt: payload.pulledAt,
        commands: payload.commands ?? [],
        aliases: payload.aliases ?? [],
      });
      lastSyncMs = atMs;
      return result.imported === 0 && result.skipped === 0
        ? { kind: "empty", atMs }
        : { kind: "ok", atMs };
    } catch (err) {
      return errState(
        `import failed: ${err instanceof Error ? err.message : String(err)}`,
        false,
        atMs,
      );
    }
  },

  /**
   * Relay-Poll (Pin: cloud-sync-section awaitt und fängt zusätzlich).
   * Konfigurations-/Token-Probleme werden auf „auth-error" abgebildet — die
   * Zustands-Union kennt keinen eigenen Config-Fehler; die Meldung ist explizit.
   */
  async pollRelay(): Promise<RelayPollResult> {
    let cfg: BridgeConfigResult;
    try {
      cfg = await readBridgeConfig();
    } catch (err) {
      return {
        kind: "auth-error",
        message: `cloud settings unreadable: ${err instanceof Error ? err.message : String(err)}`,
        generation: cloudRelay.getGeneration(),
      };
    }
    if (cfg.config === null) {
      return {
        kind: "auth-error",
        message: cfg.reason ?? "cloud relay is not configured",
        generation: cloudRelay.getGeneration(),
      };
    }
    return cloudRelay.pollOnce(cfg.config);
  },

  /**
   * Relay-Generation erhöhen (§18): nach einem Konfig-Wechsel (Base-URL,
   * Tenant, Token) gelten Ergebnisse laufender Polls als veraltet und die
   * Seite verwirft sie.
   */
  bumpRelayGeneration(): void {
    cloudRelay.bumpGeneration();
  },

  /** Aktuelle Relay-Generation — Vergleichsbasis für result.generation. */
  getRelayGeneration(): number {
    return cloudRelay.getGeneration();
  },
};
