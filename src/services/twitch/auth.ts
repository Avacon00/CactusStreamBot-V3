/** Twitch public-client device authorization and token lifecycle. */
import { BASE_TWITCH_SCOPES, FEATURE_SCOPES, type SettingsValue, type TwitchFeature } from "@cactus/contracts";
import { getDb, settingsRepo } from "@/services/database";
import { securityService } from "@/services/security";
import type { DeviceFlowPollResult, DeviceFlowSession } from "./types";

export type { DeviceFlowSession, DeviceFlowPollResult } from "./types";

const DEVICE_URL = "https://id.twitch.tv/oauth2/device";
const TOKEN_URL = "https://id.twitch.tv/oauth2/token";
const VALIDATE_URL = "https://id.twitch.tv/oauth2/validate";
const USERS_URL = "https://api.twitch.tv/helix/users";
/**
 * Refresh für Tokens von twitchtokengenerator.com (16.11.2026). Deren geteilte
 * Twitch-App ist vertraulich: Twitch selbst erneuert solche Tokens nur mit dem
 * Client-Secret, das nur der Dienst kennt. Doku: twitchtokengenerator.com/docs
 * (POST, JSON {refresh_token} → {success, access_token, refresh_token,
 * expires_in, client_id, scopes}; Fehler {success:false, message}).
 */
const TTG_REFRESH_URL = "https://twitchtokengenerator.com/api/v2/tokens/refresh";

/**
 * OAuth-Client-ID der geteilten Twitch-App von twitchtokengenerator.com (Stand 27.11.2026, abgeglichen mit der
 * Client-ID, unter der Generator-Tokens in einem laufenden Profil erneuert werden; die Dienst-Doku nennt sie
 * nicht). Nur Tokens dieser App darf deren Refresh-Dienst sehen; jede andere Herkunft würde ein Refresh-Token an
 * einen Dritten geben. Wechselt der Dienst seine App, verweigert der Import sichtbar und diese Konstante muss
 * nachgezogen werden.
 */
export const TOKEN_GENERATOR_CLIENT_ID = "gp762nuuoqcoxypju8c569th9wz7q5";

/**
 * Herkunft der gespeicherten Tokens (Settings-Key twitch.tokenSource) und damit der Refresh-Weg:
 * "device" = direkt bei Twitch (Gerätecode oder eigene App), "twitchtokengenerator" = über deren Dienst.
 * Die zugehörige OAuth-App steht in twitch.tokenClientId.
 */
export type TwitchTokenSource = "device" | "twitchtokengenerator";

function parseTokenSource(value: unknown): TwitchTokenSource {
  // Ohne Eintrag (Import vor dem 16.11.) wird direkt bei Twitch erneuert: ein
  // Refresh-Token geht nie ungefragt an einen fremden Dienst.
  return value === "twitchtokengenerator" ? "twitchtokengenerator" : "device";
}

const REQUEST_TIMEOUT_MS = 15_000;
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

/** Optionaler Build-Default für öffentliche 1-Klick-Anmeldung ohne eigene Dev-App. */
export const DEFAULT_TWITCH_CLIENT_ID: string =
  typeof import.meta.env.VITE_TWITCH_CLIENT_ID === "string"
    ? import.meta.env.VITE_TWITCH_CLIENT_ID.trim()
    : "";

/** Alle Rechte, die die App überhaupt kennt; nur diese werden aus früheren Anmeldungen übernommen. */
const KNOWN_SCOPES: ReadonlySet<string> = new Set([...BASE_TWITCH_SCOPES, ...Object.values(FEATURE_SCOPES).flat()]);

/** Wahl der Rechte für eine Device-Flow-Anmeldung. */
export interface DeviceFlowOptions {
  /** Funktionen, deren Rechte zusätzlich zur Basis angefordert werden (Verwaltungsrechte nur auf Wunsch). */
  features?: readonly TwitchFeature[];
  /** Nur die Basisrechte anfordern und bisher erteilte Rechte NICHT übernehmen (Rechte zurücksetzen). */
  baseOnly?: boolean;
}

