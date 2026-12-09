/**
 * useSoundsStore (§4.4/§13/§16): Sounds + Kanalpunkte-Reward-Zuordnungen.
 * Chatrollen und Rewardzugang bleiben getrennte Wege — Zuordnungen werden hier
 * nur verwaltet, ausgelöst über den Soundboard-/Reward-Service.
 * §06: Lesefehler behalten alte Daten; Mutationen erst nach Persistenz übernehmen.
 */

import { create } from "zustand";
import type { RewardMapping, Sound } from "@cactus/contracts";
import { soundsRepo, type SoundRewardDraft } from "@/services/database/repositories/sounds";
import { rewardsRepo } from "@/services/database/repositories/rewards";
import { createGenerationGuard, runAsync, saveDraft } from "@/lib/async-action";
import { soundboardService } from "@/services/soundboard";

const listGuard = createGenerationGuard();
/** Sounds, deren Dauer in dieser Sitzung schon gemessen wurde (auch erfolglos): keine Dauerschleife über defekte Dateien. */
const durationTried = new Set<string>();

export interface SoundsState {
  items: Sound[];
  rewardMappings: RewardMapping[];
  loading: boolean;
  error: string | null;
  saveError: string | null;

  load: () => Promise<void>;
  createSound: (draft: Omit<Sound, "id" | "createdAtMs">, reward?: SoundRewardDraft) => Promise<boolean>;
  updateSound: (sound: Sound) => Promise<boolean>;
  /** Trägt fehlende Dauern aus den Audiodateien nach (einmal je Sound und Sitzung, nur echte Messwerte). */
  ensureDurations: () => Promise<void>;
  removeSound: (id: string) => Promise<boolean>;
  setRewardMapping: (mapping: Omit<RewardMapping, "id" | "createdAtMs">, id?: string) => Promise<boolean>;
  removeRewardMapping: (id: string) => Promise<boolean>;
}

export const useSoundsStore = create<SoundsState>((set, get) => ({
  items: [],
  rewardMappings: [],
  loading: false,
  error: null,
  saveError: null,

  load: async () => {
    await runAsync(async () => {
      const [items, rewardMappings] = await Promise.all([soundsRepo.list(), rewardsRepo.list()]);
      return { items, rewardMappings };
    }, {
      guard: listGuard,
      set: (partial) => {
        if ("loading" in partial) set({ loading: partial.loading ?? false });
        if ("error" in partial) set({ error: partial.error ?? null });
        if (partial.data) set({ items: partial.data.items, rewardMappings: partial.data.rewardMappings });
      },
    });
  },

  createSound: async (draft, reward) => {
    const result = await saveDraft(async () =>
      reward
        ? soundsRepo.createWithReward(draft, reward)
        : { sound: await soundsRepo.create(draft), rewardMapping: undefined },
    );
    if (result.ok) {
      const { sound, rewardMapping } = result.value;
      set((s) => ({
        items: [...s.items, sound],
        rewardMappings: rewardMapping ? [...s.rewardMappings, rewardMapping] : s.rewardMappings,
        saveError: null,
      }));
      return true;
    }
    set({ saveError: result.error });
    return false;
  },

  ensureDurations: async () => {
    for (const sound of get().items) {
      if (sound.durationMs !== undefined || durationTried.has(sound.id)) continue;
      durationTried.add(sound.id);
      const durationMs = await soundboardService.probeDurationMs(sound.path);
      if (durationMs === null) continue;
      const current = get().items.find((item) => item.id === sound.id);
      if (current === undefined || current.durationMs !== undefined) continue;
      await get().updateSound({ ...current, durationMs });
    }
  },

  updateSound: async (sound) => {
    const result = await saveDraft(() => soundsRepo.update(sound));
    if (result.ok) {
      set((s) => ({ items: s.items.map((it) => (it.id === sound.id ? result.value : it)), saveError: null }));
      return true;
    }
    set({ saveError: result.error });
    return false;
  },

  removeSound: async (id) => {
    const result = await saveDraft(() => soundsRepo.remove(id));
    if (result.ok) {
      set((s) => ({
        items: s.items.filter((it) => it.id !== id),
        // Sound-Zuordnungen mit entfernen (Referenzintegrität sichtbar halten).
        rewardMappings: s.rewardMappings.filter((m) => !(m.kind === "sound" && m.soundId === id)),
        saveError: null,
      }));
      return true;
    }
    set({ saveError: result.error });
    return false;
  },

  setRewardMapping: async (mapping, id) => {
    const result = await saveDraft(() => (id ? rewardsRepo.update(id, mapping) : rewardsRepo.create(mapping)));
    if (result.ok) {
      set((s) => ({
        rewardMappings: id
          ? s.rewardMappings.map((m) => (m.id === id ? result.value : m))
          : [...s.rewardMappings, result.value],
        saveError: null,
      }));
      return true;
    }
    set({ saveError: result.error });
    return false;
  },

  removeRewardMapping: async (id) => {
    const result = await saveDraft(() => rewardsRepo.remove(id));
    if (result.ok) {
      set((s) => ({ rewardMappings: s.rewardMappings.filter((m) => m.id !== id), saveError: null }));
      return true;
    }
    set({ saveError: result.error });
    return false;
  },
}));
