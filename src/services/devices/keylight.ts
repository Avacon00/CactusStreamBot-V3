/**
 * Elgato Key Light (§16): lokales HTTP-API `http://{host}:{port}/elgato/lights`
 * (Default-Port 9123). GET liefert {numberOfLights, lights:[{on:0|1,
 * brightness, temperature}]}; PUT aktualisiert mit derselben Form.
 *
 * Mehrere Lampen: Jede Lampe hat eine eigene Adresse und wird einzeln gesteuert
 * (Liste unter `devices.keylight.lights`). Ältere Einstellungen mit nur
 * `devices.keylight.host`/`port` gelten weiter als eine Lampe.
 *
 * Ehrliche Zustände (local-control-section): Eine nicht erreichbare Lampe liefert
 * `state: null` — die UI zeigt „nicht erreichbar", nie einen erfundenen State (§07).
 * Grenzen 3–100 (brightness) / 143–344 (temperature, mired) sind dokumentierte
 * Elgato-API-Werte; der Service klemmt AUSSENSEITER (Gerät würde sonst mit
 * Fehler antworten — Klemmen ist hier die begrenztere, erklärbare Aktion).
 *
 * Desktop-Transport: Läuft im Tauri-Desktop über das SSRF-gesicherte
 * Rust-IPC `device_keylight_request` (ohne WebView-CSP-Aufweichung für LAN-IPs).
 */

import { settingsRepo } from "@/services/database";
import type { KeyLightEntry, KeyLightState } from "@cactus/contracts";
import { sendDeviceRequest } from "./transport";

const DEFAULT_PORT = 9123;
const KEYLIGHT_PATH = "/elgato/lights";

const BRIGHTNESS_MIN = 3;
const BRIGHTNESS_MAX = 100;
const TEMPERATURE_MIN = 143;
const TEMPERATURE_MAX = 344;

/** Obergrenze, damit eine fehlerhafte Liste nie das Netz mit Anfragen flutet. */
export const KEYLIGHT_MAX_LIGHTS = 16;

export interface KeyLightStatus {
  entry: KeyLightEntry;
  /** `null` = nicht erreichbar. */
  state: KeyLightState | null;
}

