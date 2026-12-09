import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ALERT_TYPE_CONFIG } from "@cactus/contracts";

const { publish, getAll } = vi.hoisted(() => ({
  publish: vi.fn(async (_route: string, _data: unknown) => undefined),
  getAll: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
}));
vi.mock("@/services/gateway", () => ({ gatewayService: { publish } }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll } }));
vi.mock("@/services/songrequests", () => ({ songrequestsService: {} }));

import { buildAlertEntry, controlAlertQueue, isAlertQueuePaused, publishAlertNow, resetAlertFeedForTests, sendTestAlert } from "./use-overlays";

const SOUND = "/data/media/0f8fad5b-d9cb-469f-a165-70867728950e.mp3";
const IMAGE = "/data/media/1f8fad5b-d9cb-469f-a165-70867728950e.gif";
const VIDEO = "/data/media/2f8fad5b-d9cb-469f-a165-70867728950e.webm";

beforeEach(() => {
  publish.mockClear();
  getAll.mockResolvedValue({});
  resetAlertFeedForTests();
});

describe("Alert-Feed", () => {
  it("baut Eintrag mit Vorlage, Sound, Bild und Standzeit der Art", () => {
    const entry = buildAlertEntry(
      { kind: "resub", title: "Resub", message: "Kaktus — 7 Monate", values: { user: "Kaktus", months: 7 } },
      { ...DEFAULT_ALERT_TYPE_CONFIG, template: "{user}: {months} Monate!", soundPath: SOUND, volume: 40, imagePath: IMAGE, durationMs: 5000 },
      "id-1",
      1000,
    );
    expect(entry).toEqual({
      id: "id-1",
      kind: "resub",
      title: "Resub",
      message: "Kaktus: 7 Monate!",
      atMs: 1000,
      durationMs: 5000,
      soundFile: "0f8fad5b-d9cb-469f-a165-70867728950e.mp3",
      volume: 40,
      imageFile: "1f8fad5b-d9cb-469f-a165-70867728950e.gif",
    });
  });

  it("trägt die Akzentfarbe der Art in den Eintrag, ohne Farbe bleibt das Feld weg", () => {
    const input = { kind: "raid" as const, title: "Raid", message: "m" };
    expect(buildAlertEntry(input, { ...DEFAULT_ALERT_TYPE_CONFIG, accent: "lila" }, "a", 1)?.accent).toBe("lila");
    expect(buildAlertEntry(input, DEFAULT_ALERT_TYPE_CONFIG, "a", 1)).not.toHaveProperty("accent");
  });

  it("abgeschaltete Art erzeugt keinen Alert – der Test-Button trotzdem", () => {
    const off = { ...DEFAULT_ALERT_TYPE_CONFIG, enabled: false };
    expect(buildAlertEntry({ kind: "follow", title: "F", message: "m" }, off, "a", 1)).toBeNull();
    expect(buildAlertEntry({ kind: "follow", title: "F", message: "m", test: true }, off, "a", 1)).not.toBeNull();
  });

  it("rendert den eigenen Reward-Text aus den Einlösedaten", () => {
    const entry = buildAlertEntry(
      {
        kind: "redemption",
        title: "Feuerwerk",
        message: "Standardtext",
        values: { user: "Kaktus", reward: "Feuerwerk" },
        presentation: { alertText: "{user} hat {reward} eingelöst. {constructor}" },
      },
      { ...DEFAULT_ALERT_TYPE_CONFIG, template: "Globale Vorlage" },
      "reward",
      1,
    );
    expect(entry?.message).toBe("Kaktus hat Feuerwerk eingelöst. ");
  });

  it.each([
    { enabled: false, showAlert: true },
    { enabled: true, showAlert: false },
  ])("publiziert ein reines WebM bei ausgeschalteter Alert-Karte (%o)", async ({ enabled, showAlert }) => {
    getAll.mockResolvedValue({
      "alerts.types": { redemption: { enabled, soundPath: SOUND, imagePath: IMAGE, volume: 35 } },
    });
    await publishAlertNow("redemption", "Feuerwerk", "Kaktus", undefined, false, { showAlert, videoPath: VIDEO });
    expect(publish).toHaveBeenCalledWith("alerts", {
      alerts: [{
        id: expect.any(String),
        kind: "redemption",
        title: "",
        message: "",
        atMs: expect.any(Number),
        durationMs: 8000,
        videoFile: "2f8fad5b-d9cb-469f-a165-70867728950e.webm",
        videoOnly: true,
        volume: 35,
      }],
      paused: false,
      clearBeforeMs: 0,
      skipTick: 0,
    });
  });

  it("unterdrückt die Karte ohne abspielbares WebM", async () => {
    await publishAlertNow("redemption", "Feuerwerk", "Kaktus", undefined, false, { showAlert: false });
    await publishAlertNow("redemption", "Feuerwerk", "Kaktus", undefined, false, { showAlert: false, videoPath: IMAGE });
    expect(publish).not.toHaveBeenCalled();
  });

  it("veröffentlicht Video, Kartentext und Bild gemeinsam ohne zweite Tonspur", () => {
    const entry = buildAlertEntry(
      { kind: "redemption", title: "Feuerwerk", message: "Kaktus", presentation: { videoPath: VIDEO } },
      { ...DEFAULT_ALERT_TYPE_CONFIG, soundPath: SOUND, imagePath: IMAGE },
      "reward",
      1,
    );
    expect(entry).toMatchObject({
      title: "Feuerwerk",
      message: "Kaktus",
      videoFile: "2f8fad5b-d9cb-469f-a165-70867728950e.webm",
      imageFile: "1f8fad5b-d9cb-469f-a165-70867728950e.gif",
    });
    expect(entry?.soundFile).toBeUndefined();
    expect(entry?.videoOnly).toBeUndefined();
  });

  it("publiziert einen wachsenden Feed statt den vorigen Alert zu überschreiben", async () => {
    await publishAlertNow("follow", "Neuer Follow", "A");
    await publishAlertNow("follow", "Neuer Follow", "B");
    const last = publish.mock.calls.at(-1)!;
    expect(last[0]).toBe("alerts");
    const feed = (last[1] as { alerts: Array<{ message: string; id: string }> }).alerts;
    expect(feed.map((a) => a.message)).toEqual(["A", "B"]);
    expect(new Set(feed.map((a) => a.id)).size).toBe(2);
  });

  it("der Feed bleibt auf 20 Einträge begrenzt", async () => {
    for (let i = 0; i < 25; i += 1) await publishAlertNow("follow", "F", String(i));
    const feed = (publish.mock.calls.at(-1)![1] as { alerts: unknown[] }).alerts;
    expect(feed).toHaveLength(20);
  });

  it("nutzt die gespeicherten Einstellungen der Art", async () => {
    getAll.mockResolvedValue({ "alerts.types": { raid: { enabled: false } } });
    await publishAlertNow("raid", "Raid", "x");
    expect(publish).not.toHaveBeenCalled();
    await sendTestAlert("raid", "Raid", "Test-Alert");
    expect(publish).toHaveBeenCalledTimes(1);
  });
});

