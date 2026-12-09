/**
 * obs-websocket v5 Protokollschicht (§14/§15, contracts/obs.ts):
 * Hello(op 0) → Identify(op 1) → Identified(op 2). „Verbunden" gilt ERST nach
 * Identified — ein offener Socket allein ist kein Protokollerfolg (§4.9).
 *
 * Auth-Hash (v5-Spezifikation, via WebCrypto):
 *   secret = base64(sha256(password + salt))
 *   auth   = base64(sha256(secret + challenge))
 * Das Passwort verlässt den Prozess nur als Hash; Fehler/Logs nennen es nie.
 *
 * Requests: op 6 Request → op 7 RequestResponse (requestId-Zuordnung,
 * requestStatus.result entscheidet — bei false wird mit code/comment geworfen).
 * Events: op 5 EventBatch wird empfangen und an onEvent weitergereicht.
 *
 * Diese Schicht kennt KEINE Zustands-Store — sie liefert Promise/Callbacks;
 * obs/client.ts berichtet den ConnectionState.
 */

import { OBS_WEBSOCKET_RPC_VERSION } from "@cactus/contracts";

const HELLO_TIMEOUT_MS = 10000;
const REQUEST_TIMEOUT_MS = 15000;

interface ObsRequestStatus {
  result: boolean;
  code: number;
  comment?: string;
}

export interface ObsEventMessage {
  eventType: string;
  eventIntent: number;
  eventData?: Record<string, unknown>;
}

