/**
 * IPC-Transportlayer (§4.6, CONVENTIONS): dünner Wrapper um Tauri `invoke`.
 *
 * - Command-Namen sind typseitig auf den eingefrorenen Katalog begrenzt
 *   (`IPC_COMMANDS` aus @cactus/contracts — Namen verbindlich).
 * - Alle Rust-Commands liefern `Result<T, IpcError>`; ein Rejection-Wert wird
 *   hier in einen Wurf übersetzt, der STRUKTURELL ein IpcError ist
 *   (kind/message/retryable) UND eine echte `Error`-Instanz — Stores prüfen
 *   `err instanceof Error` (§06), Fehlermarken wie "wrong-password" oder
 *   "rate-limited" bleiben in `message` erhalten und werden von den
 *   Feature-Services gemappt, nie erfunden.
 * - SQLite-Fachdaten laufen bewusst NICHT hier, sondern über plugin-sql
 *   in `services/database/**` (§4.6).
 */

import { invoke } from "@tauri-apps/api/core";
import { isIpcError, type IpcCommandName, type IpcError, type IpcErrorKind } from "@cactus/contracts";

/** Error-Subklasse, die den IpcError-Vertrag erfüllt (kind/retryable). */
export class IpcCallError extends Error implements IpcError {
  readonly kind: IpcErrorKind;
  readonly retryable: boolean;

  constructor(kind: IpcErrorKind, message: string, retryable: boolean) {
    super(message);
    this.name = "IpcCallError";
    this.kind = kind;
    this.retryable = retryable;
  }

  /** Reines IpcError-Objekt (z. B. für strukturierte Logs ohne Stack). */
  toIpcError(): IpcError {
    return { kind: this.kind, message: this.message, retryable: this.retryable };
  }
}

export function isIpcCallError(value: unknown): value is IpcCallError {
  return value instanceof IpcCallError;
}

/**
 * Führt einen Rust-Command aus. Wirft bei Fehlern IMMER `IpcCallError`
 * (nie rohe Strings/Objekte) — Aufrufer können sich auf `err.message`
 * und `err.kind` verlassen.
 */
export async function ipc<T>(cmd: IpcCommandName, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (raw) {
    if (isIpcError(raw)) {
      throw new IpcCallError(raw.kind, raw.message, raw.retryable);
    }
    // Nicht-IpcError-Rejections (z. B. Command nicht registriert,
    // Deserialisierung) — ehrlich als "unknown" kennzeichnen.
    let message: string;
    if (raw instanceof Error) {
      message = raw.message;
    } else if (typeof raw === "string") {
      message = raw;
    } else {
      try {
        message = JSON.stringify(raw) ?? String(raw);
      } catch {
        message = String(raw);
      }
    }
    throw new IpcCallError("unknown", message || "unknown IPC failure", false);
  }
}

/**
 * True, wenn die Fehlernachricht `marker` enthält — Feature-Services mappen
 * Rust-Fehlermarken (z. B. "wrong-password", "rate-limited", "job-cancelled")
 * auf i18n-Texte, ohne eigene Fehler zu erfinden.
 */
export function errorHasMarker(err: unknown, marker: string): boolean {
  return err instanceof Error && err.message.includes(marker);
}
