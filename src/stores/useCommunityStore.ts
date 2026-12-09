/**
 * useCommunityStore (§4.4/§17): Giveaways, Polls, Predictions, Loyalty, Recap.
 * Jeder Bereich hat eigene Lade-/Fehlerzustände — ein Read-Fehler in einem
 * Bereich wird nie als leerer Bestand gespeichert (§06) und blendet die
 * anderen Bereiche nicht aus.
 */

import { create } from "zustand";
import type { Giveaway, LoyaltyAccount, Poll, Prediction, SessionRecap } from "@cactus/contracts";
import { giveawaysService } from "@/services/community/giveaways";
import { pollsService } from "@/services/community/polls";
import { predictionsService } from "@/services/community/predictions";
import { loyaltyService } from "@/services/community/loyalty";
import { recapService } from "@/services/community/recap";
import { createGenerationGuard, runAsync, saveDraft } from "@/lib/async-action";

const guards = {
  giveaways: createGenerationGuard(),
  polls: createGenerationGuard(),
  predictions: createGenerationGuard(),
  loyalty: createGenerationGuard(),
  recap: createGenerationGuard(),
};

export interface DomainSlice<T> {
  data: T;
  loading: boolean;
  error: string | null;
}

function initialSlice<T>(data: T): DomainSlice<T> {
  return { data, loading: false, error: null };
}

type SliceKey = "giveaways" | "polls" | "predictions" | "loyalty" | "recap";

export interface CommunityState {
  giveaways: DomainSlice<Giveaway[]>;
  polls: DomainSlice<Poll[]>;
  predictions: DomainSlice<Prediction[]>;
  loyalty: DomainSlice<LoyaltyAccount[]>;
  recap: DomainSlice<SessionRecap | null>;
  saveError: string | null;

  loadGiveaways: () => Promise<void>;
  loadPolls: () => Promise<void>;
  loadPredictions: () => Promise<void>;
  loadLoyalty: () => Promise<void>;
  loadRecap: () => Promise<void>;
  loadAll: () => Promise<void>;

  createGiveaway: (input: Parameters<typeof giveawaysService.create>[0]) => Promise<boolean>;
  drawGiveaway: (id: string, redraw?: boolean) => Promise<boolean>;
  closeGiveaway: (id: string) => Promise<boolean>;
  saveGiveawayEvidence: (...args: Parameters<typeof giveawaysService.saveEvidence>) => Promise<boolean>;

  createPoll: (input: Parameters<typeof pollsService.create>[0]) => Promise<boolean>;
  createOfficialPoll: (input: Parameters<typeof pollsService.createOfficial>[0]) => Promise<boolean>;
  closePoll: (id: string) => Promise<boolean>;

  createOfficialPrediction: (input: Parameters<typeof predictionsService.createOfficial>[0]) => Promise<boolean>;
  lockPrediction: (id: string) => Promise<boolean>;
  resolvePrediction: (id: string, winningOutcomeId: string) => Promise<boolean>;
  cancelPrediction: (id: string) => Promise<boolean>;
  /** Liest den Stand laufender offizieller Umfragen/Vorhersagen von Twitch; liefert eine Fehlermeldung oder null. */
  syncOfficial: () => Promise<string | null>;

  adjustLoyalty: (userId: string, delta: number, reason: string) => Promise<boolean>;
}

