// @vitest-environment jsdom
/**
 * Overlay-Runtime: Parameter-Parsing und Anwendung im ECHTEN Auslieferungs-
 * artefakt (`src-tauri/assets/overlays/shared/cactus-overlay.js`).
 *
 * Bewusst wird die Datei geladen, wie OBS sie lädt (Route aus dem Pfad, Query
 * aus location.search) — nicht eine nachgebaute Kopie. Ein Test gegen eine
 * Kopie wäre grün, während die ausgelieferte Datei längst etwas anderes tut
 * (Klasse E).
 *
 * Umgebung: die Vitest-jsdom-Umgebung des Projekts (kein eigener JSDOM-Import,
 * dafür gibt es hier keine Typdeklaration). Die URL wird per history.replaceState
 * gesetzt, das Skript per indirektem eval ausgeführt — es läuft damit im
 * globalen Fenster, genau wie ein <script src>. Weil das Dokument beim Test
 * schon "complete" ist, wird DOMContentLoaded ausdrücklich ausgelöst; das ist
 * derselbe Zeitpunkt, an dem der Browser den Boot-Listener der Runtime ruft.
 *
 * Zusätzlich sichert die Paritätsprüfung unten, dass der ES5-Spiegel in der
 * Runtime und der TS-Vertrag in @cactus/contracts dieselben Werte haben.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OVERLAY_ACCENTS,
  OVERLAY_ACCENT_HEX,
  OVERLAY_ACCENT_MIN_LUMINANCE,
  OVERLAY_DURATION_MAX_MS,
  OVERLAY_DURATION_MIN_MS,
  OVERLAY_POSITIONS,
  OVERLAY_ROUTE_PARAMS,
  OVERLAY_SCALE_MAX,
  OVERLAY_SCALE_MIN,
  OVERLAY_SEASONS,
  OVERLAY_THEMES,
  effectiveOverlayParams,
  type OverlayRoute,
} from "@cactus/contracts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const RUNTIME_PATH = path.join(ROOT, "src-tauri/assets/overlays/shared/cactus-overlay.js");
const RUNTIME_SOURCE = readFileSync(RUNTIME_PATH, "utf8");

interface RuntimeIssue {
  key: string;
  value: string;
  reason: string;
  fallback: string;
}

interface RuntimeApi {
  fit: (el?: HTMLElement) => void;
  route: string;
  token: string;
  params: Record<string, string>;
  paramIssues: RuntimeIssue[];
  parseParams: (route: string, search: string) => { values: Record<string, string>; issues: RuntimeIssue[] };
  applyParams: (values: Record<string, string>, issues: RuntimeIssue[]) => void;
  stop: () => void;
  onState: ((data: unknown, envelope?: unknown) => void) | null;
}

function api(): RuntimeApi {
  return (window as unknown as { CactusOverlay: RuntimeApi }).CactusOverlay;
}

/** Attribute/Variablen, die die Runtime setzt — zwischen Tests zurücksetzen. */
const OWNED_ATTRS = ["data-theme", "data-season", "data-accent", "data-position", "data-scale"];
const OWNED_VARS = ["--cactus-scale", "--cactus-duration-ms", "--cactus-accent", "--cactus-accent-text"];

function resetDocument(): void {
  const root = document.documentElement;
  for (const name of OWNED_ATTRS) root.removeAttribute(name);
  for (const name of OWNED_VARS) root.style.removeProperty(name);
  document.body.replaceChildren();
  delete (window as unknown as { CactusOverlay?: unknown }).CactusOverlay;
}

beforeEach(() => {
  resetDocument();
  // Kein echtes Netz im Test: der Poll scheitert sofort und ehrlich.
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("no network in this test"))));
});

afterEach(() => {
  // Timer der Runtime stoppen, sonst pollt ein alter Lauf in den nächsten Test.
  (window as unknown as { CactusOverlay?: RuntimeApi }).CactusOverlay?.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetDocument();
});

/**
 * Lädt die Runtime wie eine Browserquelle: Pfad = Route, Query = Parameter.
 *
 * Die Runtime bootet über einen DOMContentLoaded-Listener am Dokument. Ein
 * zweiter Boot im selben Testdokument würde beim nächsten DCL auch den ALTEN
 * Lauf erneut zeichnen lassen — mit dessen alter Route und alten Werten. Damit
 * ein Test einem frischen Seitenaufruf entspricht, wird das echte DCL-Ereignis
 * durch ein Zielobjekt ersetzt, das nur die NEUE Instanz kennt: die alten
 * Listener hängen am Dokument und bekommen dieses Ereignis nie zu sehen.
 */
