// @vitest-environment jsdom
/**
 * Die vier umgestellten Overlay-Seiten im ECHTEN HTML-Artefakt.
 *
 * Prüfgegenstand ist die Wirkung der Parameter auf das, was OBS sieht — nicht
 * die Existenz einer Datei (Klasse E). Geladen wird jeweils die ausgelieferte
 * HTML-Datei samt ihrer Inline-Skripte und der gemeinsamen Runtime; danach
 * wird ein Envelope von Hand durch `onState` geschickt, wie ihn der Gateway
 * liefern würde. Kein Netzwerk, kein erfundener Zustand.
 *
 * Umgebung: Vitest-jsdom (kein eigener JSDOM-Import — dafür gibt es hier keine
 * Typdeklaration). Die Seiten-Inline-Skripte laufen über indirektes eval, die
 * Reihenfolge Seite → Runtime bleibt wie im Browser (§4.8).
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROUTE_DEFAULT_THEME } from "@cactus/contracts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const OVERLAYS_DIR = path.join(ROOT, "src-tauri/assets/overlays");
const RUNTIME_SOURCE = readFileSync(path.join(OVERLAYS_DIR, "shared/cactus-overlay.js"), "utf8");

interface RuntimeApi {
  params: Record<string, string>;
  paramIssues: unknown[];
  onState: ((data: unknown) => void) | null;
  stop: () => void;
}

function api(): RuntimeApi {
  return (window as unknown as { CactusOverlay: RuntimeApi }).CactusOverlay;
}

/** Inline-Skripte einer Seite in Dokumentreihenfolge (ohne src-Skripte). */
function inlineScripts(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return Array.from(doc.querySelectorAll("script:not([src])"), (node) => node.textContent ?? "");
}

const OWNED_ATTRS = ["data-theme", "data-season", "data-accent", "data-position", "data-scale", "data-overlay-preview"];
const OWNED_VARS = ["--cactus-scale", "--cactus-duration-ms", "--cactus-accent", "--cactus-accent-text"];

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("no network in this test"))));
});

afterEach(() => {
  (window as unknown as { CactusOverlay?: RuntimeApi }).CactusOverlay?.stop();
  vi.unstubAllGlobals();
  const root = document.documentElement;
  for (const name of OWNED_ATTRS) root.removeAttribute(name);
  for (const name of OWNED_VARS) root.style.removeProperty(name);
  document.body.replaceChildren();
  delete (window as unknown as { CactusOverlay?: unknown }).CactusOverlay;
});

/**
 * Lädt eine Seite wie OBS: Markup, dann die Inline-Skripte der Seite, dann die
 * gemeinsame Runtime, dann DOMContentLoaded. Die Reihenfolge ist vertraglich
 * (§4.8): die Seite registriert ihren Listener zuerst und setzt darin onState.
 */
async function loadPage(route: string, search: string): Promise<RuntimeApi> {
  (window as unknown as { CactusOverlay?: RuntimeApi }).CactusOverlay?.stop();
  const html = readFileSync(path.join(OVERLAYS_DIR, `${route}.html`), "utf8");
  window.history.replaceState(null, "", `/overlay/${route}${search}`);
  const parsed = new DOMParser().parseFromString(html, "text/html");
  parsed.querySelectorAll("script").forEach((node) => node.remove());
  document.body.replaceChildren(...Array.from(parsed.body.childNodes));

  // DCL geht an ein frisches Ziel, damit kein Boot-Listener einer vorherigen
  // Seite in dieses Dokument zurückzeichnet (ein Test = ein Seitenaufruf).
  const target = new EventTarget();
  const realAdd = document.addEventListener.bind(document);
  document.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: unknown) => {
    if (type === "DOMContentLoaded") {
      target.addEventListener(type, listener as EventListener);
      return;
    }
    realAdd(type, listener, options as never);
  }) as typeof document.addEventListener;
  try {
    for (const source of inlineScripts(html)) (0, eval)(source);
    (0, eval)(RUNTIME_SOURCE);
  } finally {
    document.addEventListener = realAdd;
  }
  const runtime = api();
  target.dispatchEvent(new Event("DOMContentLoaded"));
  await Promise.resolve();
  return runtime;
}

/** Envelope-Daten durch den echten Renderer schicken. */
function publish(data: unknown, updatedAtMs: number = Date.now()): void {
  const handler = api().onState;
  expect(handler, "Seite hat onState nicht gesetzt").toBeTypeOf("function");
  (handler as (d: unknown, envelope: unknown) => void)(data, { updatedAtMs });
}

