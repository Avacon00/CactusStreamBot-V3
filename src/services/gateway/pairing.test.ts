// @vitest-environment jsdom
/**
 * findTokenForRoute (§15): exaktes Pairing zuerst, Remote-Fallback nur, wenn der
 * Remote-Token die Schreib-Capabilities der Zielroute überhaupt abdeckt.
 *
 * HINTERGRUND (Befund 11.11.): Der Gateway-Server verlangt seit der
 * Capability-Trennung ALLE Schreib-Capabilities der Zielmatrix. Das
 * Remote-Pairing hat nur read-state+control — fiel der Fallback trotzdem auf
 * Remote zurück, scheiterte jeder OBS-TTS-Publish mit HTTP 403 statt ehrlich
 * „Route erst paaren" zu melden.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { findTokenForRoute, isStalePairing } from "@/services/gateway";

const PAIRINGS_KEY = "cactus.overlay.pairings.v3";

interface StoredPairing {
  overlayId: string;
  route: string;
  token: string;
  url: string;
}

function storePairings(entries: StoredPairing[]): void {
  localStorage.setItem(PAIRINGS_KEY, JSON.stringify(entries));
}

function pairing(route: string, token: string): StoredPairing {
  return { overlayId: `ov-${route}`, route, token, url: `http://127.0.0.1:18455/overlay/${route}` };
}

describe("findTokenForRoute (§15)", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("ohne Pairings gar nichts", () => {
    expect(findTokenForRoute("alerts")).toBeNull();
    expect(findTokenForRoute("audio")).toBeNull();
    expect(findTokenForRoute("remote")).toBeNull();
  });

  it("exaktes Routen-Pairing gewinnt vor dem Remote-Token", () => {
    storePairings([pairing("alerts", "t-exact"), pairing("remote", "t-remote")]);
    expect(findTokenForRoute("alerts")).toBe("t-exact");
  });

  it("Standardrouten dürfen auf den Remote-Token zurückfallen", () => {
    storePairings([pairing("remote", "t-remote")]);
    // Matrix dieser Routen = {read-state, control} → Remote deckt das
    expect(findTokenForRoute("song-queue")).toBe("t-remote");
    expect(findTokenForRoute("alerts")).toBe("t-remote");
    expect(findTokenForRoute("fusion-chat")).toBe("t-remote");
    // die Remote-Seite selbst nutzt ihren eigenen Token
    expect(findTokenForRoute("remote")).toBe("t-remote");
  });

  it("audio und audio-visualizer fallen NICHT auf Remote zurück", () => {
    storePairings([pairing("remote", "t-remote")]);
    // audio = {read-state, control, audio}, audio-visualizer = {read-state, audio}
    // — beides enthält "audio", das der Remote-Token nicht hat.
    expect(findTokenForRoute("audio")).toBeNull();
    expect(findTokenForRoute("audio-visualizer")).toBeNull();
  });

  it("mit exaktem Pairing funktionieren beide Audio-Routen", () => {
    storePairings([pairing("audio", "t-audio"), pairing("audio-visualizer", "t-vis")]);
    expect(findTokenForRoute("audio")).toBe("t-audio");
    expect(findTokenForRoute("audio-visualizer")).toBe("t-vis");
  });

  it("Token mit leerem String zählt nicht als Pairing", () => {
    storePairings([pairing("alerts", ""), pairing("remote", "t-remote")]);
    expect(findTokenForRoute("alerts")).toBe("t-remote");
  });

  it("unlesbarer oder fremder Speicher zählt als kein Pairing", () => {
    localStorage.setItem(PAIRINGS_KEY, "kein json");
    expect(findTokenForRoute("alerts")).toBeNull();
    localStorage.setItem(PAIRINGS_KEY, JSON.stringify({ nicht: "ein array" }));
    expect(findTokenForRoute("alerts")).toBeNull();
  });

  it("stream-info darf per Remote-Token beschrieben werden (Publisher speist sie)", () => {
    storePairings([pairing("remote", "t-remote")]);
    // Matrix {read-state, control} seit 11.11. — ohne control bliebe das
    // Stream-Info-Overlay dauerhaft leer, obwohl ein Publisher existiert.
    expect(findTokenForRoute("stream-info")).toBe("t-remote");
  });
});

it("markiert alte Gateway-Instanzen und gewechselte Ports als veraltet", () => {
  const baseUrl = "http://127.0.0.1:18455";
  const pair = { overlayId: "audio-1", route: "audio", token: "tok", url: baseUrl + "/overlay/audio?token=tok", instanceId: "old" } as const;
  expect(isStalePairing(pair, { running: true, baseUrl, instanceId: "old" })).toBe(false);
  expect(isStalePairing(pair, { running: true, baseUrl, instanceId: "new" })).toBe(true);
  expect(isStalePairing(pair, { running: true, baseUrl: "http://127.0.0.1:18456", instanceId: "old" })).toBe(true);
});

/**
 * Darstellungs-Optionen (§3.1) ändern nichts an der Gültigkeit des Tokens.
 * Vor dem Parameter-System verglich isStalePairing die URL zeichengenau mit
 * der nackten Token-URL — jede gültige URL mit ?theme= wäre damit als
 * abgelaufen gegolten und die UI hätte Kopieren/Öffnen gesperrt.
 */