async function boot(route: string, search: string): Promise<RuntimeApi> {
  (window as unknown as { CactusOverlay?: RuntimeApi }).CactusOverlay?.stop();
  resetDocument();
  window.history.replaceState(null, "", `/overlay/${route}${search}`);
  const status = document.createElement("span");
  status.id = "cactus-status";
  status.className = "cactus-status";
  const params = document.createElement("span");
  params.id = "cactus-params";
  params.className = "cactus-params";
  const card = document.createElement("main");
  card.className = "cactus-card";
  document.body.append(status, params, card);

  // Nur für die Dauer der Skriptausführung zeigt `document.addEventListener`
  // auf ein frisches Ziel — die Runtime registriert sich dort, nicht am
  // geteilten Dokument. Alles andere am Dokument bleibt unverändert.
  const target = new EventTarget();
  const realAdd = document.addEventListener.bind(document);
  const realRemove = document.removeEventListener.bind(document);
  document.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: unknown) => {
    if (type === "DOMContentLoaded") {
      target.addEventListener(type, listener as EventListener);
      return;
    }
    realAdd(type, listener, options as never);
  }) as typeof document.addEventListener;

  try {
    // Indirektes eval = Ausführung im globalen Geltungsbereich (wie <script src>).
    (0, eval)(RUNTIME_SOURCE);
  } finally {
    document.addEventListener = realAdd;
    document.removeEventListener = realRemove;
  }

  const fresh = api();
  target.dispatchEvent(new Event("DOMContentLoaded"));
  await Promise.resolve();
  return fresh;
}

describe("Parsing gegen gültige Werte", () => {
  it("übernimmt jeden Kernparameter unverändert", async () => {
    const runtime = await boot(
      "alerts",
      "?token=t&theme=cactus-retro&duration=12000&scale=1.25&position=bottom-left&accent=gelb&season=winter&sound=off",
    );
    expect(runtime.paramIssues).toEqual([]);
    expect(runtime.params).toEqual({
      theme: "cactus-retro",
      duration: "12000",
      scale: "1.25",
      position: "bottom-left",
      accent: "gelb",
      season: "winter",
      sound: "off", // nur Alerts (Redesign v3, Etappe 4)
    });
  });

  it("akzeptiert alle Themes, Positionen, Saisons und Akzent-Presets", async () => {
    const runtime = await boot("alerts", "?token=t");
    for (const theme of OVERLAY_THEMES) {
      expect(runtime.parseParams("alerts", `?theme=${theme}`).issues, theme).toEqual([]);
    }
    for (const position of OVERLAY_POSITIONS) {
      expect(runtime.parseParams("alerts", `?position=${position}`).issues, position).toEqual([]);
    }
    for (const season of OVERLAY_SEASONS) {
      expect(runtime.parseParams("alerts", `?season=${season}`).issues, season).toEqual([]);
    }
    for (const accent of OVERLAY_ACCENTS) {
      expect(runtime.parseParams("alerts", `?accent=${accent}`).issues, accent).toEqual([]);
    }
  });

  it("Grenzwerte sind eingeschlossen", async () => {
    const runtime = await boot("alerts", "?token=t");
    for (const duration of [OVERLAY_DURATION_MIN_MS, OVERLAY_DURATION_MAX_MS]) {
      expect(runtime.parseParams("alerts", `?duration=${duration}`).values.duration).toBe(String(duration));
    }
    for (const scale of [OVERLAY_SCALE_MIN, OVERLAY_SCALE_MAX]) {
      expect(runtime.parseParams("alerts", `?scale=${scale}`).values.scale).toBe(String(scale));
    }
  });

  it("routenspezifische Modi gelten nur auf ihrer Route", async () => {
    const runtime = await boot("song-queue", "?token=t&mode=current-only");
    expect(runtime.params.mode).toBe("current-only");
    expect(runtime.parseParams("community", "?mode=compact").values.mode).toBe("compact");
    expect(runtime.parseParams("session-recap", "?mode=list").values.mode).toBe("list");
    expect(runtime.parseParams("song-queue", "?mode=compact").issues[0]?.reason).toBe("not-in-list");
    expect(runtime.parseParams("alerts", "?mode=full").issues[0]?.reason).toBe("unknown-param");
  });
});

