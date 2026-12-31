// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ASSETS = path.resolve(import.meta.dirname, "../../../src-tauri/assets");
const HTML = readFileSync(path.join(ASSETS, "remote-phone.html"), "utf8");
const SCRIPT = readFileSync(path.join(ASSETS, "remote-phone.js"), "utf8");

interface Call { method: string; path: string; body: unknown; headers: Record<string, string> }

function respond(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

/** Seite laden wie im Browser: Markup, dann das Skript. `routes` beantwortet die Aufrufe der Seite. */
async function load(hash: string, routes: (call: Call) => Response): Promise<Call[]> {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
    const call: Call = {
      method: init.method ?? "GET",
      path: input,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      headers: (init.headers ?? {}) as Record<string, string>,
    };
    calls.push(call);
    return routes(call);
  }));
  const parsed = new DOMParser().parseFromString(HTML, "text/html");
  parsed.querySelectorAll("script").forEach((node) => node.remove());
  document.body.replaceChildren(...Array.from(parsed.body.childNodes));
  window.history.replaceState(null, "", `/${hash}`);
  (0, eval)(SCRIPT);
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  return calls;
}

const $ = (id: string) => document.getElementById(id) as HTMLElement;

beforeEach(() => {
  document.body.innerHTML = "";
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it("ohne Sitzung zeigt die Seite die Kopplung", async () => {
  await load("", () => respond(401, { error: "Not paired" }));
  expect($("pair").hidden).toBe(false);
  expect($("control").hidden).toBe(true);
});

it("der Code aus dem QR-Code geht nur als Body an /api/pair und wird aus der Adresse entfernt", async () => {
  const calls = await load("#code=ABCD-EFGH", (call) => {
    if (call.path === "/api/pair") return respond(200, { ok: true });
    return respond(200, { ok: true, result: { sounds: [], clipMarker: true } });
  });
  const pair = calls.find((c) => c.path === "/api/pair");
  expect(pair?.body).toEqual({ code: "ABCD-EFGH" });
  expect(pair?.headers["X-Cactus-Remote"]).toBe("1");
  expect(window.location.hash).toBe("");
  expect(calls.every((c) => !c.path.includes("ABCD"))).toBe(true);
  expect($("control").hidden).toBe(false);
  expect($("stream-card").hidden).toBe(false);
});

it("Sound-Namen werden als Text gesetzt, nie als Markup; ein Klick sendet nur Sound-ID", async () => {
  const calls = await load("", (call) => {
    if (call.path === "/api/options") return respond(200, { ok: true, result: { sounds: [{ id: "s-1", name: "<img src=x onerror=alert(1)>" }], clipMarker: false } });
    return respond(200, { ok: true });
  });
  const button = document.querySelector("#sounds button") as HTMLButtonElement;
  expect(button.textContent).toBe("<img src=x onerror=alert(1)>");
  expect(document.querySelector("#sounds img")).toBeNull();
  expect($("stream-card").hidden).toBe(true);
  button.click();
  await new Promise((r) => setTimeout(r, 0));
  const action = calls.find((c) => c.path === "/api/action");
  expect(action?.body).toEqual({ action: "sound", target: "s-1" });
  expect(action?.headers["X-Cactus-Remote"]).toBe("1");
});

it("ein Fehler der App wird ehrlich angezeigt; 401 führt zurück zur Kopplung", async () => {
  await load("", (call) => {
    if (call.path === "/api/options") return respond(200, { ok: true, result: { sounds: [], clipMarker: true } });
    return respond(422, { error: "Twitch: Der Kanal ist offline." });
  });
  ($("clip") as HTMLButtonElement).click();
  await new Promise((r) => setTimeout(r, 0));
  expect($("result").textContent).toBe("Twitch: Der Kanal ist offline.");
  expect($("result").className).toBe("bad");

  await load("", (call) => {
    if (call.path === "/api/options") return respond(200, { ok: true, result: { sounds: [], clipMarker: true } });
    return respond(401, { error: "Not paired" });
  });
  ($("marker") as HTMLButtonElement).click();
  await new Promise((r) => setTimeout(r, 0));
  expect($("pair").hidden).toBe(false);
});

it("die Seite lädt keine fremden Quellen und hat kein Inline-Skript", () => {
  expect(HTML).not.toMatch(/https?:\/\//);
  expect(HTML).not.toMatch(/<script(?![^>]*\bsrc=)/);
  expect(SCRIPT).not.toMatch(/innerHTML|document\.write|eval\(/);
});
