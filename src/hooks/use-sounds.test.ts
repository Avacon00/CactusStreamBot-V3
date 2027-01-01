/**
 * Belohnungs-Sounds (§13/§16, Hooks-Schicht): eine Redemption mit Mapping
 * `kind: "sound"` spielt über denselben Eingang wie die Soundboard-Seite —
 * `soundboardService.play`. Das ist die Stelle, an der der Ausgabeweg sitzt
 * (OBS-Quelle oder Webview, siehe services/soundboard/stream-output.ts);
 * ein zweiter, nur lokaler Wiedergabepfad hier wäre der alte Befund.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RedemptionEvent, RewardMapping, Sound } from "@cactus/contracts";

const { play, items } = vi.hoisted(() => ({
  play: vi.fn<(sound: Sound, onPlaying?: () => void) => Promise<void>>(async () => undefined),
  items: { current: [] as Sound[] },
}));

vi.mock("@/services/soundboard", () => ({ soundboardService: { play } }));
vi.mock("@/stores/useSoundsStore", () => ({ useSoundsStore: { getState: () => ({ items: items.current }) } }));

import { runSoundForRedemption } from "./use-sounds";

const SOUND: Sound = {
  id: "s-1", name: "Bruh", path: "/media/bruh.mp3", volume: 0.7, enabled: true, category: "", createdAtMs: 1,
};
const MAPPING: RewardMapping = {
  id: "m-1", rewardId: "r-1", rewardTitle: "Bruh-Moment", kind: "sound",
  soundId: "s-1", enabled: true, createdAtMs: 1,
};
const REDEMPTION: RedemptionEvent = {
  eventId: "e-1", subscriptionType: "channel.channel_points_custom_reward_redemption.add",
  atMs: 1, id: "red-1", userId: "u-1", userName: "cactusfan", rewardId: "r-1",
  rewardTitle: "Bruh-Moment", status: "fulfilled",
};

beforeEach(() => {
  play.mockClear();
  items.current = [SOUND];
});

describe("runSoundForRedemption", () => {
  it("spielt den zugeordneten Sound über soundboardService.play", () => {
    runSoundForRedemption(REDEMPTION, [MAPPING]);
    expect(play).toHaveBeenCalledExactlyOnceWith(SOUND);
  });

  it("Mapping aus, Sound weg oder kind tts → still, ohne Fehler", () => {
    runSoundForRedemption(REDEMPTION, [{ ...MAPPING, enabled: false }]);
    runSoundForRedemption(REDEMPTION, [{ ...MAPPING, kind: "tts" }]);
    runSoundForRedemption(REDEMPTION, [{ ...MAPPING, soundId: "unbekannt" }]);
    items.current = [{ ...SOUND, enabled: false }];
    runSoundForRedemption(REDEMPTION, [MAPPING]); // im Soundboard deaktiviert
    expect(play).not.toHaveBeenCalled();
  });

  it("Abspielfehler bleibt ein Warnprotokoll, wirft nicht in den Event-Pfad", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    play.mockRejectedValueOnce(new Error("sound file not readable"));
    runSoundForRedemption(REDEMPTION, [MAPPING]);
    await Promise.resolve();
    await Promise.resolve();
    expect(warn).toHaveBeenCalledWith(
      "%s",
      expect.stringContaining("[sounds]"),
      expect.stringContaining("sound file not readable"),
    );
    warn.mockRestore();
  });
});