describe("Parsing gegen fehlende Werte", () => {
  it("ohne Parameter gelten exakt die Defaults, ohne Meldung", async () => {
    const runtime = await boot("alerts", "?token=t");
    expect(runtime.paramIssues).toEqual([]);
    expect(runtime.params).toEqual(effectiveOverlayParams("alerts", {}));
    expect(document.getElementById("cactus-params")?.textContent).toBe("");
  });

  it("auch ganz ohne Query bleibt der Default stehen", async () => {
    const runtime = await boot("session-recap", "");
    expect(runtime.params.mode).toBe("grid");
    expect(runtime.params.theme).toBe("cactus-glass");
  });

  it("teilweise gesetzte Optionen lassen die übrigen Defaults unberührt", async () => {
    const runtime = await boot("song-queue", "?token=t&theme=cactus-soft");
    expect(runtime.params).toEqual(effectiveOverlayParams("song-queue", { theme: "cactus-soft" }));
  });

  it("nicht umgestellte Routen bekommen keine Theme-Attribute", async () => {
    const runtime = await boot("audio", "?token=t&theme=cactus-soft");
    expect(runtime.params).toEqual({});
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    // Der unbekannte Parameter wird trotzdem benannt (ehrlich statt still).
    expect(runtime.paramIssues[0]).toMatchObject({ key: "theme", reason: "unknown-param" });
  });
});