export const useCommunityStore = create<CommunityState>((set, get) => {
  /** Merge-Setter: behält data/loading/error je Slice konsistent. */
  const merge = <K extends SliceKey>(key: K, patch: Partial<CommunityState[K]>) => {
    set({ [key]: { ...get()[key], ...patch } } as Partial<CommunityState>);
  };

  /** runAsync-Adapter: Partial<AsyncState<T>> → Slice-Merge. */
  const sliceAdapter = <K extends SliceKey, T>(key: K, keepNullData: boolean) => {
    const state = get()[key] as DomainSlice<T>;
    return (p: { data?: T | null; loading?: boolean; error?: string | null }) => {
      const patch: Partial<DomainSlice<T>> = {};
      if (p.loading !== undefined) patch.loading = p.loading;
      if (p.error !== undefined) patch.error = p.error;
      // data nur bei Erfolg setzen; bei recap ist null ein gültiger Wert.
      if (p.data !== undefined && (p.data !== null || keepNullData)) patch.data = p.data as DomainSlice<T>["data"]; // null nur, wenn T null einschließt (keepNullData = recap)
      merge(key, patch as Partial<CommunityState[K]>);
      void state;
    };
  };

  const saveGiveaway = async (commit: () => Promise<Giveaway>): Promise<boolean> => {
    const result = await saveDraft(commit);
    if (!result.ok) {
      set({ saveError: result.error });
      return false;
    }
    // A list refresh issued before this write may return an older snapshot.
    guards.giveaways.next();
    const { data } = get().giveaways;
    const giveaway = result.value;
    const next = data.some((item) => item.id === giveaway.id)
      ? data.map((item) => item.id === giveaway.id ? giveaway : item)
      : [giveaway, ...data];
    set({ giveaways: { data: next, loading: false, error: null }, saveError: null });
    return true;
  };

  return {
    giveaways: initialSlice<Giveaway[]>([]),
    polls: initialSlice<Poll[]>([]),
    predictions: initialSlice<Prediction[]>([]),
    loyalty: initialSlice<LoyaltyAccount[]>([]),
    recap: initialSlice<SessionRecap | null>(null),
    saveError: null,

    loadGiveaways: async () => {
      await runAsync(() => giveawaysService.list(), {
        guard: guards.giveaways,
        set: sliceAdapter<"giveaways", Giveaway[]>("giveaways", false),
      });
    },

    loadPolls: async () => {
      await runAsync(() => pollsService.list(), {
        guard: guards.polls,
        set: sliceAdapter<"polls", Poll[]>("polls", false),
      });
    },

    loadPredictions: async () => {
      await runAsync(() => predictionsService.list(), {
        guard: guards.predictions,
        set: sliceAdapter<"predictions", Prediction[]>("predictions", false),
      });
    },

    loadLoyalty: async () => {
      await runAsync(() => loyaltyService.listAccounts(), {
        guard: guards.loyalty,
        set: sliceAdapter<"loyalty", LoyaltyAccount[]>("loyalty", false),
      });
    },

    loadRecap: async () => {
      await runAsync<SessionRecap | null>(() => recapService.getCurrent(), {
        guard: guards.recap,
        // recap darf null sein (keine laufende Session) — data immer übernehmen.
        set: sliceAdapter<"recap", SessionRecap | null>("recap", true),
      });
    },

    loadAll: async () => {
      const s = get();
      await Promise.all([s.loadGiveaways(), s.loadPolls(), s.loadPredictions(), s.loadLoyalty(), s.loadRecap()]);
    },

    createGiveaway: (input) => saveGiveaway(() => giveawaysService.create(input)),
    drawGiveaway: (id, redraw) => saveGiveaway(() => redraw ? giveawaysService.redraw(id) : giveawaysService.draw(id)),
    closeGiveaway: (id) => saveGiveaway(() => giveawaysService.close(id)),
    saveGiveawayEvidence: (...args) => saveGiveaway(() => giveawaysService.saveEvidence(...args)),

    createPoll: async (input) => {
      const result = await saveDraft(() => pollsService.create(input));
      if (result.ok) {
        merge("polls", { data: [...get().polls.data, result.value], error: null });
        set({ saveError: null });
        return true;
      }
      set({ saveError: result.error });
      return false;
    },

    createOfficialPoll: async (input) => {
      const result = await saveDraft(() => pollsService.createOfficial(input));
      if (result.ok) {
        guards.polls.next();
        merge("polls", { data: [result.value, ...get().polls.data], error: null });
        set({ saveError: null });
        return true;
      }
      set({ saveError: result.error });
      return false;
    },

    closePoll: async (id) => {
      const result = await saveDraft(() => pollsService.close(id));
      if (result.ok) {
        merge("polls", { data: get().polls.data.map((p) => (p.id === id ? result.value : p)) });
        return true;
      }
      set({ saveError: result.error });
      return false;
    },


    createOfficialPrediction: async (input) => {
      const result = await saveDraft(() => predictionsService.createOfficial(input));
      if (result.ok) {
        guards.predictions.next();
        merge("predictions", { data: [result.value, ...get().predictions.data], error: null });
        set({ saveError: null });
        return true;
      }
      set({ saveError: result.error });
      return false;
    },

    lockPrediction: async (id) => {
      const result = await saveDraft(() => predictionsService.lock(id));
      if (result.ok) {
        merge("predictions", { data: get().predictions.data.map((p) => (p.id === id ? result.value : p)) });
        set({ saveError: null });
        return true;
      }
      set({ saveError: result.error });
      return false;
    },

    cancelPrediction: async (id) => {
      const result = await saveDraft(() => predictionsService.cancel(id));
      if (result.ok) {
        merge("predictions", { data: get().predictions.data.map((p) => (p.id === id ? result.value : p)) });
        set({ saveError: null });
        return true;
      }
      set({ saveError: result.error });
      return false;
    },

    syncOfficial: async () => {
      const failures: string[] = [];
      let changed = false;
      for (const run of [() => pollsService.syncRunningOfficial(), () => predictionsService.syncRunningOfficial()]) {
        try {
          const outcome = await run();
          changed = changed || outcome.changed;
          if (outcome.error) failures.push(outcome.error);
        } catch (err) {
          failures.push(err instanceof Error ? err.message : String(err));
        }
      }
      if (changed) await Promise.all([get().loadPolls(), get().loadPredictions()]);
      return failures[0] ?? null;
    },

    resolvePrediction: async (id, winningOutcomeId) => {
      const result = await saveDraft(() => predictionsService.resolve(id, winningOutcomeId));
      if (result.ok) {
        merge("predictions", { data: get().predictions.data.map((p) => (p.id === id ? result.value : p)) });
        return true;
      }
      set({ saveError: result.error });
      return false;
    },

    adjustLoyalty: async (userId, delta, reason) => {
      const result = await saveDraft(() => loyaltyService.adjust(userId, delta, reason));
      if (result.ok) {
        await get().loadLoyalty();
        return true;
      }
      set({ saveError: result.error });
      return false;
    },
  };
});
