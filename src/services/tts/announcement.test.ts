/**
 * Die fertige Ansage wird gegen den AKTUELLEN Regelsatz geprüft (Audit M12): Name, Satzzeichen und Länge zählen,
 * und erst danach geht Text an den Anbieter.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { settings, spoken, failRead, repo } = vi.hoisted(() => {
  const settings = new Map<string, unknown>();
  const failRead = { on: false };
  return {
    settings,
    failRead,
    /** Alles, was beim Anbieter ankommt. */
    spoken: [] as string[],
    repo: {
      getAll: async () => {
        if (failRead.on) throw new Error("database busy");
        return Object.fromEntries(settings);
      },
      setMany: async () => undefined,
    },
  };
});
vi.mock("@/services/database", () => ({
  settingsRepo: repo,
  getDb: async () => ({ execute: async () => undefined, select: async () => [] }),
  newId: () => crypto.randomUUID(),
}));
vi.mock("@/services/community/recap", () => ({ recordRecapEventSafely: async () => true }));
vi.mock("./routing", () => ({ playObsAudio: async () => undefined, playInWebview: vi.fn(), readAudioFlags: vi.fn() }));
vi.mock("./providers/system", () => ({
  systemAdapter: {
    id: "system",
    synthesizeAudio: async (text: string) => {
      spoken.push(text);
      return { blob: new Blob(), base64: "", mime: "audio/wav" };
    },
  },
}));

import { ttsService } from "./index";
import { ttsQueue } from "./queue";

const rules = (terms: string[]) => [{ id: "b", kind: "blacklist", enabled: true, action: "delete", params: { terms } }];
let user = 0;

/** Auftrag einreihen und bis zum Ende abwarten; liefert den Endzustand. */
async function speak(text: string, displayName = "Zuschauer", source: "bits" | "command" = "command") {
  user += 1;
  const job = ttsService.enqueue({ text, source, requestedBy: { userId: String(user), displayName } });
  if (job === null) return { state: "failed", error: ttsQueue.getSnapshot().jobs.at(-1)?.error };
  return vi.waitFor(() => {
    const current = ttsQueue.getSnapshot().jobs.find((item) => item.jobId === job.jobId)!;
    expect(["done", "failed", "aborted"]).toContain(current.state);
    return current;
  });
}

beforeEach(async () => {
  settings.clear();
  settings.set("tts.settings", { enabled: true, announceName: true, maxChars: 40 });
  settings.set("moderation.rules", rules(["verboten", "ganz schlimm"]));
  spoken.length = 0;
  failRead.on = false;
  await ttsService.loadSettings();
});

afterEach(() => vi.restoreAllMocks());

describe("fertige Ansage", () => {
  it("spricht eine erlaubte Nachricht mit Namen", async () => {
    expect((await speak("hallo zusammen")).state).toBe("done");
    expect(spoken).toEqual(["Zuschauer: hallo zusammen"]);
  });

  it.each(["verboten", "Verboten_nein ja verboten", "ein-verboten-name", "x ganz schlimm"])(
    "ein Sperrwort im Namen %j erreicht den Anbieter nicht",
    async (name) => {
      const job = await speak("völlig harmlos", name);
      expect(job).toMatchObject({ state: "failed", error: "blocked content" });
      expect(spoken).toEqual([]);
    },
  );

  it.each(["das ist verboten!", "(verboten)", "VERBOTEN, oder?", "so„verboten“so", "ganz schlimm."])(
    "ein Sperrwort neben Satzzeichen %j erreicht den Anbieter nicht",
    async (text) => {
      await speak(text);
      expect(spoken.join(" ").toLowerCase()).not.toMatch(/verboten|ganz schlimm/);
    },
  );

  it("lässt längere Wörter, die einen Begriff nur enthalten, stehen", async () => {
    await speak("unverbotenes spiel");
    expect(spoken).toEqual(["Zuschauer: unverbotenes spiel"]);
  });

  it("ein Cheer direkt nach einer Regeländerung nutzt schon den neuen Stand", async () => {
    settings.set("moderation.rules", rules(["neuwort"])); // gespeichert, TTS wurde nicht neu geladen
    await speak("hier steht neuwort drin", "Cheerer", "bits");
    expect(spoken).toEqual([]);
  });

  it("übernimmt mit der ersten Prüfung auch eine Lockerung der Regeln", async () => {
    settings.set("moderation.rules", rules([]));
    await speak("erster auftrag");
    spoken.length = 0;
    await speak("verboten ist vorbei");
    expect(spoken).toEqual(["Zuschauer: verboten ist vorbei"]);
  });

  it("zählt den Namen beim Längenlimit mit und lehnt ab statt zu kürzen", async () => {
    // "Zuschauer: " sind 11 Zeichen: 29 passen noch, 30 nicht mehr.
    expect((await speak("a".repeat(29))).state).toBe("done");
    const tooLong = await speak("a".repeat(30));
    expect(tooLong.state).toBe("failed");
    expect(tooLong.error).toMatch(/too long \(max 40 characters including the name\)/);
    expect(spoken).toEqual([`Zuschauer: ${"a".repeat(29)}`]);
  });

  it("spricht nichts, wenn der Regelsatz gerade nicht lesbar ist", async () => {
    failRead.on = true;
    const job = await speak("hallo");
    expect(job.state).toBe("failed");
    expect(spoken).toEqual([]);
  });
});