/**
 * Rechte für den Device-Flow (Audit 07, §11: je Funktion statt alle auf einmal):
 * - Basis: Chat, Kanalpunkte-Ereignisse und die Lese-Rechte der Basis-Ereignisse (`BASE_TWITCH_SCOPES`).
 * - dazu die Rechte der ausdrücklich gewählten Funktionen (`FEATURE_SCOPES`, z. B. Moderation, Raids).
 * - dazu die schon erteilten Rechte desselben Kontos: Twitch stellt ein neues Token nur mit den angeforderten
 *   Rechten aus, ohne diese Übernahme verlöre jede erneute Anmeldung die bisher freigeschalteten Funktionen.
 * Ergebnis ohne Doppelte.
 */
export function deviceFlowScopes(options: DeviceFlowOptions = {}, granted: readonly string[] = []): string[] {
  const base = [...BASE_TWITCH_SCOPES];
  if (options.baseOnly === true) return base;
  const features = (options.features ?? []).flatMap((feature) => FEATURE_SCOPES[feature]);
  return [...new Set([...base, ...features, ...granted.filter((scope) => KNOWN_SCOPES.has(scope))])];
}

/**
 * Bisher erteilte Rechte, aber nur für dasselbe Konto (gleiche App des Tokens, gleicher Kanal). Ein anderes Konto
 * bekommt nichts aus fremden Freigaben. Fehlt die Liste (oder die Datenbank), gilt „keine bekannt“.
 */
async function previouslyGrantedScopes(clientId: string, channelName: string): Promise<string[]> {
  try {
    const all = await settingsRepo.getAll();
    const stored = all["twitch.scopes"];
    if (!Array.isArray(stored)) return [];
    // Maßgeblich ist die App, für die das Token ausgestellt wurde (twitch.tokenClientId), nicht das bearbeitbare
    // Client-ID-Feld: Wer die ID ändert und speichert, ohne sich neu anzumelden, übernimmt nichts aus der alten App.
    // Altbestände ohne diesen Eintrag zählen mit der gespeicherten Client-ID.
    const boundClientId = str(all["twitch.tokenClientId"]).trim() || str(all["twitch.clientId"]).trim();
    if (boundClientId !== clientId) return [];
    const target = normalizeChannelName(channelName);
    const saved = normalizeChannelName(str(all["twitch.channelName"]));
    if (target !== "" && saved !== "" && target !== saved) return [];
    return stored.filter((scope): scope is string => typeof scope === "string");
  } catch {
    return [];
  }
}

