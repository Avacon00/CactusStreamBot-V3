/**
 * Ulanzi TC001/TC53 / AWTRIX (§16, Block D): Konfiguration (host/port/enabled)
 * in `localStorage["cactus.devices.ulanzi.v3"]` + SSRF-sichere lokale Requests
 * über Rust-IPC `device_ulanzi_request` (`/api/stats` GET, `/api/notify` POST).
 */

import type { UlanziSettings } from "@cactus/contracts";
import { sendDeviceRequest } from "./transport";

const STORAGE_KEY = "cactus.devices.ulanzi.v3";

export interface UlanziNotifyPayload {
  text: string;
  duration?: number;
  color?: string;
}

function parse(raw: string | null): UlanziSettings | null {
  if (raw === null || raw === "") return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (typeof value.host !== "string") return null;
    return {
      host: value.host,
      port: typeof value.port === "number" && Number.isFinite(value.port) ? value.port : 80,
      enabled: value.enabled !== false,
    };
  } catch {
    return null; // defekter Eintrag = „nicht gespeichert" (kein Crash)
  }
}

export async function getUlanzi(): Promise<UlanziSettings | null> {
  return parse(localStorage.getItem(STORAGE_KEY));
}

export async function saveUlanzi(settings: UlanziSettings): Promise<void> {
  const host = settings.host.trim();
  if (host === "") throw new Error("Ulanzi host is empty");
  const port = Number.isFinite(settings.port) ? Math.trunc(settings.port) : 80;
  if (port < 1 || port > 65535) throw new Error(`Ulanzi port out of range: ${port}`);
  const value: UlanziSettings = { host, port, enabled: settings.enabled };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
}

/** Prüft die Erreichbarkeit über `/api/stats`; liefert null bei Fehlern/fehlender Konfig. */
export async function ulanziGetStats(): Promise<Record<string, unknown> | null> {
  const settings = await getUlanzi().catch(() => null);
  if (!settings || settings.host.trim() === "") return null;
  try {
    const res = await sendDeviceRequest<Record<string, unknown>>({
      command: "device_ulanzi_request",
      host: settings.host,
      port: settings.port,
      path: "/api/stats",
      method: "GET",
    });
    return typeof res === "object" && res !== null ? res : { ok: true };
  } catch {
    return null;
  }
}

/** Sendet eine einmalige Text-Benachrichtigung an `/api/notify`. */
export async function ulanziSendNotify(payload: UlanziNotifyPayload): Promise<void> {
  const settings = await getUlanzi();
  if (!settings || settings.host.trim() === "") {
    throw new Error("Ulanzi is not configured");
  }
  const text = payload.text.trim();
  if (text === "") {
    throw new Error("Notification text is empty");
  }
  await sendDeviceRequest({
    command: "device_ulanzi_request",
    host: settings.host,
    port: settings.port,
    path: "/api/notify",
    method: "POST",
    body: {
      text,
      ...(typeof payload.duration === "number" ? { duration: payload.duration } : {}),
      ...(payload.color ? { color: payload.color } : {}),
    },
  });
}
