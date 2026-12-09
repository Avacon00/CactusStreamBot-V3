import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TxResult } from "@cactus/contracts";
import { useSoundsStore } from "./useSoundsStore";

const { execute, runTransaction } = vi.hoisted(() => ({
  execute: vi.fn(),
  runTransaction: vi.fn<typeof import("@/services/database/client").runTransaction>(),
}));

vi.mock("@/services/database/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/database/client")>();
  return { ...actual, getDb: async () => ({ execute }), runTransaction };
});

const draft = { name: "Clap", path: "/media/clap.mp3", volume: 0.8, enabled: true, category: "Effects" };
const reward = { rewardId: "reward-1", rewardTitle: "Applause", enabled: true, showAlert: false, cost: 500 };

beforeEach(() => {
  useSoundsStore.setState(useSoundsStore.getInitialState());
  execute.mockReset().mockResolvedValue({ rowsAffected: 1 });
  runTransaction.mockReset();
});

describe("createSound with a reward", () => {
  it("submits both inserts in one transaction and publishes both records after commit", async () => {
    let commit!: (results: TxResult[]) => void;
    runTransaction.mockReturnValue(new Promise((resolve) => {
      commit = resolve;
    }));

    const saved = useSoundsStore.getState().createSound(draft, reward);

    expect(useSoundsStore.getState().items).toEqual([]);
    expect(useSoundsStore.getState().rewardMappings).toEqual([]);
    expect(runTransaction).toHaveBeenCalledTimes(1);
    commit([{ rowsAffected: 1, lastInsertId: 1 }, { rowsAffected: 1, lastInsertId: 1 }]);
    expect(await saved).toBe(true);

    const { items, rewardMappings } = useSoundsStore.getState();
    expect(items).toEqual([expect.objectContaining(draft)]);
    const [sound] = items;
    const [mapping] = rewardMappings;
    expect(rewardMappings).toEqual([
      expect.objectContaining({ ...reward, kind: "sound", soundId: sound?.id }),
    ]);
    expect(runTransaction).toHaveBeenCalledWith([
      expect.objectContaining({
        sql: expect.stringContaining("INSERT INTO sounds"),
        binds: expect.arrayContaining([sound?.id, draft.path, draft.category]),
      }),
      expect.objectContaining({
        sql: expect.stringContaining("INSERT INTO reward_mappings"),
        binds: expect.arrayContaining([mapping?.id, sound?.id, reward.rewardId, 0, reward.cost]),
      }),
    ]);
    expect(execute).not.toHaveBeenCalled();
  });

  it("keeps both collections intact when the transaction rejects a duplicate reward", async () => {
    const existingSound = { ...draft, id: "existing-sound", createdAtMs: 1 };
    const existingMapping = { ...reward, id: "existing-mapping", kind: "tts" as const, createdAtMs: 1 };
    useSoundsStore.setState({ items: [existingSound], rewardMappings: [existingMapping] });
    runTransaction.mockRejectedValue(new Error("duplicate reward"));

    expect(await useSoundsStore.getState().createSound(draft, reward)).toBe(false);

    const { items, rewardMappings, saveError } = useSoundsStore.getState();
    expect(items).toEqual([existingSound]);
    expect(rewardMappings).toEqual([existingMapping]);
    expect(saveError).toBe("duplicate reward");
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("ensureDurations", () => {
  it("trägt gemessene Dauern nach und lässt unmessbare Sounds unverändert", async () => {
    vi.resetModules();
    const probe = vi.fn(async (path: string) => (path.endsWith("a.mp3") ? 4200 : null));
    const update = vi.fn(async (sound: unknown) => sound);
    vi.doMock("@/services/soundboard", () => ({ soundboardService: { probeDurationMs: probe } }));
    vi.doMock("@/services/database/repositories/sounds", () => ({ soundsRepo: { update, list: vi.fn() } }));
    vi.doMock("@/services/database/repositories/rewards", () => ({ rewardsRepo: {} }));
    const { useSoundsStore } = await import("./useSoundsStore");
    useSoundsStore.setState({
      items: [
        { id: "a", name: "A", path: "/m/a.mp3", volume: 1, enabled: true, createdAtMs: 1 },
        { id: "b", name: "B", path: "/m/b.mp3", volume: 1, enabled: true, createdAtMs: 1 },
        { id: "c", name: "C", path: "/m/c.mp3", volume: 1, enabled: true, createdAtMs: 1, durationMs: 1000 },
      ],
    });
    await useSoundsStore.getState().ensureDurations();
    expect(probe).toHaveBeenCalledTimes(2); // c hat schon eine Dauer
    expect(update).toHaveBeenCalledTimes(1);
    expect(useSoundsStore.getState().items.find((s) => s.id === "a")?.durationMs).toBe(4200);
    expect(useSoundsStore.getState().items.find((s) => s.id === "b")?.durationMs).toBeUndefined();
    await useSoundsStore.getState().ensureDurations();
    expect(probe).toHaveBeenCalledTimes(2); // nicht erneut messen
  });
});
