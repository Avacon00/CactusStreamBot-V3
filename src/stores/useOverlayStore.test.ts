// @vitest-environment jsdom
/**
 * `unpair` im Overlay-Store (§05/3, §06/§08) — der Knopf war vorher ein reiner
 * localStorage-Filter: der Token blieb im Gateway gültig, die App behauptete
 * also, etwas entpaart zu haben. Gesichert ist deshalb die REIHENFOLGE und die
 * Unterscheidung der drei Ausgänge:
 *
 * 1. erst `gateway_unpair` nach Rust, der Local-Eintrag fällt ERST nach der
 *    Bestätigung (während des laufenden Aufrufs muss er noch stehen),
 * 2. ein echter Fehler lässt Eintrag + `saveError` stehen — die Aktion bleibt
 *    sichtbar und wiederholbar (§08),
 * 3. meldet Rust „not-paired“ (Neustart leert die In-Memory-Token-Map,
 *    overlay_gateway/mod.rs), ist der Eintrag nachweislich veraltet: er fällt,
 *    aber als EIGENER Ausgang — nie als „entpaart“ ausgewiesen (§06).
 *
 * `gatewayService` und `services/ipc` laufen ECHT, nur `invoke` ist
 * untergeschoben — die Fehlermarke muss tatsächlich durch `errorHasMarker`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayPairing } from "@cactus/contracts";
import { REMOTE_ROUTE } from "@cactus/contracts";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { useOverlayStore, type StoredPairing } from "./useOverlayStore";

const PAIRINGS_KEY = "cactus.overlay.pairings.v3";

function pairing(route: string, overlayId = `ov-${route}`): StoredPairing {
  const token = `tok-${overlayId}`;
  const base: OverlayPairing = {
    overlayId,
    route: route === REMOTE_ROUTE ? REMOTE_ROUTE : (route as OverlayPairing["route"]),
    token,
    url: `http://127.0.0.1:18455/overlay/${route}?token=${token}`,
  };
  return { ...base, storedAtMs: 1 };
}

/** Store UND localStorage setzen — beides ist Pairing-Quelle der UI. */
function seed(...entries: StoredPairing[]): void {
  useOverlayStore.setState({ pairings: entries, saveError: null, error: null });
  localStorage.setItem(PAIRINGS_KEY, JSON.stringify(entries));
}

function storedIds(): string[] {
  const raw = localStorage.getItem(PAIRINGS_KEY);
  const parsed: unknown = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((p): p is StoredPairing => typeof p === "object" && p !== null)
    .map((p) => p.overlayId);
}

/** IpcError-Rejection, wie sie Rust liefert (services/ipc baut daraus IpcCallError). */
function rejectIpc(kind: string, message: string, retryable = false): void {
  invokeMock.mockRejectedValueOnce({ kind, message, retryable });
}

beforeEach(() => {
  localStorage.clear();
  invokeMock.mockReset();
  seed(pairing("alerts"));
});