/** Max. aufeinanderfolgende Netzwerkfehler im Poll, bevor der Flow wirft. */
const MAX_POLL_NETWORK_ERRORS = 3;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    function abort(): void {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function requestSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function normalizeChannelName(name: string): string {
  return name.trim().replace(/^#/, "").toLowerCase();
}

export class TwitchTokenRejected extends Error {}

/** Beim Import: Das Token gehört nicht zur App des gewählten Token-Generators. */
export class TwitchTokenOriginError extends Error {
  // Die Oberfläche erkennt die Abweisung am Namen; Klassennamen überleben die Minifizierung nicht.
  override name = "TwitchTokenOriginError";
}

interface DeviceStartResponse {
  device_code?: unknown;
  user_code?: unknown;
  verification_uri?: unknown;
  expires_in?: unknown;
  interval?: unknown;
}

interface TokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  client_id?: unknown;
  success?: unknown;
  scope?: unknown;
  message?: unknown;
  status?: unknown;
  error?: unknown;
}

/** Fehlercode des Token-Endpoints (Twitch nutzt `message`, OAuth üblich `error`). */
function tokenErrorCode(body: TokenResponse): string {
  for (const value of [body.message, body.error, body.status]) {
    if (typeof value === "string" && value !== "") return value;
  }
  return "";
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function requireAccessToken(body: TokenResponse): string {
  const accessToken = str(body.access_token);
  if (!accessToken) throw new Error("Twitch token response contained no access token");
  return accessToken;
}

let credentialRevision = 0;
let authorizationAttempt = 0;
let pendingMutation: Promise<unknown> = Promise.resolve();
let refreshInFlight: { revision: number; promise: Promise<string> } | null = null;

function mutateCredentials(operation: () => Promise<void>): Promise<void> {
  const result = pendingMutation.then(operation);
  pendingMutation = result.catch(() => undefined);
  return result;
}

async function saveTokens(body: TokenResponse, accessToken: string, newAuthorization: boolean): Promise<void> {
  await securityService.encryptSecret("twitch.accessToken", accessToken);
  const refreshToken = str(body.refresh_token);
  if (refreshToken) {
    await securityService.encryptSecret("twitch.refreshToken", refreshToken);
  } else if (newAuthorization) {
    const db = await getDb();
    await db.execute("DELETE FROM secret_meta WHERE key = ?", ["twitch.refreshToken"]);
  }
}

/** Profil (login/id) zum frischen Token; Scheitern verliert KEINE Tokens. */
async function fetchSelf(accessToken: string, clientId: string, signal?: AbortSignal): Promise<{ login: string; id: string } | null> {
  try {
    const res = await fetch(USERS_URL, {
      headers: { Authorization: `Bearer ${accessToken}`, "Client-Id": clientId },
      signal: requestSignal(signal),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: unknown };
    const first = Array.isArray(body.data) ? body.data[0] : undefined;
    if (typeof first !== "object" || first === null) return null;
    const user = first as Record<string, unknown>;
    const login = str(user.login);
    const id = str(user.id);
    return login !== "" && id !== "" ? { login, id } : null;
  } catch {
    return null;
  }
}

/**
 * Refresh-Grant; persistiert neue Tokens. Wirft ehrlich, wenn kein
 * Refresh-Token gespeichert ist oder Twitch ablehnt (→ Neuautorisierung).
 */
async function runTokenRefresh(revision: number): Promise<string> {
  await pendingMutation;
  const all = await settingsRepo.getAll();
  const configured = typeof all["twitch.clientId"] === "string" ? (all["twitch.clientId"] as string).trim() : "";
  const clientId = configured || DEFAULT_TWITCH_CLIENT_ID;
  if (clientId === "") throw new Error("Twitch client ID is not configured");
  const refreshToken = await securityService.decryptSecret("twitch.refreshToken");
  if (revision !== credentialRevision) throw new Error("Twitch authorization changed");
  if (refreshToken === null || refreshToken === "") {
    throw new TwitchTokenRejected("no Twitch refresh token stored — re-authenticate (Settings → Accounts)");
  }
  if (parseTokenSource(all["twitch.tokenSource"]) === "twitchtokengenerator") {
    // Entscheidend ist die App, für die das Token geprüft wurde. Altbestände ohne diesen Eintrag zählen nur mit
    // der gespeicherten Client-ID: bis 27.11.2026 galt jeder manuelle Import als Generator-Token.
    const boundClientId = str(all["twitch.tokenClientId"]).trim() || configured;
    if (boundClientId !== TOKEN_GENERATOR_CLIENT_ID) {
      throw new TwitchTokenRejected(
        "the stored Twitch token was not issued by twitchtokengenerator.com, so it is not sent there — " +
          "import it again and choose where it comes from (Settings → Accounts)",
      );
    }
    return refreshViaTokenGenerator(refreshToken, clientId, boundClientId, revision);
  }

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    signal: requestSignal(),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
    }),
  });
  const body = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok) {
    const message = `Twitch token refresh failed (HTTP ${res.status})`;
    if (res.status === 400 || res.status === 401) throw new TwitchTokenRejected(message);
    throw new Error(message);
  }
  const accessToken = requireAccessToken(body);
  await mutateCredentials(async () => {
    if (revision !== credentialRevision) throw new Error("Twitch authorization changed");
    await saveTokens(body, accessToken, false);
  });
  return accessToken;
}

/**
 * Refresh über twitchtokengenerator.com. 400 = Refresh-Token ungültig
 * (Neuimport nötig) ⇒ TwitchTokenRejected; 429/5xx/Netz = vorübergehend.
 * Der Dienst rotiert Refresh-Tokens: das neue wird sofort gespeichert.
 */
