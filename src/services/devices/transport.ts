/**
 * Gemeinsamer Transport für lokale LAN-Hardware (Elgato Key Light, Ulanzi/AWTRIX):
 * In der Desktop-App laufen Requests über SSRF-geprüfte Rust-IPC-Commands
 * (`device_keylight_request` / `device_ulanzi_request`), sodass die WebView-CSP
 * eng bleibt (keine LAN-IPs in connect-src). In Browser-/Testläufen ohne
 * Tauri-Runtime greift der direkte fetch-Fallback.
 */

import { ipc } from "@/services/ipc";

const REQUEST_TIMEOUT_MS = 5000;

type DeviceIpcCommand = "device_keylight_request" | "device_ulanzi_request";

export interface DeviceRequestOptions {
  command: DeviceIpcCommand;
  host: string;
  port: number;
  path: string;
  method: "GET" | "PUT" | "POST";
  body?: unknown;
}

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function formatHostAuthority(host: string): string {
  const trimmed = host.trim();
  if (trimmed.includes(":") && !trimmed.startsWith("[")) {
    return `[${trimmed}]`;
  }
  return trimmed;
}

export async function sendDeviceRequest<T = unknown>(options: DeviceRequestOptions): Promise<T> {
  if (isTauriRuntime()) {
    return ipc<T>(options.command, {
      host: options.host,
      port: options.port,
      path: options.path,
      method: options.method,
      ...(options.body !== undefined ? { body: options.body } : {}),
    });
  }

  const url = `http://${formatHostAuthority(options.host)}:${options.port}${options.path}`;
  const res = await fetch(url, {
    method: options.method,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ...(options.body !== undefined
      ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(options.body),
        }
      : {}),
  });

  if (!res.ok) {
    throw new Error(`device HTTP ${res.status}`);
  }

  const raw = await res.text();
  if (raw.trim() === "") {
    return { ok: true, status: res.status } as T;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return { ok: true, status: res.status, text: raw } as T;
  }
}