describe("isStalePairing und Darstellungs-Optionen (§3.1)", () => {
  const baseUrl = "http://127.0.0.1:18455";
  const info = { running: true, baseUrl, instanceId: "inst" } as const;
  const withUrl = (url: string) =>
    ({ overlayId: "ov-alerts", route: "alerts", token: "tok", url, instanceId: "inst" }) as const;

  it("eine URL mit Theme/Skalierung ist NICHT veraltet", () => {
    expect(isStalePairing(withUrl(`${baseUrl}/overlay/alerts?token=tok&theme=cactus-soft&scale=1.5`), info)).toBe(false);
  });

  it("Reihenfolge der Query-Parameter spielt keine Rolle", () => {
    expect(isStalePairing(withUrl(`${baseUrl}/overlay/alerts?scale=1.5&token=tok&theme=cactus-retro`), info)).toBe(false);
  });

  it("fremder oder fehlender Token bleibt veraltet — Optionen heilen das nicht", () => {
    expect(isStalePairing(withUrl(`${baseUrl}/overlay/alerts?token=anders&theme=cactus-soft`), info)).toBe(true);
    expect(isStalePairing(withUrl(`${baseUrl}/overlay/alerts?theme=cactus-soft`), info)).toBe(true);
  });

  it("falscher Pfad bleibt veraltet (remote ist keine Overlay-Route)", () => {
    expect(isStalePairing(withUrl(`${baseUrl}/remote?token=tok`), info)).toBe(true);
    expect(isStalePairing(withUrl(`${baseUrl}/overlay/community?token=tok`), info)).toBe(true);
  });

  it("unlesbare URL ist kein brauchbares Pairing", () => {
    expect(isStalePairing(withUrl("kein url"), info)).toBe(true);
  });
});

it("hält Musik-URLs mit localhost und alte mit 127.0.0.1 für gültig", () => {
  const baseUrl = "http://127.0.0.1:18455";
  const info = { running: true, baseUrl, instanceId: "inst" } as const;
  for (const host of ["localhost", "127.0.0.1"]) {
    const url = `http://${host}:18455/overlay/music?token=tok`;
    expect(isStalePairing({ overlayId: "m", route: "music", token: "tok", url, instanceId: "inst" }, info)).toBe(false);
  }
  const moved = "http://localhost:18456/overlay/music?token=tok";
  expect(isStalePairing({ overlayId: "m", route: "music", token: "tok", url: moved, instanceId: "inst" }, info)).toBe(true);
});