it("hype-train.html bleibt ohne Zug transparent und feiert Levelwechsel nur einmal", async () => {
  vi.useFakeTimers();
  try {
    const illustration = readFileSync(path.join(OVERLAYS_DIR, "shared/hype-train.svg"), "utf8");
    vi.mocked(fetch).mockImplementation((url) => String(url) === "/shared/hype-train.svg"
      ? Promise.resolve(new Response(illustration))
      : Promise.reject(new Error("no network in this test")));
    await loadPage("hype-train", "?token=t&sound=off");
    await vi.advanceTimersByTimeAsync(0);
    const card = document.querySelector<HTMLElement>("main")!;
    const base = { trainId: "train", active: true, level: 1, goal: 500, total: 450, progress: 450, expiresAtMs: Date.now() + 60_000 };
    expect(card.hidden).toBe(true);
    publish(base);
    expect(card.hidden).toBe(false);
    expect(document.getElementById("hype-level")?.textContent).toBe("Level 1");
    expect(card.querySelectorAll(".hype-train-wheel")).toHaveLength(9);
    expect(document.getElementById("hype-time")?.textContent).toBe("1:00");
    publish({ ...base, total: 500, progress: 500 });
    const confetti = document.querySelector(".hype-confetti");
    expect(confetti).not.toBeNull();
    publish({ ...base, level: 2, total: 600, progress: 100 });
    expect(document.getElementById("hype-progress")?.getAttribute("aria-valuenow")).toBe("20");
    expect(document.querySelector(".hype-confetti")).toBe(confetti);
    vi.advanceTimersByTime(800);
    expect(document.querySelector(".hype-confetti")).toBeNull();
    publish({ ...base, level: 3, total: 1150, progress: 150 });
    expect(document.querySelector(".hype-confetti")).not.toBeNull();
    publish({ ...base, active: false });
    expect(card.hidden).toBe(false);
    expect(card.dataset.departing).toBe("true");
    vi.advanceTimersByTime(700);
    expect(card.hidden).toBe(true);
    publish({ ...base, expiresAtMs: Date.now() - 1 });
    expect(card.hidden).toBe(true);
    publish({ ...base, expiresAtMs: Date.now() + 1000 });
    vi.advanceTimersByTime(1700);
    expect(card.hidden).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["?token=t", "?token=t&sound=off", "?token=t#live-preview"])(
  "hype-train.html spielt Szenengeräusche abhängig von der Quellen-Einstellung (%s)", async (search) => {
    vi.useFakeTimers();
    const played: string[] = [];
    vi.stubGlobal("Audio", class {
      constructor(private url: string) {}
      play() { played.push(this.url); return Promise.resolve(); }
      pause() {}
    });
    try {
      await loadPage("hype-train", search);
      const state = { active: true, level: 1, total: 10, progress: 10, goal: 500 };
      publish(state);
      publish({ ...state, progress: 20 });
      publish({ active: false });
      publish({ active: false });
      expect(played).toEqual(search === "?token=t" ? ["/shared/hype-train-arrival.wav", "/shared/hype-train-departure.wav"] : []);
    } finally { vi.useRealTimers(); }
  },
);

it("hype-train.html markiert Testdaten und schaltet den OBS-Ton ohne neue URL um", async () => {
  vi.useFakeTimers();
  const played: string[] = [];
  const pause = vi.fn();
  vi.stubGlobal("Audio", class {
    constructor(private url: string) {}
    play() { played.push(this.url); return Promise.resolve(); }
    pause = pause;
  });
  try {
    await loadPage("hype-train", "?token=t&sound=off");
    const state = { trainId: "test", isTest: true, active: true, level: 1, progress: 100, goal: 500 };
    publish({ ...state, soundEnabled: true });
    expect(document.getElementById("hype-test")?.hidden).toBe(false);
    publish({ ...state, soundEnabled: false });
    expect(pause).toHaveBeenCalledOnce();
    publish({ active: false, soundEnabled: false });
    expect(played).toEqual(["/shared/hype-train-arrival.wav"]);
  } finally { vi.useRealTimers(); }
});

describe("alerts.html — ?duration steuert die Standzeit", () => {
  it("ohne Parameter gilt der bisherige Wert von 8000 ms", async () => {
    vi.useFakeTimers();
    try {
      await loadPage("alerts", "?token=t");
      publish({ kind: "follow", title: "Neuer Follower", message: "Hallo" });
      const alert = document.getElementById("alert") as HTMLElement;
      expect(alert.classList.contains("visible")).toBe(true);
      vi.advanceTimersByTime(7999);
      expect(alert.classList.contains("visible")).toBe(true);
      vi.advanceTimersByTime(2);
      expect(alert.classList.contains("visible")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("mit ?duration=2000 blendet früher aus", async () => {
    vi.useFakeTimers();
    try {
      const runtime = await loadPage("alerts", "?token=t&duration=2000");
      expect(runtime.params.duration).toBe("2000");
      publish({ kind: "sub", title: "Abo", message: "" });
      const alert = document.getElementById("alert") as HTMLElement;
      vi.advanceTimersByTime(1999);
      expect(alert.classList.contains("visible")).toBe(true);
      vi.advanceTimersByTime(2);
      expect(alert.classList.contains("visible")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ungültige Dauer fällt sichtbar auf 8000 zurück statt sofort zu verschwinden", async () => {
    vi.useFakeTimers();
    try {
      const runtime = await loadPage("alerts", "?token=t&duration=abc");
      expect(runtime.paramIssues).toHaveLength(1);
      publish({ kind: "bits", title: "Bits", message: "100" });
      const alert = document.getElementById("alert") as HTMLElement;
      vi.advanceTimersByTime(3000);
      expect(alert.classList.contains("visible")).toBe(true);
      vi.advanceTimersByTime(5001);
      expect(alert.classList.contains("visible")).toBe(false);
      expect(document.getElementById("cactus-params")?.textContent).toContain("duration");
    } finally {
      vi.useRealTimers();
    }
  });

  it("Akzentfarbe der Art färbt nur diese Karte und läuft nicht in den nächsten Alert", async () => {
    vi.useFakeTimers();
    try {
      await loadPage("alerts", "?token=t");
      const alert = document.getElementById("alert") as HTMLElement;
      publish({ alerts: [{ id: "a1", kind: "raid", title: "Raid", message: "x", atMs: Date.now(), durationMs: 3000, accent: "lila" }] });
      expect(alert.style.getPropertyValue("--cactus-accent")).toBe("#c4b5fd");
      expect(alert.style.getPropertyValue("--cactus-accent-text")).toBe("#c4b5fd");
      expect(document.documentElement.style.getPropertyValue("--cactus-accent")).toBe("");
      vi.advanceTimersByTime(3000 + 500);
      publish({ alerts: [{ id: "a2", kind: "follow", title: "Follow", message: "y", atMs: Date.now() + 1, durationMs: 3000, accent: "#FCD34D" }] });
      expect(alert.style.getPropertyValue("--cactus-accent")).toBe("#fcd34d");
      vi.advanceTimersByTime(3000 + 500);
      publish({ alerts: [{ id: "a3", kind: "sub", title: "Sub", message: "z", atMs: Date.now() + 2, durationMs: 3000 }] });
      expect(alert.style.getPropertyValue("--cactus-accent")).toBe("");
      expect(alert.style.getPropertyValue("--cactus-accent-text")).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("zu dunkle oder ungültige Akzentfarbe im Eintrag wird verworfen", async () => {
    await loadPage("alerts", "?token=t");
    const alert = document.getElementById("alert") as HTMLElement;
    publish({ alerts: [{ id: "d1", kind: "raid", title: "Raid", message: "x", atMs: Date.now(), durationMs: 3000, accent: "#101010" }] });
    expect(alert.classList.contains("visible")).toBe(true);
    expect(alert.style.getPropertyValue("--cactus-accent")).toBe("");
  });

  it("Nutzertexte bleiben Text — kein Markup aus dem Envelope", async () => {
    await loadPage("alerts", "?token=t");
    publish({ kind: "follow", title: "<img src=x onerror=alert(1)>", message: "<b>fett</b>" });
    const title = document.getElementById("alert-title") as HTMLElement;
    expect(title.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(title.querySelector("img")).toBeNull();
    expect(document.getElementById("alert-message")?.querySelector("b")).toBeNull();
  });
});

describe("song-queue.html — ?mode=current-only zeigt nur den laufenden Titel", () => {
  const queue = [
    { title: "Läuft gerade", state: "playing", channelTitle: "Kanal A" },
    { title: "Wartet eins", state: "queued" },
    { title: "Wartet zwei", state: "queued" },
  ];

  it("ohne Parameter stehen alle Einträge und die Überschrift Song Queue", async () => {
    await loadPage("song-queue", "?token=t");
    publish({ queue });
    expect(document.querySelectorAll("#queue li")).toHaveLength(3);
    expect(document.getElementById("heading")?.textContent).toBe("Song Queue");
  });

  it("current-only zeigt genau einen Eintrag und wechselt die Überschrift", async () => {
    const runtime = await loadPage("song-queue", "?token=t&mode=current-only");
    expect(runtime.params.mode).toBe("current-only");
    publish({ queue });
    const rows = document.querySelectorAll("#queue li");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("Läuft gerade");
    expect(document.getElementById("heading")?.textContent).toBe("Now Playing");
    expect(rows[0]?.textContent).not.toContain("Now Playing");
  });

  it("rendert Cover und bestätigten Fortschritt nur für den laufenden Titel", async () => {
    await loadPage("song-queue", "?token=t&mode=current-only&theme=cactus-glass");
    publish({ queue: [queue[1], { ...queue[0], videoId: "M7lc1UVf-VE", durationSec: 90, positionSec: 30 }] });
    expect(document.querySelector("#queue img")?.getAttribute("src")).toBe("https://i.ytimg.com/vi/M7lc1UVf-VE/mqdefault.jpg");
    expect(document.querySelector<HTMLProgressElement>("#queue progress")?.value).toBe(30);
    expect(document.querySelector("#queue")?.textContent).not.toContain("Wartet eins");
  });

  it("current-only mit leerer Queue bleibt ehrlich leer", async () => {
    await loadPage("song-queue", "?token=t&mode=current-only");
    const panel = document.getElementById("song-panel") as HTMLElement;
    expect(panel.hidden).toBe(true);
    publish({ queue });
    expect(panel.hidden).toBe(false);
    publish({ queue: [] });
    expect(panel.hidden).toBe(true);
    expect(document.querySelectorAll("#queue li")).toHaveLength(0);
    expect((document.getElementById("empty") as HTMLElement).style.display).toBe("block");
  });

  it("ungültiger Modus fällt auf full zurück und wird benannt", async () => {
    const runtime = await loadPage("song-queue", "?token=t&mode=compact");
    expect(runtime.params.mode).toBe("full");
    publish({ queue });
    expect(document.querySelectorAll("#queue li")).toHaveLength(3);
    expect(document.getElementById("cactus-params")?.textContent).toContain("mode");
  });

  it("der laufende Titel ist genau einmal als „Now Playing“ benannt, ohne Zustands-Badge", async () => {
    await loadPage("song-queue", "?token=t&accent=rosa");
    publish({ queue });
    const rows = document.querySelectorAll("#queue li");
    expect(rows[0]?.querySelector(".song-label")?.textContent).toBe("Now Playing");
    expect(rows[0]?.querySelector(".cactus-badge")).toBeNull();
    expect(rows[1]?.querySelector(".cactus-badge")?.textContent).toBe("queued");
    expect(document.documentElement.getAttribute("data-accent")).toBe("rosa");
  });
});

describe("community.html — ?mode und ?duration wirken auf den Feed", () => {
  const now = Date.now();
  // So veröffentlicht die App den Feed: chronologisch, das Neueste zuletzt. Das Overlay zeigt es oben.
  const feed = [
    { text: "Raid from Bob (12 viewers)", atMs: now - 60_000 },
    { text: "New follower: Anna", atMs: now - 1000 },
  ];

  it("feed zeigt Zeitstempel, compact lässt sie weg", async () => {
    await loadPage("community", "?token=t");
    publish({ feed });
    const withTime = document.querySelectorAll("#feed li")[0]?.textContent ?? "";
    expect(withTime).toMatch(/\d{1,2}:\d{2}/);

    await loadPage("community", "?token=t&mode=compact");
    publish({ feed });
    const compact = document.querySelectorAll("#feed li")[0]?.textContent ?? "";
    expect(compact).not.toMatch(/\d{1,2}:\d{2}/);
    expect(compact).toContain("New follower: Anna");
  });

  it("duration begrenzt die Neu-Markierung — alter Eintrag bekommt kein Badge", async () => {
    await loadPage("community", "?token=t&duration=2000");
    publish({ feed });
    const rows = document.querySelectorAll("#feed li");
    // Erster Eintrag ist 1 s alt → innerhalb 2 s ⇒ "new".
    expect(rows[0]?.querySelector(".cactus-badge-accent")?.textContent).toBe("new");
    // Zweiter ist 60 s alt ⇒ kein Badge.
    expect(rows[1]?.querySelector(".cactus-badge-accent")).toBeNull();
  });

  it("größere duration markiert auch ältere Einträge als neu", async () => {
    // Obergrenze des Specs (60 s) — der zweite Eintrag ist genau 60 s alt.
    // Etwas jünger wählen, damit die Prüfung nicht an der Rundungsgrenze hängt.
    await loadPage("community", "?token=t&duration=60000");
    publish({ feed: [{ text: "Alt aber innerhalb", atMs: Date.now() - 59_000 }] });
    const row = document.querySelector("#feed li");
    expect(row?.querySelector(".cactus-badge-accent")?.textContent).toBe("new");
  });

  it("ohne gültigen Zeitstempel wird kein Alter behauptet", async () => {
    await loadPage("community", "?token=t");
    publish({ feed: [{ text: "Ohne Zeit" }] });
    const row = document.querySelector("#feed li");
    expect(row?.querySelector(".cactus-badge-accent")).toBeNull();
    expect(row?.textContent).toBe("Ohne Zeit");
  });

  it("Feed-Text bleibt Text", async () => {
    await loadPage("community", "?token=t");
    // Negative test fixture only, no connection or script execution.
    // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag
    publish({ feed: [{ text: "<script>alert(1)</script>", atMs: now }] });
    const row = document.querySelector("#feed li .cactus-break") as HTMLElement;
    expect(row.textContent).toBe("<script>alert(1)</script>");
    expect(row.querySelector("script")).toBeNull();
  });
});

describe("session-recap.html — ?mode stellt Raster oder Liste ein", () => {
  const stats = [
    { label: "Followers", value: 12 },
    { label: "Bits", value: 500 },
  ];

  it("ohne Parameter steht data-mode=grid", async () => {
    await loadPage("session-recap", "?token=t");
    publish({ stats });
    expect(document.getElementById("stats")?.getAttribute("data-mode")).toBe("grid");
    expect(document.querySelectorAll("#stats > div")).toHaveLength(2);
  });

  it("list setzt data-mode=list — die CSS-Regel macht daraus eine Spalte", async () => {
    const runtime = await loadPage("session-recap", "?token=t&mode=list");
    expect(runtime.params.mode).toBe("list");
    publish({ stats });
    expect(document.getElementById("stats")?.getAttribute("data-mode")).toBe("list");
  });

  it("ungültiger Modus fällt auf grid zurück und wird benannt", async () => {
    const runtime = await loadPage("session-recap", "?token=t&mode=spalten");
    expect(runtime.params.mode).toBe("grid");
    publish({ stats });
    expect(document.getElementById("stats")?.getAttribute("data-mode")).toBe("grid");
    expect(document.getElementById("cactus-params")?.textContent).toContain("mode");
  });

  it("Kennzahlen nutzen die Akzent-Textrolle und bleiben Text", async () => {
    await loadPage("session-recap", "?token=t&theme=cactus-retro");
    publish({ stats: [{ label: "<b>Fett</b>", value: "<i>kursiv</i>" }] });
    const value = document.querySelector("#stats .cactus-stat-value") as HTMLElement;
    expect(value.textContent).toBe("<i>kursiv</i>");
    expect(value.querySelector("i")).toBeNull();
    expect(document.documentElement.getAttribute("data-theme")).toBe("cactus-retro");
  });

  it("leerer Recap bleibt ehrlich leer", async () => {
    await loadPage("session-recap", "?token=t");
    publish({ stats: [] });
    expect(document.querySelectorAll("#stats > div")).toHaveLength(0);
    // Ohne Daten steht keine Karte im Bild (kein Platzhalter im Stream).
    expect(document.querySelector(".cactus-card")?.hasAttribute("hidden")).toBe(true);
  });
});

describe("Leerlauf: ohne Inhalt steht keine Karte im Bild", () => {
  const idle: Array<[string, Record<string, unknown>]> = [
    ["goals", { goals: [] }],
    ["poll-prediction", { options: [] }],
    ["session-recap", { stats: [] }],
    ["channel-points", { feed: [] }],
    ["community", { feed: [] }],
    ["fusion-chat", { messages: [] }],
    ["stream-info", {}],
    ["subathon", {}],
    ["audio-visualizer", {}],
    ["commercial-break", { secondsLeft: 0 }],
    ["shoutout", {}],
    ["raid-outgoing", {}],
    ["kofi", {}],
  ];
  it.each(idle)("%s ist im Leerlauf unsichtbar", async (route, data) => {
    await loadPage(route, "?token=t");
    expect(document.querySelector(".cactus-card")?.hasAttribute("hidden")).toBe(true);
    publish(data);
    expect(document.querySelector(".cactus-card")?.hasAttribute("hidden")).toBe(true);
  });

  const active: Array<[string, Record<string, unknown>]> = [
    ["goals", { goals: [{ label: "G", current: 1, target: 2 }] }],
    ["poll-prediction", { options: [{ label: "A", votes: 1 }] }],
    ["session-recap", { stats: [{ label: "Peak", value: 3 }] }],
    ["channel-points", { feed: [{ user: "U", title: "T" }] }],
    ["community", { feed: [{ text: "x", atMs: Date.now() }] }],
    ["fusion-chat", { messages: [{ user: "U", text: "hi" }] }],
    ["stream-info", { title: "Live" }],
    ["subathon", { endsAtMs: Date.now() + 60_000 }],
    ["audio-visualizer", { level: 0.4 }],
    ["commercial-break", { secondsLeft: 30 }],
  ];
  it.each(active)("%s zeigt die Karte mit Inhalt", async (route, data) => {
    await loadPage(route, "?token=t");
    publish(data);
    expect(document.querySelector(".cactus-card")?.hasAttribute("hidden")).toBe(false);
  });
});

describe("Ereignis-Overlays: Anzeigedauer, kein Wiederholen alter Ereignisse", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ["shoutout", { displayName: "Bob" }],
    ["raid-outgoing", { target: "Bob", viewers: 3 }],
    ["kofi", { from: "Bob", amount: "5" }],
  ] as Array<[string, Record<string, unknown>]>)("%s erscheint und verschwindet nach der Anzeigedauer", async (route, data) => {
    vi.useFakeTimers();
    await loadPage(route, "?token=t&duration=2000");
    publish(data);
    const card = document.querySelector(".cactus-card") as HTMLElement;
    expect(card.hasAttribute("hidden")).toBe(false);
    vi.advanceTimersByTime(2100);
    expect(card.hasAttribute("hidden")).toBe(true);
  });

  it("ein beim Laden schon abgelaufenes Ereignis wird nicht wiederholt", async () => {
    await loadPage("shoutout", "?token=t&duration=2000");
    publish({ displayName: "Bob" }, Date.now() - 60_000);
    expect(document.querySelector(".cactus-card")?.hasAttribute("hidden")).toBe(true);
  });
});

describe("Alle 17 visuellen Overlay-Seiten: gemeinsames Parameter-System", () => {
  const routes = [
    "alerts", "song-queue", "community", "session-recap",
    "channel-points", "shoutout", "raid-outgoing", "commercial-break",
    "stream-info", "clip-replay", "subathon", "goals", "poll-prediction",
    "fusion-chat", "audio-visualizer", "emote-gigantify", "kofi",
  ] as const;

  it("jede Seite hat einen Parameter-Kanal für sichtbare Rückfälle", async () => {
    for (const route of routes) {
      await loadPage(route, "?token=t&theme=gibtsnicht");
      const el = document.getElementById("cactus-params");
      expect(el, `${route}: #cactus-params fehlt`).not.toBeNull();
      expect(el?.textContent, route).toContain("theme");
      expect(document.documentElement.getAttribute("data-theme"), route).toBe(ROUTE_DEFAULT_THEME[route]);
    }
  });

  it("jede Seite zeichnet Theme, Position, Skalierung und Saison", async () => {
    for (const route of routes) {
      await loadPage(route, "?token=t&theme=cactus-seasonal&season=winter&position=bottom-right&scale=1.5");
      const root = document.documentElement;
      expect(root.getAttribute("data-theme"), route).toBe("cactus-seasonal");
      expect(root.getAttribute("data-season"), route).toBe("winter");
      expect(root.getAttribute("data-position"), route).toBe("bottom-right");
      expect(root.style.getPropertyValue("--cactus-scale"), route).toBe("1.5");
    }
  });

  it("keine Seite benutzt innerHTML für Nutzdaten", () => {
    // Kommentare ausdrücklich ausnehmen: die Runtime DOKUMENTIERT die Regel
    // ("NIE innerHTML") — der Wortlaut im Kommentar ist kein Verstoß.
    const withoutComments = (source: string): string =>
      source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
    for (const route of routes) {
      const html = readFileSync(path.join(OVERLAYS_DIR, `${route}.html`), "utf8");
      const scripts = withoutComments(inlineScripts(html).join("\n"));
      expect(scripts, route).not.toContain("innerHTML");
      expect(scripts, route).not.toContain("outerHTML");
      expect(scripts, route).not.toContain("insertAdjacentHTML");
    }
    const runtime = withoutComments(RUNTIME_SOURCE);
    expect(runtime).not.toContain("innerHTML");
    expect(runtime).not.toContain("insertAdjacentHTML");
  });

  it("emote-gigantify.html übernimmt ?duration= als Auto-Hide-Zeit", async () => {
    vi.useFakeTimers();
    try {
      await loadPage("emote-gigantify", "?token=t&duration=2500");
      publish({ text: "KAPPA" });
      expect((document.getElementById("text") as HTMLElement).style.display).toBe("block");
      await vi.advanceTimersByTimeAsync(2400);
      expect((document.getElementById("text") as HTMLElement).style.display).toBe("block");
      await vi.advanceTimersByTimeAsync(200);
      expect((document.getElementById("text") as HTMLElement).style.display).toBe("none");
    } finally {
      vi.useRealTimers();
    }
  });
});
describe("music.html — Song-Wünsche als eigene OBS-Quelle (16.11.2026)", () => {
  interface FakeYtPlayer {
    events: Record<string, (event: { data: number }) => void>;
    getCurrentTime?: () => number;
    loadVideoById: ReturnType<typeof vi.fn>;
    cueVideoById: ReturnType<typeof vi.fn>;
    playVideo: ReturnType<typeof vi.fn>;
    pauseVideo: ReturnType<typeof vi.fn>;
    stopVideo: ReturnType<typeof vi.fn>;
    setVolume: ReturnType<typeof vi.fn>;
  }

  /** Gateway-Attrappe: merkt sich Meldungen, liefert den SOLL-Zustand. */
  function fakeGateway(options: { conflict?: boolean } = {}) {
    const reports: Array<Record<string, unknown>> = [];
    let ownerSourceId: string | null = null;
    let desired: Record<string, unknown> = { action: "stop" };
    let generation = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        reports.push(body);
        if (options.conflict) {
          return new Response(JSON.stringify({ error: "another OBS source is already playing the music" }), { status: 409 });
        }
        ownerSourceId ??= String(body.sourceId);
        return new Response(JSON.stringify({ owner: true }), { status: 200 });
      }
      generation += 1;
      return new Response(
        JSON.stringify({ route: "music", generation, updatedAtMs: 1, data: { ...desired, ownerSourceId } }),
        { status: 200 },
      );
    });
    return {
      fetchMock,
      reports,
      setDesired: (next: Record<string, unknown>) => {
        desired = next;
      },
      setOwner: (id: string | null) => {
        ownerSourceId = id;
      },
    };
  }

  async function loadMusic(gateway: ReturnType<typeof fakeGateway>): Promise<FakeYtPlayer> {
    const players: FakeYtPlayer[] = [];
    vi.stubGlobal("fetch", gateway.fetchMock);
    vi.stubGlobal("YT", {
      Player: function (this: FakeYtPlayer, _id: string, opts: { events: FakeYtPlayer["events"] }) {
        this.events = opts.events;
        this.getCurrentTime = () => 42.5;
        this.loadVideoById = vi.fn();
        this.cueVideoById = vi.fn();
        this.playVideo = vi.fn();
        this.pauseVideo = vi.fn();
        this.stopVideo = vi.fn();
        this.setVolume = vi.fn();
        players.push(this);
      },
    });
    await loadPage("music", "?token=t");
    await vi.advanceTimersByTimeAsync(0);
    const player = players[0];
    expect(player, "YouTube-Player wurde nicht angelegt").toBeDefined();
    player!.events.onReady?.({ data: -1 });
    return player!;
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("beansprucht die Wiedergabe, lädt den Titel und meldet Spielen und Ende", async () => {
    const gateway = fakeGateway();
    gateway.setDesired({ requestId: "req-1", videoId: "dQw4w9WgXcQ", title: "Song", playing: true, volume: 40 });
    const player = await loadMusic(gateway);
    await vi.advanceTimersByTimeAsync(2_100);

    expect(gateway.reports[0]).toMatchObject({ report: "ready" });
    expect(String(gateway.reports[0]!.sourceId)).toMatch(/^obs-[0-9a-f]{24}$/);
    expect(player.setVolume).toHaveBeenCalledWith(40);
    expect(player.loadVideoById).toHaveBeenCalledTimes(1);
    expect(player.loadVideoById).toHaveBeenCalledWith("dQw4w9WgXcQ");

    player.events.onStateChange?.({ data: 1 });
    player.events.onStateChange?.({ data: 0 });
    await vi.advanceTimersByTimeAsync(0);
    const states = gateway.reports.filter((r) => r.requestId === "req-1").map((r) => r.report);
    expect(states).toContain("playing");
    expect(states).toContain("ended");
    // Herzschlag/Meldungen tragen die Abspielposition (Player-Fortschritt, 16.11.2026).
    const playingReport = gateway.reports.find((r) => r.report === "playing");
    expect(playingReport?.positionSec).toBe(42.5);

    // Nach dem Ende kein stiller Neustart, auch wenn der SOLL noch „playing" sagt.
    await vi.advanceTimersByTimeAsync(4_000);
    expect(player.loadVideoById).toHaveBeenCalledTimes(1);
    expect(player.playVideo).not.toHaveBeenCalled();
  });

  it("Pause im SOLL pausiert den laufenden Player", async () => {
    const gateway = fakeGateway();
    gateway.setDesired({ requestId: "req-1", videoId: "dQw4w9WgXcQ", title: "Song", playing: true, volume: 40 });
    const player = await loadMusic(gateway);
    await vi.advanceTimersByTimeAsync(2_100);
    player.events.onStateChange?.({ data: 1 });
    gateway.setDesired({ requestId: "req-1", videoId: "dQw4w9WgXcQ", title: "Song", playing: false, volume: 40 });
    await vi.advanceTimersByTimeAsync(2_100);
    expect(player.pauseVideo).toHaveBeenCalled();
  });

  it("eine zweite Quelle mit derselben URL bleibt stumm", async () => {
    const gateway = fakeGateway({ conflict: true });
    gateway.setOwner("obs-somebody-else");
    gateway.setDesired({ requestId: "req-1", videoId: "dQw4w9WgXcQ", title: "Song", playing: true, volume: 40 });
    const player = await loadMusic(gateway);
    await vi.advanceTimersByTimeAsync(4_100);
    expect(player.loadVideoById).not.toHaveBeenCalled();
    expect(player.cueVideoById).not.toHaveBeenCalled();
    expect(document.getElementById("cactus-status")?.textContent).toMatch(/Standby/);
  });
});

describe("alerts.html — Warteschlange, Sound und Bild (16.11.2026)", () => {
  const SOUND = "0f8fad5b-d9cb-469f-a165-70867728950e.mp3";
  const IMAGE = "1f8fad5b-d9cb-469f-a165-70867728950e.gif";
  const VIDEO = "2f8fad5b-d9cb-469f-a165-70867728950e.webm";
  let audios: Array<{ src: string; volume: number; play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn> }>;

  function stubAudio(): void {
    audios = [];
    vi.stubGlobal("Audio", function (this: (typeof audios)[number], src: string) {
      this.src = src;
      this.volume = 1;
      this.play = vi.fn(() => Promise.resolve());
      this.pause = vi.fn();
      audios.push(this);
    });
  }

  function title(): string {
    return document.getElementById("alert-title")?.textContent ?? "";
  }

  function visible(): boolean {
    return (document.getElementById("alert") as HTMLElement).classList.contains("visible");
  }

  beforeEach(() => {
    vi.useFakeTimers();
    stubAudio();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("spielt zwei gleichzeitig eintreffende Alerts nacheinander ab, keiner geht verloren", async () => {
    await loadPage("alerts", "?token=t");
    const now = Date.now();
    publish({
      alerts: [
        { id: "a", kind: "follow", title: "Erster", message: "", atMs: now, durationMs: 3000 },
        { id: "b", kind: "raid", title: "Zweiter", message: "", atMs: now + 1, durationMs: 3000 },
      ],
    });
    expect(title()).toBe("Erster");
    await vi.advanceTimersByTimeAsync(3000);
    expect(visible()).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(title()).toBe("Zweiter");
    expect(visible()).toBe(true);
  });

  const follow = (n: number, title = `A${n}`) => ({ id: `id-${n}`, kind: "follow", title, message: "", atMs: Date.now(), durationMs: 2000 });
  /** Alle noch kommenden Titel in Abspielreihenfolge. */
  async function playOut(): Promise<string[]> {
    const shown: string[] = [];
    for (let step = 0; step < 1_000; step += 1) {
      if (visible() && shown.at(-1) !== title()) shown.push(title());
      await vi.advanceTimersByTimeAsync(250);
    }
    return shown;
  }

  it("begrenzt die Warteschlange auch während der Pause und verwirft die ältesten (Audit M6)", async () => {
    await loadPage("alerts", "?token=t");
    publish({ paused: true, alerts: [] });
    for (let n = 0; n < 60; n += 5) publish({ paused: true, alerts: [0, 1, 2, 3, 4].map((i) => follow(n + i)) });
    expect(visible()).toBe(false);
    publish({ paused: false, alerts: [] });
    const shown = await playOut();
    expect(shown).toHaveLength(50);
    expect([shown[0], shown.at(-1)]).toEqual(["A10", "A59"]);
  });

  it("spielt nach einer langen Pause nichts Veraltetes nach (Audit M6)", async () => {
    await loadPage("alerts", "?token=t");
    publish({ paused: true, alerts: [follow(1), follow(2)] });
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    publish({ paused: false, alerts: [follow(3, "Frisch")] });
    expect(await playOut()).toEqual(["Frisch"]);
  });

  it("merkt sich nur begrenzt viele Alert-IDs (Audit M6)", async () => {
    await loadPage("alerts", "?token=t");
    for (let n = 0; n < 600; n += 1) publish({ paused: true, alerts: [follow(n)] });
    publish({ paused: true, clearBeforeMs: Date.now(), alerts: [] });
    await vi.advanceTimersByTimeAsync(10);
    // Die jüngste ID ist bekannt, die allererste längst vergessen.
    publish({ paused: false, alerts: [follow(599, "Doppelt"), follow(0, "Wieder neu")] });
    expect(await playOut()).toEqual(["Wieder neu"]);
  });

  it("derselbe Feed erneut (nächster Poll) spielt nichts doppelt", async () => {
    await loadPage("alerts", "?token=t");
    const feed = { alerts: [{ id: "a", kind: "follow", title: "Einmal", message: "", atMs: Date.now(), durationMs: 2000 }] };
    publish(feed);
    await vi.advanceTimersByTimeAsync(2600);
    publish(feed);
    expect(visible()).toBe(false);
  });

  it("alte Alerts vor dem Laden der Quelle werden nicht nachgespielt", async () => {
    await loadPage("alerts", "?token=t");
    publish({ alerts: [{ id: "old", kind: "follow", title: "Alt", message: "", atMs: Date.now() - 60_000 }] });
    expect(visible()).toBe(false);
  });

  it("spielt den Sound der Art mit Lautstärke über den Gateway und zeigt das Bild", async () => {
    await loadPage("alerts", "?token=tok123");
    publish({
      alerts: [{ id: "s", kind: "sub", title: "Abo", message: "", atMs: Date.now(), durationMs: 2000, soundFile: SOUND, volume: 40, imageFile: IMAGE }],
    });
    expect(audios).toHaveLength(1);
    expect(audios[0]!.src).toBe(`/api/media/${SOUND}?token=tok123`);
    expect(audios[0]!.volume).toBeCloseTo(0.4);
    expect(audios[0]!.play).toHaveBeenCalled();
    expect((document.getElementById("alert-image") as HTMLImageElement).getAttribute("src")).toBe(`/api/media/${IMAGE}?token=tok123`);
    await vi.advanceTimersByTimeAsync(2000);
    expect(audios[0]!.pause).toHaveBeenCalled();
  });

  it("?sound=off schaltet den Ton ab, das Bild bleibt; ungültiger Wert wird benannt (Redesign v3)", async () => {
    await loadPage("alerts", "?token=t&sound=off");
    publish({ alerts: [{ id: "q", kind: "sub", title: "Abo", message: "", atMs: Date.now(), durationMs: 2000, soundFile: SOUND, imageFile: IMAGE }] });
    expect(audios).toHaveLength(0);
    expect((document.getElementById("alert-image") as HTMLImageElement).getAttribute("src")).toContain(IMAGE);
    expect(visible()).toBe(true);
  });

  it("ohne ?sound spielt der Ton wie bisher; ?sound=laut fällt sichtbar auf „on“ zurück", async () => {
    const runtime = await loadPage("alerts", "?token=t&sound=laut");
    expect(runtime.params.sound).toBe("on");
    expect(runtime.paramIssues).toHaveLength(1);
    publish({ alerts: [{ id: "r", kind: "sub", title: "Abo", message: "", atMs: Date.now(), durationMs: 2000, soundFile: SOUND }] });
    expect(audios).toHaveLength(1);
  });

  const card = (): HTMLElement => document.getElementById("alert") as HTMLElement;

  it("„Datei + Text“: ohne Karte, Video im Alert, Sound statt Videoton, letztes Bild bleibt bis zur Standzeit", async () => {
    await loadPage("alerts", "?token=t");
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    publish({ alerts: [{
      id: "c1", kind: "sub", title: "Neues Abo", message: "Anna", atMs: Date.now(), durationMs: 6000,
      layout: "media-text", videoFile: VIDEO, imageFile: IMAGE, soundFile: SOUND, volume: 50,
    }] });
    const video = document.querySelector("video")!;
    expect(card().classList.contains("custom")).toBe(true);
    expect(card().classList.contains("cactus-card")).toBe(false);
    expect(video.parentElement).toBe(card());
    expect(video.muted).toBe(true);
    expect(audios).toHaveLength(1);
    expect(title()).toBe("Neues Abo");
    // Das Video ersetzt das Bild.
    expect((document.getElementById("alert-image") as HTMLImageElement).getAttribute("src")).toBeNull();

    video.dispatchEvent(new Event("ended"));
    expect(video.getAttribute("src")).not.toBeNull();
    expect(visible()).toBe(true);
    await vi.advanceTimersByTimeAsync(6000);
    expect(visible()).toBe(false);
    expect(pause).toHaveBeenCalled();

    publish({ alerts: [{ id: "c2", kind: "follow", title: "Follow", message: "Ben", atMs: Date.now() + 1, durationMs: 3000 }] });
    await vi.advanceTimersByTimeAsync(500);
    expect(card().classList.contains("cactus-card")).toBe(true);
    expect(card().classList.contains("custom")).toBe(false);
    expect(video.parentElement).toBe(document.body);
  });

  it("„Nur Datei“ mit Bild zeigt nur die Datei und spielt den Sound", async () => {
    await loadPage("alerts", "?token=t");
    publish({ alerts: [{
      id: "o1", kind: "sub", title: "", message: "", atMs: Date.now(), durationMs: 3000,
      layout: "media-only", imageFile: IMAGE, soundFile: SOUND,
    }] });
    expect(visible()).toBe(true);
    expect(card().classList.contains("media-only")).toBe(true);
    expect(title()).toBe("");
    expect((document.getElementById("alert-image") as HTMLImageElement).getAttribute("src")).toContain(IMAGE);
    expect(audios).toHaveLength(1);
  });

  it("„Nur Datei“ mit Video ohne eigenen Sound endet mit dem Video", async () => {
    await loadPage("alerts", "?token=t");
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    publish({ alerts: [{ id: "o2", kind: "sub", atMs: Date.now(), durationMs: 8000, layout: "media-only", videoOnly: true, videoFile: VIDEO }] });
    const video = document.querySelector("video")!;
    expect(visible()).toBe(true);
    expect(video.muted).toBe(false);
    video.dispatchEvent(new Event("ended"));
    expect(visible()).toBe(false);
    expect(video.getAttribute("src")).toBeNull();
  });

  it("eigenes Design ohne abspielbare Datei fällt auf die Karte zurück", async () => {
    await loadPage("alerts", "?token=t");
    publish({ alerts: [{ id: "o3", kind: "sub", title: "Abo", message: "Anna", atMs: Date.now(), durationMs: 3000, layout: "media-text", imageFile: "../x.png" }] });
    expect(card().classList.contains("cactus-card")).toBe(true);
    expect(title()).toBe("Abo");
  });

  it("die Vorschau der Einstellungen bleibt stehen, wird ersetzt und lässt das Video laufen", async () => {
    await loadPage("alerts", "?token=t&sound=off#rehearsal");
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    publish({ preview: { id: "p", kind: "sub", title: "", message: "", atMs: 0, durationMs: 2000, layout: "media-only", videoOnly: true, videoFile: VIDEO, soundFile: SOUND } });
    const video = document.querySelector("video")!;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(visible()).toBe(true);
    expect(video.loop).toBe(true);
    expect(video.muted).toBe(true);
    expect(audios).toHaveLength(0);

    publish({ preview: { id: "p", kind: "sub", title: "Neues Abo", message: "Anna", atMs: 0, durationMs: 2000, imageFile: IMAGE } });
    expect(title()).toBe("Neues Abo");
    expect(video.getAttribute("src")).toBeNull();
    expect(card().classList.contains("cactus-card")).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(visible()).toBe(true);
  });

  it("in OBS (ohne Vorschaumodus) hält nichts an", async () => {
    await loadPage("alerts", "?token=t");
    publish({ preview: { id: "p", kind: "sub", title: "Neues Abo", message: "", atMs: 0, durationMs: 2000 } });
    expect(visible()).toBe(false);
  });

  it("fremde Dateinamen werden nie als Medien-URL gebaut", async () => {
    await loadPage("alerts", "?token=t");
    publish({ alerts: [{ id: "x", kind: "sub", title: "Abo", message: "", atMs: Date.now(), soundFile: "../cactus.db", imageFile: "https://evil.example/x.gif" }] });
    expect(audios).toHaveLength(0);
    expect((document.getElementById("alert-image") as HTMLImageElement).getAttribute("src")).toBeNull();
  });

  it.each([
    ["?token=clip", false],
    ["?token=clip&sound=off", true],
    ["?token=clip#live-preview", true],
  ])("spielt WebM ohne Karte mit passendem Ton und räumt die Quelle auf (%s)", async (search, muted) => {
    await loadPage("alerts", search);
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    publish({
      alerts: [
        { id: "video", kind: "redemption", atMs: Date.now(), durationMs: 8000, videoFile: VIDEO, videoOnly: true, volume: 35 },
        { id: "follow-after-video", kind: "follow", title: "Neuer Follow", atMs: Date.now() + 1 },
      ],
    });

    const video = document.querySelector("video")!;
    expect(video.getAttribute("src")).toBe(`/api/media/${VIDEO}?token=clip`);
    expect(video.hidden).toBe(false);
    expect(video.muted).toBe(muted);
    expect(video.volume).toBeCloseTo(0.35);
    expect(play).toHaveBeenCalledOnce();
    expect(visible()).toBe(false);

    video.dispatchEvent(new Event("ended"));
    expect(pause).toHaveBeenCalledOnce();
    expect(video.getAttribute("src")).toBeNull();
    expect(video.hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(visible()).toBe(true);
    expect(title()).toBe("Neuer Follow");
  });

  it("beendet WebM und Karte nach der eingestellten Anzeigedauer", async () => {
    await loadPage("alerts", "?token=clip&duration=2000");
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    const message = "<img src=x> hat Feuerwerk eingelöst.";
    publish({
      alerts: [{
        id: "clip", kind: "redemption", title: "Feuerwerk", message, atMs: Date.now(), durationMs: 8000, videoFile: VIDEO,
      }],
    });

    const video = document.querySelector("video")!;
    expect(video.hidden).toBe(false);
    expect(visible()).toBe(true);
    const renderedMessage = document.getElementById("alert-message");
    expect(renderedMessage?.textContent).toBe(message);
    expect(renderedMessage?.children).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(visible()).toBe(false);
    expect(pause).toHaveBeenCalledOnce();
    expect(video.getAttribute("src")).toBeNull();
  });

  it("Test-Alert der Fernbedienung wird weiter angezeigt", async () => {
    await loadPage("alerts", "?token=t");
    publish({ type: "test-alert", kind: "follow" });
    expect(title()).toBe("Follow");
    expect(document.getElementById("alert-message")?.textContent).toBe("Test alert");
  });

  describe("Steuerung aus der App (Pause, Überspringen, Leeren)", () => {
    const entry = (id: string, offset: number) => ({ id, kind: "follow", title: id, message: "", atMs: Date.now() + offset, durationMs: 3000 });

    it("Pause hält wartende Alerts zurück, der laufende endet, Fortsetzen spielt weiter", async () => {
      await loadPage("alerts", "?token=t");
      publish({ alerts: [entry("A", 0), entry("B", 1)], paused: false, skipTick: 0, clearBeforeMs: 0 });
      expect(title()).toBe("A");
      publish({ alerts: [entry("A", 0), entry("B", 1)], paused: true, skipTick: 0, clearBeforeMs: 0 });
      await vi.advanceTimersByTimeAsync(3600);
      expect(visible()).toBe(false); // A ist zu Ende, B wartet
      expect(title()).toBe("A");
      publish({ alerts: [entry("A", 0), entry("B", 1)], paused: false, skipTick: 0, clearBeforeMs: 0 });
      expect(title()).toBe("B");
      expect(visible()).toBe(true);
    });

    it("Überspringen beendet nur den laufenden Alert, der nächste folgt", async () => {
      await loadPage("alerts", "?token=t");
      publish({ alerts: [entry("A", 0), entry("B", 1)], skipTick: 0 });
      expect(title()).toBe("A");
      publish({ alerts: [entry("A", 0), entry("B", 1)], skipTick: 1 });
      expect(visible()).toBe(false);
      await vi.advanceTimersByTimeAsync(500);
      expect(title()).toBe("B");
    });

    it("ein erster Zählerstand nach dem Laden überspringt nichts", async () => {
      await loadPage("alerts", "?token=t");
      publish({ alerts: [entry("A", 0)], skipTick: 7 });
      expect(title()).toBe("A");
      expect(visible()).toBe(true);
    });

    it("Leeren verwirft den laufenden und alle wartenden Alerts, neue danach laufen wieder", async () => {
      await loadPage("alerts", "?token=t");
      const t0 = Date.now();
      publish({ alerts: [entry("A", 0), entry("B", 1), entry("C", 2)], clearBeforeMs: 0 });
      expect(title()).toBe("A");
      publish({ alerts: [], clearBeforeMs: t0 + 10 });
      expect(visible()).toBe(false);
      await vi.advanceTimersByTimeAsync(1000);
      expect(visible()).toBe(false); // B und C sind verworfen
      publish({ alerts: [{ ...entry("D", 100), atMs: t0 + 100 }], clearBeforeMs: t0 + 10 });
      expect(title()).toBe("D");
    });
  });
});

describe("music.html — alte 127.0.0.1-Quellen wechseln auf localhost", () => {
  const html = readFileSync(path.join(OVERLAYS_DIR, "music.html"), "utf8");
  const script = /<script data-localhost-redirect>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";

  function run(href: string): ReturnType<typeof vi.fn> {
    const replace = vi.fn();
    new Function("window", script)({ location: { href, hostname: new URL(href).hostname, replace } });
    return replace;
  }

  it("leitet mit gleichem Token weiter", () => {
    expect(run("http://127.0.0.1:18455/overlay/music?token=abc"))
      .toHaveBeenCalledWith("http://localhost:18455/overlay/music?token=abc");
  });

  it("lädt auf localhost ohne Weiterleitung", () => {
    expect(run("http://localhost:18455/overlay/music?token=abc")).not.toHaveBeenCalled();
  });
});