describe("Parsing gegen ungültige Werte — sichtbarer Rückfall", () => {
  it("Enum-Fehler meldet Grund und Ersatzwert und zeichnet den Default", async () => {
    const runtime = await boot("alerts", "?token=t&theme=macos");
    expect(runtime.params.theme).toBe("cactus-neon");
    expect(runtime.paramIssues).toEqual([
      { key: "theme", value: "macos", reason: "not-in-list", fallback: "cactus-neon" },
    ]);
    expect(document.documentElement.getAttribute("data-theme")).toBe("cactus-neon");
    const shown = document.getElementById("cactus-params")?.textContent ?? "";
    expect(shown).toContain("theme");
    expect(shown).toContain("macos");
    expect(shown).toContain("cactus-neon");
  });

  it("Zahlen außerhalb der Grenzen fallen zurück", async () => {
    const runtime = await boot("alerts", "?token=t&duration=999&scale=9");
    expect(runtime.params.duration).toBe("8000");
    expect(runtime.params.scale).toBe("1");
    expect(runtime.paramIssues.map((i) => i.reason)).toEqual(["out-of-range", "out-of-range"]);
  });

  it("Nicht-Zahlen fallen zurück — auch Schreibweisen, die Number() schluckt", async () => {
    const runtime = await boot("alerts", "?token=t");
    for (const bad of ["8s", "abc", "1e4", "0x10", "Infinity", "1,5", "8000.5"]) {
      const parsed = runtime.parseParams("alerts", `?duration=${encodeURIComponent(bad)}`);
      expect(parsed.issues[0]?.reason, bad).toBe("not-a-number");
      expect(parsed.values.duration, bad).toBe("8000");
    }
  });

  it("leerer Wert fällt zurück statt als gültig zu gelten", async () => {
    const runtime = await boot("alerts", "?token=t&theme=&scale=&accent=");
    expect(runtime.params.theme).toBe("cactus-neon");
    expect(runtime.params.scale).toBe("1");
    expect(runtime.params.accent).toBe("mint");
    expect(runtime.paramIssues).toHaveLength(3);
  });

  it("unbekannte Parameter werden benannt und nicht ins Dokument geschrieben", async () => {
    const runtime = await boot("alerts", "?token=t&speed=60&evil=%3Cscript%3E");
    expect(runtime.paramIssues.map((i) => i.key)).toEqual(["speed", "evil"]);
    expect(document.documentElement.hasAttribute("evil")).toBe(false);
    expect(document.querySelector("script")).toBeNull();
  });

  it("Meldungen laufen über textContent — Markup in der URL wird NICHT geparst", async () => {
    await boot("alerts", "?token=t&theme=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E");
    const el = document.getElementById("cactus-params");
    expect(el?.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(el?.querySelector("img")).toBeNull();
    expect(el?.innerHTML).not.toContain("<img");
  });

  it("zu dunkler Akzent fällt sichtbar zurück statt unleserlich zu zeichnen", async () => {
    const runtime = await boot("alerts", "?token=t&accent=%23000000");
    expect(runtime.params.accent).toBe("mint");
    expect(runtime.paramIssues[0]?.reason).toBe("too-dark");
    expect(document.documentElement.getAttribute("data-accent")).toBe("mint");
  });

  it("Formfehler bei Farbe melden bad-color", async () => {
    const runtime = await boot("alerts", "?token=t&accent=rot");
    expect(runtime.paramIssues[0]?.reason).toBe("bad-color");
    expect(runtime.params.accent).toBe("mint");
  });
});

describe("Anwendung im Dokument", () => {
  it("schreibt Theme, Position, Skalierung und Dauer", async () => {
    await boot("alerts", "?token=t&theme=cactus-soft&position=top-right&scale=1.5&duration=3000");
    const root = document.documentElement;
    expect(root.getAttribute("data-theme")).toBe("cactus-soft");
    expect(root.getAttribute("data-position")).toBe("top-right");
    expect(root.getAttribute("data-scale")).toBe("1.5");
    expect(root.style.getPropertyValue("--cactus-scale")).toBe("1.5");
    expect(root.style.getPropertyValue("--cactus-duration-ms")).toBe("3000ms");
  });

  it("Saison wirkt nur im Saison-Theme und wird sonst sichtbar beanstandet", async () => {
    await boot("alerts", "?token=t&theme=cactus-seasonal&season=autumn");
    expect(document.documentElement.getAttribute("data-season")).toBe("autumn");
    expect(api().paramIssues).toEqual([]);

    api().stop();
    resetDocument();
    await boot("alerts", "?token=t&theme=cactus-soft&season=autumn");
    expect(document.documentElement.hasAttribute("data-season")).toBe(false);
    const shown = document.getElementById("cactus-params")?.textContent ?? "";
    expect(shown).toContain("season");
    expect(shown).toContain("cactus-seasonal");
  });

  it("Akzent-Preset setzt das Attribut, freie Hexfarbe die Inline-Variablen", async () => {
    await boot("alerts", "?token=t&theme=cactus-soft");
    // Ohne ?accent= gilt die Eigenfarbe des Themes: kein data-accent-Preset überschreibt sie.
    expect(document.documentElement.hasAttribute("data-accent")).toBe(false);
    await boot("alerts", "?token=t&theme=cactus-soft&accent=mint");
    expect(document.documentElement.getAttribute("data-accent")).toBe("mint");
    await boot("alerts", "?token=t&accent=rosa");
    expect(document.documentElement.getAttribute("data-accent")).toBe("rosa");
    expect(document.documentElement.style.getPropertyValue("--cactus-accent")).toBe("");

    api().stop();
    resetDocument();
    await boot("alerts", "?token=t&accent=%23ABCDEF");
    const root = document.documentElement;
    expect(root.hasAttribute("data-accent")).toBe(false);
    expect(root.style.getPropertyValue("--cactus-accent")).toBe("#abcdef");
    expect(root.style.getPropertyValue("--cactus-accent-text")).toBe("#abcdef");
  });

  it("Parametermeldung überschreibt die Gateway-Statuszeile nicht", async () => {
    await boot("alerts", "?token=t&theme=macos");
    await Promise.resolve();
    const status = document.getElementById("cactus-status");
    const params = document.getElementById("cactus-params");
    expect(params?.textContent).toContain("macos");
    // Der Poll läuft und scheitert am untergeschobenen fetch — diese
    // Gateway-Meldung muss UNABHÄNGIG von der Parametermeldung stehen bleiben.
    expect(status?.textContent).toBe("Waiting for gateway…");
    expect(status?.textContent).not.toContain("macos");
    expect(params?.textContent).not.toContain("gateway");
  });

  it("404 = noch nichts veröffentlicht: Leerlauf, keine rote Gateway-Meldung (Generalprobe 16.11.2026)", async () => {
    const response = new Response(JSON.stringify({ error: "no state published yet" }), { status: 404 });
    vi.stubGlobal("fetch", vi.fn(async () => response));
    await boot("alerts", "?token=t");
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    const status = document.getElementById("cactus-status");
    expect(status?.textContent).toBe("");
    expect(status?.textContent).not.toContain("404");
    expect(response.bodyUsed).toBe(true);
  });

  it("nimmt nach einem Neustart des Gateways (Zähler zurückgesetzt) neuere Zustände an, alte bleiben draußen", async () => {
    vi.useFakeTimers();
    try {
      let current: { generation: number; updatedAtMs: number; data: { n: number } } | null = null;
      vi.stubGlobal("fetch", vi.fn(async () =>
        current === null
          ? new Response("{}", { status: 404 })
          : new Response(JSON.stringify(current), { status: 200 })));
      const runtime = await boot("alerts", "?token=t");
      const seen: number[] = [];
      runtime.onState = (data) => seen.push((data as { n: number }).n);

      const deliver = async (envelope: NonNullable<typeof current>): Promise<void> => {
        current = envelope;
        await vi.advanceTimersByTimeAsync(1600);
      };
      await deliver({ generation: 41, updatedAtMs: 1000, data: { n: 1 } });
      await deliver({ generation: 41, updatedAtMs: 1000, data: { n: 1 } }); // derselbe Zustand, nur erneut abgefragt
      await deliver({ generation: 1, updatedAtMs: 2000, data: { n: 2 } }); // Gateway neu gestartet, Zähler bei 1
      await deliver({ generation: 2, updatedAtMs: 3000, data: { n: 3 } });
      await deliver({ generation: 1, updatedAtMs: 2000, data: { n: 4 } }); // verspäteter älterer Zustand
      await deliver({ generation: 3, updatedAtMs: 4000, data: { n: 5 } });

      expect(seen).toEqual([1, 2, 3, 5]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("andere HTTP-Fehler bleiben sichtbar", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    await boot("alerts", "?token=t");
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(document.getElementById("cactus-status")?.textContent).toBe("Gateway: HTTP 401");
  });

  it("ohne Token bleibt die ehrliche Pairing-Meldung stehen", async () => {
    await boot("alerts", "?theme=macos");
    expect(document.getElementById("cactus-status")?.textContent).toContain("No token");
    expect(document.getElementById("cactus-params")?.textContent).toContain("macos");
  });

  it("Token bleibt ausschließlich Pairing-Material und wird nie zum Parameter", async () => {
    const runtime = await boot("alerts", "?token=geheimer-token&theme=cactus-soft");
    expect(runtime.token).toBe("geheimer-token");
    expect(runtime.params.token).toBeUndefined();
    expect(runtime.paramIssues).toEqual([]);
    expect(document.getElementById("cactus-params")?.textContent).toBe("");
  });
});

describe("Parität: ES5-Runtime ↔ @cactus/contracts", () => {
  /** Liest einen `var NAME = [ … ];`-Block aus der Runtime. */
  function runtimeArray(name: string): string[] {
    const marker = `var ${name} = [`;
    const start = RUNTIME_SOURCE.indexOf(marker);
    expect(start, `${name} fehlt in der Runtime`).toBeGreaterThanOrEqual(0);
    const rest = RUNTIME_SOURCE.slice(start + marker.length);
    const end = rest.indexOf("]");
    return [...rest.slice(0, end).matchAll(/"([^"]+)"/g)].map((m) => m[1] as string);
  }

  function runtimeNumber(name: string): number {
    const assignment = RUNTIME_SOURCE.split(`var ${name} = `)[1] ?? "";
    const match = /^([\d.]+);/.exec(assignment);
    expect(match, `${name} fehlt in der Runtime`).not.toBeNull();
    return Number(match?.[1]);
  }

  it("Enums stimmen in Inhalt UND Reihenfolge überein", () => {
    expect(runtimeArray("OVERLAY_THEMES")).toEqual([...OVERLAY_THEMES]);
    expect(runtimeArray("OVERLAY_SEASONS")).toEqual([...OVERLAY_SEASONS]);
    expect(runtimeArray("OVERLAY_POSITIONS")).toEqual([...OVERLAY_POSITIONS]);
    expect(runtimeArray("OVERLAY_ACCENTS")).toEqual([...OVERLAY_ACCENTS]);
  });

  it("Grenzen und Schwellwerte sind identisch", () => {
    expect(runtimeNumber("OVERLAY_DURATION_MIN_MS")).toBe(OVERLAY_DURATION_MIN_MS);
    expect(runtimeNumber("OVERLAY_DURATION_MAX_MS")).toBe(OVERLAY_DURATION_MAX_MS);
    expect(runtimeNumber("OVERLAY_SCALE_MIN")).toBe(OVERLAY_SCALE_MIN);
    expect(runtimeNumber("OVERLAY_SCALE_MAX")).toBe(OVERLAY_SCALE_MAX);
    expect(runtimeNumber("OVERLAY_ACCENT_MIN_LUMINANCE")).toBe(OVERLAY_ACCENT_MIN_LUMINANCE);
  });

  it("Akzent-Hexwerte sind identisch", () => {
    for (const accent of OVERLAY_ACCENTS) {
      expect(RUNTIME_SOURCE, accent).toContain(`${accent}: "${OVERLAY_ACCENT_HEX[accent]}"`);
    }
  });

  it("Spec je Route: gleiche Schlüssel, gleiche Werte, gleiche Defaults", async () => {
    const runtime = await boot("alerts", "?token=t");
    const routes = Object.keys(OVERLAY_ROUTE_PARAMS) as OverlayRoute[];
    expect(routes).toHaveLength(18);
    for (const route of routes) {
      const tsDefaults = effectiveOverlayParams(route, {});
      const jsDefaults = runtime.parseParams(route, "").values;
      expect(Object.keys(jsDefaults), route).toEqual(Object.keys(tsDefaults));
      expect(jsDefaults, route).toEqual(tsDefaults);
      // Jeder Spec-Wert muss sich auf BEIDEN Seiten gleich verhalten.
      for (const [key, spec] of Object.entries(OVERLAY_ROUTE_PARAMS[route] ?? {})) {
        const probe = spec.kind === "int" || spec.kind === "float" ? String(spec.min) : (spec.values?.[0] ?? spec.default);
        expect(runtime.parseParams(route, `?${key}=${encodeURIComponent(probe)}`).values[key], `${route}.${key}`)
          .toBe(effectiveOverlayParams(route, { [key]: probe })[key]);
        expect(runtime.parseParams(route, `?${key}=__ungueltig__`).issues[0]?.key, `${route}.${key}`).toBe(key);
      }
    }
  });

  it("Routen ohne TS-Spec (audio) haben auch in der Runtime keinen Spec", async () => {
    const runtime = await boot("alerts", "?token=t");
    for (const route of ["audio"] as OverlayRoute[]) {
      expect(OVERLAY_ROUTE_PARAMS[route], route).toBeUndefined();
      expect(runtime.parseParams(route, "").values, route).toEqual({});
    }
  });
});

describe("lange Listen (Live-Probe 08.12.2026: drittes Ziel abgeschnitten)", () => {
  it("verkleinert die Karte, bis sie in die Quelle passt, und lässt passende Karten unverändert", async () => {
    const runtime = await boot("goals", "?token=t");
    const card = document.createElement("main");
    card.className = "cactus-card";
    document.body.append(card);
    let height = 520;
    Object.defineProperty(card, "offsetHeight", { configurable: true, get: () => height });
    window.innerHeight = 260;
    document.body.style.padding = "20px"; // wie bei positionierten Overlays

    runtime.fit(card);
    expect(Number(card.style.zoom)).toBeCloseTo(220 / 520, 5);
    height = 200;
    runtime.fit(card);
    expect(card.style.zoom).toBe("");
    document.body.style.padding = "";
    card.remove();
    runtime.stop();
  });
});

it("accepts rehearsal frames only from the trusted parent", async () => {
  const parentWindow = document.createElement("iframe");
  document.body.append(parentWindow);
  const source = parentWindow.contentWindow!;
  vi.stubGlobal("parent", source);
  const runtime = await boot("alerts", "#rehearsal");
  const receive = vi.fn();
  runtime.onState = receive;
  const send = (origin: string, sender: Window) => window.dispatchEvent(new MessageEvent("message", {
    origin, source: sender, data: { type: "cactus-rehearsal", payload: "demo" },
  }));
  send("https://example.org", source);
  send("http://tauri.localhost", window);
  expect(receive).not.toHaveBeenCalled();
  send("http://tauri.localhost", source);
  expect(receive).toHaveBeenCalledExactlyOnceWith("demo");
});