describe("Video je Alert-Art", () => {
  const base = { ...DEFAULT_ALERT_TYPE_CONFIG, videoPath: VIDEO };
  const input = { kind: "follow" as const, title: "Neuer Follow", message: "Anna" };

  it("spielt das Video der Art zusammen mit der Karte", () => {
    const entry = buildAlertEntry(input, base, "id", 1);
    expect(entry).toMatchObject({ title: "Neuer Follow", videoFile: "2f8fad5b-d9cb-469f-a165-70867728950e.webm" });
    expect(entry?.videoOnly).toBeUndefined();
  });

  it("zeigt mit „Nur Datei“ keine Karte und keinen Text", () => {
    const entry = buildAlertEntry(input, { ...base, layout: "media-only" }, "id", 1);
    expect(entry).toMatchObject({
      title: "", message: "", layout: "media-only", videoOnly: true, videoFile: "2f8fad5b-d9cb-469f-a165-70867728950e.webm",
    });
  });

  it("zeigt ohne eigene Datei trotz „Nur Datei“ die normale Karte", () => {
    const entry = buildAlertEntry(input, { ...DEFAULT_ALERT_TYPE_CONFIG, layout: "media-only" }, "id", 1);
    expect(entry).toMatchObject({ title: "Neuer Follow", message: "Anna" });
    expect(entry?.videoFile).toBeUndefined();
    expect(entry).not.toHaveProperty("layout");
  });

  it("spielt bei ausgeschalteter Alert-Art auch das Video der Art nicht", () => {
    expect(buildAlertEntry(input, { ...base, enabled: false }, "id", 1)).toBeNull();
  });

  it("ignoriert Videos, die keine importierte WebM-Datei sind", () => {
    const entry = buildAlertEntry(input, { ...base, videoPath: "/etc/passwd.webm" }, "id", 1);
    expect(entry?.videoFile).toBeUndefined();
  });

  it("lässt das Video einer Belohnung Vorrang vor dem der Art", () => {
    const other = "/data/media/3f8fad5b-d9cb-469f-a165-70867728950e.webm";
    const entry = buildAlertEntry(
      { ...input, presentation: { videoPath: other } }, { ...base, layout: "media-only", soundPath: SOUND }, "id", 1,
    );
    expect(entry).toMatchObject({ videoFile: "3f8fad5b-d9cb-469f-a165-70867728950e.webm", title: "Neuer Follow" });
    expect(entry).not.toHaveProperty("layout");
    expect(entry).not.toHaveProperty("soundFile");
  });
});