async function refreshViaTokenGenerator(
  refreshToken: string,
  clientId: string,
  boundClientId: string,
  revision: number,
): Promise<string> {
  let res: Response;
  try {
    res = await fetch(TTG_REFRESH_URL, {
      method: "POST",
      signal: requestSignal(),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
  } catch (err) {
    throw new Error(`twitchtokengenerator refresh unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }
  const body = (await res.json().catch(() => ({}))) as TokenResponse;
  const detail = str(body.message);
  if (!res.ok || body.success === false) {
    const message = `twitchtokengenerator refresh failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}`;
    if (res.status === 400 || res.status === 401) {
      throw new TwitchTokenRejected(`${message} — import a new token (Settings → Accounts)`);
    }
    throw new Error(message);
  }
  const accessToken = requireAccessToken(body);
  const issuedClientId = str(body.client_id).trim();
  await mutateCredentials(async () => {
    if (revision !== credentialRevision) throw new Error("Twitch authorization changed");
    await saveTokens(body, accessToken, false);
    // Der Dienst nennt die App, zu der das Token gehört; weicht sie ab, würde
    // jede Validierung das neue Token als „fremde Client-ID" ablehnen.
    const entries: Array<[string, SettingsValue]> = [["twitch.tokenClientId", issuedClientId || boundClientId]];
    if (issuedClientId !== "" && issuedClientId !== clientId) {
      entries.push(["twitch.clientId", issuedClientId]);
    }
    await settingsRepo.setMany(entries);
  });
  return accessToken;
}

function refreshAccessTokenSingleFlight(): Promise<string> {
  const revision = credentialRevision;
  if (refreshInFlight?.revision === revision) return refreshInFlight.promise;
  const promise = runTokenRefresh(revision).finally(() => {
    if (refreshInFlight?.promise === promise) refreshInFlight = null;
  });
  refreshInFlight = { revision, promise };
  return promise;
}

async function validateAccessToken(
  accessToken: string,
  clientId: string,
  signal?: AbortSignal,
): Promise<{
  login: string;
  userId: string;
  clientId: string;
  scopes: string[];
  /** Restlaufzeit laut Twitch in Sekunden; 0 = läuft nicht ab. */
  expiresInSec: number;
}> {
  const res = await fetch(VALIDATE_URL, {
    headers: { Authorization: `OAuth ${accessToken}` },
    signal: requestSignal(signal),
  });
  if (res.status === 401) throw new TwitchTokenRejected("Twitch access token is invalid");
  if (!res.ok) {
    throw new Error(`token validation failed (HTTP ${res.status})`);
  }
  const body = (await res.json()) as Record<string, unknown>;
  const login = normalizeChannelName(str(body.login));
  const userId = str(body.user_id);
  const validatedClientId = str(body.client_id);
  if (!login || !userId) throw new TwitchTokenRejected("Twitch token has no user identity");
  if (clientId.trim() !== "" && validatedClientId !== clientId.trim()) {
    throw new TwitchTokenRejected("Twitch token belongs to a different client ID — re-authenticate");
  }
  return {
    login,
    userId,
    clientId: validatedClientId,
    scopes: Array.isArray(body.scopes)
      ? body.scopes.filter((s): s is string => typeof s === "string")
      : [],
    expiresInSec: typeof body.expires_in === "number" && Number.isFinite(body.expires_in) ? body.expires_in : 0,
  };
}

async function requestDeviceCode(clientId: string, scopes: readonly string[], signal?: AbortSignal) {
  const trimmed = clientId.trim();
  if (trimmed === "") throw new Error("Twitch client ID is empty");

  signal?.throwIfAborted();
  const res = await fetch(DEVICE_URL, {
    method: "POST",
    signal: requestSignal(signal),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: trimmed,
      scopes: scopes.join(" "),
    }),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 200);
    throw new Error(`Twitch device request failed (HTTP ${res.status}): ${detail}`);
  }
  const body = (await res.json()) as DeviceStartResponse;
  const deviceCode = str(body.device_code);
  const userCode = str(body.user_code);
  const verificationUri = str(body.verification_uri);
  if (deviceCode === "" || userCode === "" || verificationUri === "") {
    throw new Error("Twitch device response is incomplete (no device/user code)");
  }
  const intervalSec =
    typeof body.interval === "number" && body.interval > 0 ? body.interval : 5;
  const expiresSec =
    typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 1800;
  return { deviceCode, userCode, verificationUri, intervalSec, expiresSec };
}

export const twitchAuth = {
  /** Prüft die öffentliche Client-ID bei Twitch, bevor eine Anmeldung gestartet wird. */
  async checkClientId(clientId: string, signal: AbortSignal): Promise<void> {
    await requestDeviceCode(clientId, deviceFlowScopes(), signal);
  },

  /**
   * Startet den Device-Code-Flow. Wirft bei Netzwerk-/Parameterfehlern der
   * device-Anfrage (UI zeigt Fehler, kein Wartezustand ohne Code, §07).
   */
  async beginDeviceFlow(
    clientId: string,
    channelName = "",
    signal?: AbortSignal,
    options: DeviceFlowOptions = {},
  ): Promise<DeviceFlowSession> {
    const trimmed = clientId.trim();
    if (trimmed === "") throw new Error("Twitch client ID is empty");
    signal?.throwIfAborted();
    const attempt = ++authorizationAttempt;
    const granted = options.baseOnly === true ? [] : await previouslyGrantedScopes(trimmed, channelName);
    signal?.throwIfAborted();
    const requested = deviceFlowScopes(options, granted);
    const { deviceCode, userCode, verificationUri, intervalSec, expiresSec } = await requestDeviceCode(trimmed, requested, signal);

    // Closure-Zustand des laufenden Flows.
    const deadlineMs = Date.now() + expiresSec * 1000;
    let currentIntervalSec = intervalSec;
    let networkErrors = 0;
    let finished = false;

    const poll = async (): Promise<DeviceFlowPollResult> => {
      if (finished) throw new Error("device flow already finished");
      // Wartezeit VOR dem Versuch (Consumer-Schleife ruft sofort erneut auf).
      await sleep(currentIntervalSec * 1000, signal);
      if (attempt !== authorizationAttempt) throw new Error("Twitch authorization changed");
      if (Date.now() > deadlineMs) {
        finished = true;
        return { status: "expired" };
      }

      let res2: Response;
      try {
        res2 = await fetch(TOKEN_URL, {
          method: "POST",
          signal: requestSignal(signal),
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: DEVICE_GRANT,
            device_code: deviceCode,
            client_id: trimmed,
            scopes: requested.join(" "),
          }),
        });
      } catch {
        signal?.throwIfAborted();
        networkErrors += 1;
        if (networkErrors >= MAX_POLL_NETWORK_ERRORS) {
          finished = true;
          throw new Error(
            `device flow polling failed: ${networkErrors} consecutive network errors`,
          );
        }
        return { status: "pending" }; // Einzelner Aussetzer ≠ Flow-Ende
      }

      const body2 = (await res2.json().catch(() => ({}))) as TokenResponse;
      if (res2.ok) {
        finished = true;
        signal?.throwIfAborted();
        const accessToken = requireAccessToken(body2);
        let identity = await fetchSelf(accessToken, trimmed, signal);
        signal?.throwIfAborted();
        if (!identity) {
          const validation = await validateAccessToken(accessToken, trimmed, signal);
          identity = { login: validation.login, id: validation.userId };
        }
        const target = normalizeChannelName(channelName) || identity.login;
        const channelId = target === identity.login ? identity.id : "";
        const scopes = Array.isArray(body2.scope)
          ? body2.scope.filter((scope): scope is string => typeof scope === "string")
          : [];
        const entries: Array<[string, SettingsValue]> = [
          ["twitch.clientId", trimmed],
          ["twitch.enabled", true],
          ["twitch.channelName", target],
          ["twitch.channelId", channelId],
          ["twitch.scopes", scopes],
          ["twitch.tokenSource", "device"],
          ["twitch.tokenClientId", trimmed],
        ];
        await mutateCredentials(async () => {
          signal?.throwIfAborted();
          if (attempt !== authorizationAttempt) throw new Error("Twitch authorization changed");
          ++credentialRevision;
          await saveTokens(body2, accessToken, true);
          await settingsRepo.setMany(entries);
        });
        return { status: "success", channelName: target, channelId };
      }

      const code = tokenErrorCode(body2);
      if (code === "authorization_pending") {
        networkErrors = 0;
        return { status: "pending" };
      }
      if (code === "slow_down") {
        currentIntervalSec += 5; // Twitch-Vorgabe: Interval um 5s erhöhen
        networkErrors = 0;
        return { status: "pending" };
      }
      if (code === "expired_token") {
        finished = true;
        return { status: "expired" };
      }
      if (code === "access_denied") {
        finished = true;
        return { status: "denied" };
      }
      finished = true;
      throw new Error(`Twitch token request failed (HTTP ${res2.status}): ${code || "unknown"}`);
    };

    return { userCode, verificationUri, expiresInSec: expiresSec, poll };
  },

  /** Lokale Abmeldung; Kanal und Client-ID bleiben als Konfiguration erhalten. */
  async disconnect(): Promise<void> {
    ++authorizationAttempt;
    ++credentialRevision;
    await mutateCredentials(async () => {
      const db = await getDb();
      await db.execute("DELETE FROM secret_meta WHERE key IN (?, ?)", ["twitch.accessToken", "twitch.refreshToken"]);
      await settingsRepo.setMany([["twitch.enabled", false]]);
    });
  },

  /** Gespeichertes Access-Token; null = nicht verbunden (KEIN Fehler). */
  async getValidAccessToken(): Promise<string | null> {
    await pendingMutation;
    const token = await securityService.decryptSecret("twitch.accessToken");
    return token !== null && token.trim() !== "" ? token : null;
  },

  /**
   * Refresh-Grant (Single-Flight-Hülle): parallele Aufrufer teilen dieselbe
   * laufende Anfrage, weil Twitch Refresh-Tokens rotiert — Details bei
   * `refreshAccessTokenSingleFlight`. Wirft ehrlich, wenn kein Refresh-Token
   * gespeichert ist oder Twitch ablehnt (→ Neuautorisierung).
   */
  refreshAccessToken(): Promise<string> {
    return refreshAccessTokenSingleFlight();
  },

  validateAccessToken,

  /** Ist ein Refresh-Token gespeichert (vorsorgliches Erneuern möglich)? */
  async hasRefreshToken(): Promise<boolean> {
    await pendingMutation;
    const token = await securityService.decryptSecret("twitch.refreshToken");
    return token !== null && token.trim() !== "";
  },

  /** Herkunft der gespeicherten Tokens (für Anzeige und Refresh-Weg). */
  async tokenSource(): Promise<TwitchTokenSource> {
    const all = await settingsRepo.getAll();
    return parseTokenSource(all["twitch.tokenSource"]);
  },

  /**
   * Manueller Token-Import: prüft das Access-Token echt gegen oauth2/validate,
   * ermittelt fehlende Client-ID / Kanalnamen automatisch und speichert Tokens
   * verschlüsselt im Vault. `source` ist die ausdrückliche Wahl der Streamerin
   * und wird gegen die geprüfte Client-ID gehalten.
   */
  async importManualTokens(input: {
    accessToken: string;
    source: TwitchTokenSource;
    refreshToken?: string;
    clientId?: string;
    channelName?: string;
    signal?: AbortSignal;
  }): Promise<{ channelName: string; channelId: string; clientId: string; scopes: string[] }> {
    const cleanAccess = input.accessToken.trim().replace(/^oauth:/i, "");
    if (!cleanAccess) throw new Error("Twitch access token is empty");
    const cleanRefresh = (input.refreshToken ?? "").trim();
    const expectedClientId = (input.clientId ?? "").trim();
    const validated = await validateAccessToken(cleanAccess, expectedClientId, input.signal);
    const resolvedClientId = expectedClientId || validated.clientId;
    if (!resolvedClientId) throw new Error("Twitch client ID could not be determined");
    if (input.source === "twitchtokengenerator" && validated.clientId !== TOKEN_GENERATOR_CLIENT_ID) {
      throw new TwitchTokenOriginError(
        "this token was not issued by twitchtokengenerator.com — choose your own Twitch app, " +
          "or create a new token on twitchtokengenerator.com",
      );
    }
    const target = normalizeChannelName(input.channelName ?? "") || validated.login;
    const channelId = target === validated.login ? validated.userId : "";
    const entries: Array<[string, SettingsValue]> = [
      ["twitch.clientId", resolvedClientId],
      ["twitch.enabled", true],
      ["twitch.channelName", target],
      ["twitch.channelId", channelId],
      ["twitch.scopes", validated.scopes],
      // Generator-Tokens erneuert nur deren Dienst (Twitch lehnt das ohne Secret ab).
      ["twitch.tokenSource", input.source],
      ["twitch.tokenClientId", validated.clientId],
    ];
    await mutateCredentials(async () => {
      ++authorizationAttempt;
      ++credentialRevision;
      await saveTokens({ refresh_token: cleanRefresh || undefined }, cleanAccess, true);
      await settingsRepo.setMany(entries);
    });
    return {
      channelName: target,
      channelId,
      clientId: resolvedClientId,
      scopes: validated.scopes,
    };
  },

  /** Konfiguration (ohne Secrets) für den Connection-Orchestrator. */
  async loadConfig(): Promise<{
    clientId: string;
    channelName: string;
    enabled: boolean;
  }> {
    const all = await settingsRepo.getAll();
    return {
      clientId: str(all["twitch.clientId"]).trim() || DEFAULT_TWITCH_CLIENT_ID,
      channelName: normalizeChannelName(str(all["twitch.channelName"])),
      enabled: all["twitch.enabled"] !== false, // Default: nicht explizit deaktiviert
    };
  },
};