/** Elgato-DTO: on ist 0|1, nicht boolean. */
interface ElgatoLight {
  on?: unknown;
  brightness?: unknown;
  temperature?: unknown;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function validPort(value: unknown): number {
  const port = typeof value === "number" ? Math.trunc(value) : NaN;
  return port >= 1 && port <= 65535 ? port : DEFAULT_PORT;
}

/**
 * Eingabe „192.168.1.5; 192.168.1.6“ (oder durch Komma/Leerzeichen getrennt) → eine Lampe je Adresse.
 * Leere Adressen entfallen; Duplikate (gleiche Adresse und Port) auch.
 */
export function parseKeylightHosts(raw: string, port: number, name = ""): KeyLightEntry[] {
  const seen = new Set<string>();
  const result: KeyLightEntry[] = [];
  for (const host of raw.split(/[;,\s]+/).map((part) => part.trim()).filter((part) => part !== "")) {
    const key = `${host.toLowerCase()}:${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ name: result.length === 0 ? name.trim() : "", host, port: validPort(port) });
  }
  return result;
}

/** Konfigurierte Lampen aus den Einstellungen (neue Liste, sonst die alte Einzel-Adresse). */
export function keylightEntriesFromSettings(all: Record<string, unknown>): KeyLightEntry[] {
  const list = all["devices.keylight.lights"];
  if (Array.isArray(list)) {
    const entries: KeyLightEntry[] = [];
    for (const item of list) {
      if (typeof item !== "object" || item === null) continue;
      const row = item as Record<string, unknown>;
      const host = typeof row.host === "string" ? row.host.trim() : "";
      if (host === "") continue;
      entries.push({
        name: typeof row.name === "string" ? row.name.trim() : "",
        host,
        port: validPort(row.port),
      });
    }
    if (entries.length > 0) return entries.slice(0, KEYLIGHT_MAX_LIGHTS);
  }
  const host = typeof all["devices.keylight.host"] === "string" ? (all["devices.keylight.host"] as string).trim() : "";
  if (host === "") return [];
  return parseKeylightHosts(host, validPort(all["devices.keylight.port"])).slice(0, KEYLIGHT_MAX_LIGHTS);
}

export async function keylightConfigured(): Promise<KeyLightEntry[]> {
  return keylightEntriesFromSettings(await settingsRepo.getAll());
}

function toState(light: ElgatoLight): KeyLightState | null {
  const brightness = typeof light.brightness === "number" ? light.brightness : NaN;
  const temperature = typeof light.temperature === "number" ? light.temperature : NaN;
  if (!Number.isFinite(brightness) || !Number.isFinite(temperature)) return null;
  return {
    on: light.on === 1 || light.on === true,
    brightness: clamp(brightness, BRIGHTNESS_MIN, BRIGHTNESS_MAX),
    temperature: clamp(temperature, TEMPERATURE_MIN, TEMPERATURE_MAX),
  };
}

async function request(
  entry: KeyLightEntry,
  method: "GET" | "PUT",
  body?: unknown,
): Promise<KeyLightState | null> {
  try {
    const res = await sendDeviceRequest<{ lights?: unknown }>({
      command: "device_keylight_request",
      host: entry.host,
      port: entry.port,
      path: KEYLIGHT_PATH,
      method,
      body,
    });
    const first = Array.isArray(res?.lights) ? (res.lights[0] as ElgatoLight | undefined) : undefined;
    if (first === undefined) return null;
    return toState(first);
  } catch {
    return null; // Netzwerk/Timeout/Validation/JSON — ehrlich „nicht erreichbar"
  }
}

/** Zustand einer einzelnen Lampe. */
export async function keylightGetOne(entry: KeyLightEntry): Promise<KeyLightState | null> {
  return request(entry, "GET");
}

/**
 * Setzt Teilzustände (on/brightness/temperature) einer Lampe. Liest zuerst den Ist-Zustand
 * (PUT erwartet das volle Light-Objekt); Lampe nicht erreichbar → null.
 */
export async function keylightSetOne(entry: KeyLightEntry, patch: Partial<KeyLightState>): Promise<KeyLightState | null> {
  const current = await request(entry, "GET");
  if (current === null) return null;
  const next: KeyLightState = {
    on: patch.on ?? current.on,
    brightness: clamp(patch.brightness ?? current.brightness, BRIGHTNESS_MIN, BRIGHTNESS_MAX),
    temperature: clamp(patch.temperature ?? current.temperature, TEMPERATURE_MIN, TEMPERATURE_MAX),
  };
  return request(entry, "PUT", {
    numberOfLights: 1,
    lights: [{ on: next.on ? 1 : 0, brightness: next.brightness, temperature: next.temperature }],
  });
}

/** Zustand aller konfigurierten Lampen (parallel; je Lampe erreichbar oder `null`). */
export async function keylightGetAll(): Promise<KeyLightStatus[]> {
  const entries = await keylightConfigured().catch(() => [] as KeyLightEntry[]);
  return Promise.all(entries.map(async (entry) => ({ entry, state: await keylightGetOne(entry) })));
}

/** Setzt allen konfigurierten Lampen denselben Teilzustand (z. B. „alle aus“). */
export async function keylightSetAll(patch: Partial<KeyLightState>): Promise<KeyLightStatus[]> {
  const entries = await keylightConfigured().catch(() => [] as KeyLightEntry[]);
  return Promise.all(entries.map(async (entry) => ({ entry, state: await keylightSetOne(entry, patch) })));
}

/** Kompatibel: Zustand der ersten Lampe (alter Einzel-Aufruf). */
export async function keylightGetState(): Promise<KeyLightState | null> {
  const [first] = await keylightConfigured().catch(() => [] as KeyLightEntry[]);
  return first === undefined ? null : keylightGetOne(first);
}

/** Kompatibel: setzt ALLE Lampen, liefert den Zustand der ersten (null = erste nicht erreichbar). */
export async function keylightSetState(patch: Partial<KeyLightState>): Promise<KeyLightState | null> {
  const all = await keylightSetAll(patch);
  return all[0]?.state ?? null;
}

/* ---- Anzeigewerte: Helligkeit in %, Temperatur als Wärme in % (0 % kalt … 100 % warm) ---- */

/** Wärme in Prozent: 0 % = 7000 K (143 mired, kalt), 100 % = 2900 K (344 mired, warm). */
export function miredToWarmPercent(mired: number): number {
  return Math.round(((clamp(mired, TEMPERATURE_MIN, TEMPERATURE_MAX) - TEMPERATURE_MIN) / (TEMPERATURE_MAX - TEMPERATURE_MIN)) * 100);
}

export function warmPercentToMired(percent: number): number {
  const p = clamp(percent, 0, 100);
  return Math.round(TEMPERATURE_MIN + (p / 100) * (TEMPERATURE_MAX - TEMPERATURE_MIN));
}

/** Farbtemperatur in Kelvin (gerundet auf 50), nur zur Orientierung neben dem Prozentwert. */
export function miredToKelvin(mired: number): number {
  return Math.round(1_000_000 / clamp(mired, TEMPERATURE_MIN, TEMPERATURE_MAX) / 50) * 50;
}
