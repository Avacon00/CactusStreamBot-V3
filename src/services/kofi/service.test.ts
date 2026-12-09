/**
 * kofiService (§16/§4.9, Klasse-E-Verdrahtung 13.11.): getConfig/saveConfig
 * sind der einzige Persistenzpfad der KofiCard, publishEvent speist die
 * Overlay-Route "kofi". Gesichert wird:
 * - saveConfig validiert VOR dem Schreiben (keine Müll-URL in den Settings),
 *   trimmt und reicht Beträge/Felder UNVERÄNDERT durch (Projektregel §07).
 * - publishEvent publiziert genau einmal auf "kofi" und wirft bei Gateway-
 *   Fehlern weiter — kein Scheinerfolg (§06).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsValue } from "@cactus/contracts";

const { settingsRepo, publish } = vi.hoisted(() => ({
  settingsRepo: { getAll: vi.fn(), setMany: vi.fn() },
  publish: vi.fn(),
}));

vi.mock("@/services/database", () => ({ settingsRepo }));
vi.mock("@/services/gateway", () => ({ gatewayService: { publish } }));

import { kofiService } from "./index";

afterEach(() => {
  vi.clearAllMocks();
});

describe("kofiService.getConfig", () => {
  it("liest enabled/overlayUrl aus den Settings; fehlende Werte sind ehrlich leer", async () => {
    settingsRepo.getAll.mockResolvedValue({
      "kofi.enabled": true,
      "kofi.overlayUrl": "https://ko-fi.com/overlay/abc",
    } satisfies Record<string, SettingsValue>);
    await expect(kofiService.getConfig()).resolves.toEqual({
      enabled: true,
      overlayUrl: "https://ko-fi.com/overlay/abc",
    });

    settingsRepo.getAll.mockResolvedValue({});
    await expect(kofiService.getConfig()).resolves.toEqual({ enabled: false, overlayUrl: "" });
  });

  it("nicht-boolesche enabled-Werte zählen nicht als aktiviert", async () => {
    settingsRepo.getAll.mockResolvedValue({ "kofi.enabled": "true" });
    await expect(kofiService.getConfig()).resolves.toMatchObject({ enabled: false });
  });
});

describe("kofiService.saveConfig", () => {
  it("schreibt getrimmte Werte atomar über setMany", async () => {
    settingsRepo.setMany.mockResolvedValue(undefined);
    await kofiService.saveConfig({ enabled: true, overlayUrl: "  https://ko-fi.com/overlay/abc  " });
    expect(settingsRepo.setMany).toHaveBeenCalledExactlyOnceWith([
      ["kofi.enabled", true],
      ["kofi.overlayUrl", "https://ko-fi.com/overlay/abc"],
    ]);
  });

  it("lehnt ungültige URLs VOR dem Persistieren ab — nichts wird geschrieben", async () => {
    await expect(
      kofiService.saveConfig({ enabled: true, overlayUrl: "http://ko-fi.com/x" }),
    ).rejects.toThrow(/invalid/);
    expect(settingsRepo.setMany).not.toHaveBeenCalled();
  });

  it("leere URL bleibt erlaubt („nicht gesetzt“)", async () => {
    settingsRepo.setMany.mockResolvedValue(undefined);
    await kofiService.saveConfig({ enabled: false, overlayUrl: "   " });
    expect(settingsRepo.setMany).toHaveBeenCalledExactlyOnceWith([
      ["kofi.enabled", false],
      ["kofi.overlayUrl", ""],
    ]);
  });
});

describe("kofiService.publishEvent", () => {
  it("publiziert genau einmal auf Route kofi — Betrag unverändert, keine Währung erfinden", async () => {
    publish.mockResolvedValue(undefined);
    // amount als String MIT Währungszeichen der Quelle: darf weder geparst,
    // noch formatiert, noch ergänzt werden (Projektregel).
    await kofiService.publishEvent({
      type: "donation",
      from: "Mäzen",
      amount: "US$ 3.50",
      text: "Danke!",
    });
    expect(publish).toHaveBeenCalledExactlyOnceWith("kofi", {
      type: "donation",
      from: "Mäzen",
      amount: "US$ 3.50",
      text: "Danke!",
    });
  });

  it("lässt nicht gesetzte Felder weg statt undefined zu senden", async () => {
    publish.mockResolvedValue(undefined);
    await kofiService.publishEvent({ type: "test", text: "nur Text" });
    expect(publish).toHaveBeenCalledExactlyOnceWith("kofi", { type: "test", text: "nur Text" });
    const payload = publish.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual(["type", "text"]);
  });

  it("reicht Gateway-Fehler weiter (kein Scheinerfolg bei fehlendem Pairing)", async () => {
    publish.mockRejectedValue(new Error('no pairing for overlay route "kofi"'));
    await expect(kofiService.publishEvent({ type: "test" })).rejects.toThrow(/no pairing/);
  });
});
