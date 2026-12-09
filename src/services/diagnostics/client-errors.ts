/**
 * Fehler aus dem Browser-Teil der App ins Protokoll schreiben (Datei im Protokollordner), damit ein
 * Absturz nachvollziehbar bleibt, auch wenn niemand die Entwicklerkonsole offen hatte.
 *
 * Nichts Geheimes ins Protokoll: Token-artige Zeichenfolgen und `token=`-Parameter werden geschwärzt.
 */
import { invoke, isTauri } from "@tauri-apps/api/core";

const LOG_LEVEL_ERROR = 5; // tauri-plugin-log: 1 trace … 5 error
const MAX_MESSAGE_CHARS = 1500;
const MAX_REPORTS_PER_MINUTE = 20;

export function sanitizeForLog(text: string): string {
  return text
    .replace(/([?&](?:token|access_token|refresh_token|code|api_key|key)=)[^&\s"']+/gi, "$1[entfernt]")
    .replace(/\b(oauth:|bearer\s+)[A-Za-z0-9._-]+/gi, "$1[entfernt]")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[entfernt]")
    .slice(0, MAX_MESSAGE_CHARS);
}

function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}\n${error.stack ?? ""}`;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

let windowStart = 0;
let reportsInWindow = 0;

/** Höchstens ein Dutzend Meldungen pro Minute, damit eine Fehlerschleife das Protokoll nicht flutet. */
function withinBudget(now: number): boolean {
  if (now - windowStart > 60_000) {
    windowStart = now;
    reportsInWindow = 0;
  }
  reportsInWindow += 1;
  return reportsInWindow <= MAX_REPORTS_PER_MINUTE;
}

export function reportClientError(kind: string, error: unknown, now: number = Date.now()): void {
  const message = sanitizeForLog(`[${kind}] ${describe(error)}`);
  console.error(message);
  if (!isTauri() || !withinBudget(now)) return;
  void invoke("plugin:log|log", { level: LOG_LEVEL_ERROR, message, location: "frontend" }).catch(() => undefined);
}

let installed = false;

export function installGlobalErrorHandlers(target: Window = window): void {
  if (installed) return;
  installed = true;
  target.addEventListener("error", (event) => {
    reportClientError("window.onerror", event.error ?? event.message);
  });
  target.addEventListener("unhandledrejection", (event) => {
    reportClientError("unhandledrejection", event.reason);
  });
}