describe("Alert-Warteschlange steuern", () => {
  const last = () => publish.mock.calls.at(-1)![1] as { paused: boolean; skipTick: number; clearBeforeMs: number; alerts: unknown[] };

  it("pausiert und setzt fort, ohne den Feed zu verändern", async () => {
    await publishAlertNow("follow", "F", "A");
    await controlAlertQueue("pause");
    expect(last()).toMatchObject({ paused: true, skipTick: 0, clearBeforeMs: 0 });
    expect(last().alerts).toHaveLength(1);
    expect(isAlertQueuePaused()).toBe(true);
    await controlAlertQueue("resume");
    expect(last().paused).toBe(false);
    expect(isAlertQueuePaused()).toBe(false);
  });

  it("zählt beim Überspringen den Zähler hoch", async () => {
    await controlAlertQueue("skip");
    await controlAlertQueue("skip");
    expect(last().skipTick).toBe(2);
  });

  it("leert den Feed und setzt die Grenze auf den Zeitpunkt", async () => {
    await publishAlertNow("follow", "F", "A");
    await controlAlertQueue("clear", 123456);
    expect(last()).toMatchObject({ clearBeforeMs: 123456, alerts: [] });
  });

  it("behält den alten Zustand, wenn das Senden fehlschlägt", async () => {
    publish.mockRejectedValueOnce(new Error("gateway down"));
    await expect(controlAlertQueue("pause")).rejects.toThrow("gateway down");
    expect(isAlertQueuePaused()).toBe(false);
  });
});

describe("Eigenes Design und Abo-Stufen", () => {
  const input = { kind: "sub" as const, title: "Neues Abo", message: "Anna (Stufe 1)" };

  it("„Datei + Text“ trägt Datei, Sound und Text ohne Karte", () => {
    const entry = buildAlertEntry(input, { ...DEFAULT_ALERT_TYPE_CONFIG, layout: "media-text", imagePath: IMAGE, soundPath: SOUND }, "a", 1);
    expect(entry).toMatchObject({
      layout: "media-text", title: "Neues Abo", message: "Anna (Stufe 1)",
      imageFile: "1f8fad5b-d9cb-469f-a165-70867728950e.gif", soundFile: "0f8fad5b-d9cb-469f-a165-70867728950e.mp3",
    });
    expect(entry).not.toHaveProperty("videoOnly");
  });

  it("ein gewählter Sound geht auch zusammen mit dem WebM der Art ans Overlay", () => {
    const entry = buildAlertEntry(input, { ...DEFAULT_ALERT_TYPE_CONFIG, layout: "media-only", videoPath: VIDEO, soundPath: SOUND }, "a", 1);
    expect(entry).toMatchObject({
      videoFile: "2f8fad5b-d9cb-469f-a165-70867728950e.webm", soundFile: "0f8fad5b-d9cb-469f-a165-70867728950e.mp3",
    });
  });

  const TIERED = {
    "alerts.types": {
      sub: {
        template: "Standard {tier}", imagePath: IMAGE,
        tiers: { "3000": { template: "Gold {tier}: {user}", soundPath: SOUND, imagePath: IMAGE, layout: "media-text", durationMs: 12000 } },
      },
    },
  };
  const lastEntry = () => (publish.mock.calls.at(-1)![1] as { alerts: Array<Record<string, unknown>> }).alerts.at(-1)!;

  it("nimmt die Einstellung der Stufe, sonst die der Art, und schreibt die Stufe als 1 bis 3", async () => {
    getAll.mockResolvedValue(TIERED);
    await publishAlertNow("sub", "Neues Abo", "x", { user: "Anna", tier: "3000" });
    expect(lastEntry()).toMatchObject({ message: "Gold 3: Anna", layout: "media-text", durationMs: 12000 });
    await publishAlertNow("sub", "Neues Abo", "x", { user: "Ben", tier: "2000" });
    expect(lastEntry()).toMatchObject({ message: "Standard 2", durationMs: 8000 });
    expect(lastEntry()).not.toHaveProperty("layout");
    await publishAlertNow("sub", "Neues Abo", "x", { user: "Cem", tier: "Prime" });
    expect(lastEntry()).toMatchObject({ message: "Standard 1" });
  });

  it("an/aus gilt je Art, auch für Stufen", async () => {
    getAll.mockResolvedValue({ "alerts.types": { sub: { enabled: false, tiers: { "3000": { template: "x" } } } } });
    await publishAlertNow("sub", "Neues Abo", "x", { tier: "3000" });
    expect(publish).not.toHaveBeenCalled();
  });

  it("Testen sendet genau den gewählten Reiter", async () => {
    getAll.mockResolvedValue(TIERED);
    await sendTestAlert("sub", "Abo", "Test", "3000");
    expect(lastEntry()).toMatchObject({ message: "Gold 3: CactusViewer", layout: "media-text" });
    await sendTestAlert("sub", "Abo", "Test");
    expect(lastEntry()).toMatchObject({ message: "Standard 1" });
  });
});