interface PendingRequest {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

async function sha256Base64(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  const bytes = new Uint8Array(digest);
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** v5-Auth-String aus Passwort + challenge/salt (niemals geloggt). */
async function computeObsAuthentication(
  password: string,
  challenge: string,
  salt: string,
): Promise<string> {
  const secret = await sha256Base64(password + salt);
  return sha256Base64(secret + challenge);
}

export class ObsWebSocket {
  private ws: WebSocket | null = null;
  private identified = false;
  private readonly pending = new Map<string, PendingRequest>();
  private requestSeq = 0;
  private eventListeners = new Set<(event: ObsEventMessage) => void>();
  private closeHandler: ((code: number, reason: string) => void) | null = null;
  private cancelHandshake: (() => void) | null = null;

  /**
   * Verbindet + identifiziert. Resolve NACH Identified; Reject bei Hello-
   * Timeout, Protokollfehlern oder Auth-Ablehnung (ehrliche Meldung).
   */
  connect(url: string, password: string | null): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (message: string): void => {
        if (settled) return;
        settled = true;
        clearTimeout(helloTimer);
        this.cancelHandshake = null;
        reject(new Error(message));
        this.closeQuietly();
      };

      const helloTimer = setTimeout(() => {
        fail(`OBS did not complete the handshake within ${HELLO_TIMEOUT_MS / 1000}s (${url})`);
      }, HELLO_TIMEOUT_MS);
      this.cancelHandshake = () => fail("OBS connection request cancelled");

      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch (err) {
        clearTimeout(helloTimer);
        fail(`OBS connection failed: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      this.ws = ws;

      ws.onmessage = (msgEvent: MessageEvent) => {
        if (typeof msgEvent.data !== "string") return;
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(msgEvent.data) as Record<string, unknown>;
        } catch {
          return; // kein JSON = kein Protokollframe
        }
        const op = message.op;
        const d =
          typeof message.d === "object" && message.d !== null
            ? (message.d as Record<string, unknown>)
            : {};

        if (op === 0) {
          // Hello
          const rpcVersion = typeof d.rpcVersion === "number" ? d.rpcVersion : OBS_WEBSOCKET_RPC_VERSION;
          const auth = d.authentication as { challenge?: unknown; salt?: unknown } | undefined;
          void (async () => {
            try {
              const identify: Record<string, unknown> = {
                rpcVersion: Math.min(rpcVersion, OBS_WEBSOCKET_RPC_VERSION),
                eventSubscriptions: 0, // keine Events abonniert — Requests reichen (§14)
              };
              if (auth && typeof auth.challenge === "string" && typeof auth.salt === "string") {
                if (password === null) {
                  fail("OBS requires a password — save it under Settings → OBS");
                  return;
                }
                identify.authentication = await computeObsAuthentication(
                  password,
                  auth.challenge,
                  auth.salt,
                );
              }
              this.send({ op: 1, d: identify });
            } catch (err) {
              fail(`OBS authentication failed: ${err instanceof Error ? err.message : String(err)}`);
            }
          })();
          return;
        }

        if (op === 2) {
          // Identified — JETZT verbunden (§15).
          this.identified = true;
          clearTimeout(helloTimer);
          if (!settled) {
            settled = true;
            this.cancelHandshake = null;
            resolve();
          }
          return;
        }

        if (op === 5) {
          // EventBatch
          const events = Array.isArray(d.events) ? (d.events as ObsEventMessage[]) : [];
          for (const event of events) {
            if (typeof event?.eventType !== "string") continue;
            for (const listener of this.eventListeners) {
              try {
                listener(event);
              } catch (err) {
                console.warn("[obsWebSocket] event listener failed", err);
              }
            }
          }
          return;
        }

        if (op === 7) {
          // RequestResponse
          const requestId = typeof d.requestId === "string" ? d.requestId : "";
          const entry = this.pending.get(requestId);
          if (entry === undefined) return;
          this.pending.delete(requestId);
          clearTimeout(entry.timer);
          const status = (d.requestStatus ?? {}) as ObsRequestStatus;
          if (status.result === true) {
            entry.resolve(
              typeof d.responseData === "object" && d.responseData !== null
                ? (d.responseData as Record<string, unknown>)
                : {},
            );
          } else {
            const requestType = typeof d.requestType === "string" ? d.requestType : requestId;
            entry.reject(
              new Error(
                `OBS request failed (${requestType}, code ${status.code})${status.comment ? `: ${status.comment}` : ""}`,
              ),
            );
          }
        }
      };

      ws.onerror = () => {
        fail(`OBS websocket error (${url})`);
      };

      ws.onclose = (event: CloseEvent) => {
        clearTimeout(helloTimer);
        if (!settled) {
          // Geschlossen VOR Identified = Auth-/Protokollfehler (z. B. 4008).
          fail(
            `OBS closed the connection before Identified (code ${event.code}${event.reason ? `: ${event.reason}` : ""})`,
          );
          return;
        }
        this.identified = false;
        this.rejectAllPending(`OBS connection closed (code ${event.code})`);
        if (this.closeHandler) this.closeHandler(event.code, event.reason);
      };
    });
  }

  /** Request (op 6) mit Timeout; wirft bei result=false (code/comment). */
  request(requestType: string, requestData?: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.identified || this.ws === null) {
      return Promise.reject(new Error("OBS is not connected"));
    }
    const requestId = `cactus-${++this.requestSeq}`;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`OBS request timed out: ${requestType}`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(requestId, { resolve, reject, timer });
      this.send({
        op: 6,
        d: { requestType, requestId, ...(requestData !== undefined ? { requestData } : {}) },
      });
    });
  }

  onClose(handler: (code: number, reason: string) => void): void {
    this.closeHandler = handler;
  }

  /** Sauberes Schließen (Identified-Verbindung); wirft nie. */
  disconnect(): void {
    this.cancelHandshake?.();
    this.identified = false;
    this.rejectAllPending("OBS disconnect requested");
    this.closeQuietly();
  }

  isConnected(): boolean {
    return this.identified && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  private send(message: unknown): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  private rejectAllPending(reason: string): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  private closeQuietly(): void {
    const old = this.ws;
    this.ws = null;
    if (old) {
      old.onopen = null;
      old.onmessage = null;
      old.onerror = null;
      old.onclose = null;
      try {
        old.close();
      } catch {
        /* bereits tot */
      }
    }
  }
}