describe("useOverlayStore.unpair — Server zuerst, lokal erst nach Bestätigung", () => {
  it("ruft gateway_unpair mit dem overlayId auf und lässt den Eintrag bis zur Antwort stehen", async () => {
    let settle!: (value: unknown) => void;
    invokeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );

    const pending = useOverlayStore.getState().unpair("ov-alerts");
    expect(invokeMock).toHaveBeenCalledWith("gateway_unpair", { overlayId: "ov-alerts" });
    expect(storedIds()).toEqual(["ov-alerts"]);
    expect(useOverlayStore.getState().pairings.map((p) => p.overlayId)).toEqual(["ov-alerts"]);

    settle({ overlayId: "ov-alerts", route: "alerts", removedTokens: 1 });
    await expect(pending).resolves.toEqual({ status: "unpaired", removedTokens: 1 });

    expect(storedIds()).toEqual([]);
    expect(useOverlayStore.getState().pairings).toEqual([]);
    expect(useOverlayStore.getState().saveError).toBeNull();
  });

  it("entfernt nur das entpaarte Overlay, die anderen bleiben in Store und localStorage", async () => {
    seed(pairing("alerts"), pairing("song-queue"), pairing(REMOTE_ROUTE, "ov-remote"));
    invokeMock.mockResolvedValueOnce({
      overlayId: "ov-alerts",
      route: "alerts",
      removedTokens: 1,
    });

    await expect(useOverlayStore.getState().unpair("ov-alerts")).resolves.toEqual({
      status: "unpaired",
      removedTokens: 1,
    });
    expect(storedIds()).toEqual(["ov-song-queue", "ov-remote"]);
    expect(useOverlayStore.getState().pairings.map((p) => p.overlayId)).toEqual([
      "ov-song-queue",
      "ov-remote",
    ]);
  });

  it("lässt bei einem echten Fehler Eintrag und saveError stehen (§08)", async () => {
    rejectIpc("io", "gateway unreachable");

    const outcome = await useOverlayStore.getState().unpair("ov-alerts");
    expect(outcome).toEqual({ status: "failed", error: "gateway unreachable" });
    expect(storedIds()).toEqual(["ov-alerts"]);
    expect(useOverlayStore.getState().pairings).toHaveLength(1);
    expect(useOverlayStore.getState().saveError).toBe("gateway unreachable");
  });

  it("ist nach einem Fehler wiederholbar und dann erfolgreich", async () => {
    rejectIpc("unknown", "IPC command not found");
    await expect(useOverlayStore.getState().unpair("ov-alerts")).resolves.toMatchObject({
      status: "failed",
    });
    expect(storedIds()).toEqual(["ov-alerts"]);

    invokeMock.mockResolvedValueOnce({
      overlayId: "ov-alerts",
      route: "alerts",
      removedTokens: 1,
    });
    await expect(useOverlayStore.getState().unpair("ov-alerts")).resolves.toEqual({
      status: "unpaired",
      removedTokens: 1,
    });
    expect(storedIds()).toEqual([]);
    expect(useOverlayStore.getState().saveError).toBeNull();
  });

  it("meldet die Marke not-paired als eigenen Ausgang und entfernt den veralteten Eintrag", async () => {
    // Nach einem App-Neustart ist die Token-Map leer (overlay_gateway/mod.rs) —
    // der lokal gespeicherte Token ist nachweislich wirkungslos. Der Eintrag
    // fällt, aber die UI bekommt NICHT „unpaired“ (§06: kein als Erfolg
    // ausgegebener No-op).
    rejectIpc("not-found", "not-paired: no active token for overlay ov-alerts");

    await expect(useOverlayStore.getState().unpair("ov-alerts")).resolves.toEqual({
      status: "staleRemoved",
    });
    expect(storedIds()).toEqual([]);
    expect(useOverlayStore.getState().pairings).toEqual([]);
    expect(useOverlayStore.getState().saveError).toBeNull();
  });

  it("behandelt eine Validierungs-Absage nicht als not-paired", async () => {
    rejectIpc("validation", "invalid-overlay-id: must not be empty");
    await expect(useOverlayStore.getState().unpair("ov-alerts")).resolves.toMatchObject({
      status: "failed",
    });
    expect(storedIds()).toEqual(["ov-alerts"]);
  });
});

it("stellt eine früher gespeicherte Musik-URL beim Laden auf localhost um, ohne neu zu koppeln", async () => {
  localStorage.setItem(PAIRINGS_KEY, JSON.stringify([pairing("music"), pairing("alerts")]));
  vi.resetModules();
  const fresh = await import("./useOverlayStore");
  const urls = fresh.useOverlayStore.getState().pairings.map((p) => p.url);
  expect(urls).toEqual([
    "http://localhost:18455/overlay/music?token=tok-ov-music",
    "http://127.0.0.1:18455/overlay/alerts?token=tok-ov-alerts",
  ]);
  expect(invokeMock).not.toHaveBeenCalledWith("gateway_pair", expect.anything());
});
