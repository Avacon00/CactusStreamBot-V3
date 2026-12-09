/**
 * useTtsStore (§4.4/§13/§14): sichtbarer TTS-Zustand.
 * Die eigentliche Queue-Logik (echte ended/error-Ereignisse, keine simulierten
 * Sprechzeiten) lebt im TTS-Service-Singleton; der Store abonniert dessen
 * Snapshots und reicht enqueue/cancel durch. Settings-Load/-Save mit §06-Muster.
 */

import { create } from "zustand";
import type { TtsJob, TtsSettings } from "@cactus/contracts";
import { ttsService, type TtsEnqueueRequest } from "@/services/tts";
import { saveDraft } from "@/lib/async-action";

export interface TtsState {
  queue: TtsJob[];
  activeJobId: string | null;
  settings: TtsSettings | null;
  settingsLoading: boolean;
  settingsError: string | null;
  saveError: string | null;

  loadSettings: () => Promise<void>;
  saveSettings: () => Promise<boolean>;
  enqueue: (req: TtsEnqueueRequest) => Promise<TtsJob | null>;
  cancel: (jobId: string) => Promise<void>;
  /** Snapshot-Abo an den Service binden (einmalig beim Store-Init). */
  attachQueue: () => () => void;
}

export const useTtsStore = create<TtsState>((set, get) => ({
  queue: [],
  activeJobId: null,
  settings: null,
  settingsLoading: false,
  settingsError: null,
  saveError: null,

  loadSettings: async () => {
    set({ settingsLoading: true, settingsError: null });
    try {
      const settings = await ttsService.loadSettings();
      set({ settings, settingsLoading: false });
    } catch (err) {
      // §06: Fehler melden, alte Settings behalten.
      set({ settingsLoading: false, settingsError: err instanceof Error ? err.message : String(err) });
    }
  },

  saveSettings: async () => {
    const settings = get().settings;
    if (!settings) return false;
    const result = await saveDraft(() => ttsService.saveSettings(settings));
    if (result.ok) {
      set({ saveError: null });
      return true;
    }
    set({ saveError: result.error });
    return false;
  },

  enqueue: async (req) => {
    try {
      return await ttsService.enqueue(req);
    } catch {
      // enqueue-Fehler landen als failed-Job in der Queue (sichtbar, §13);
      // hier null, damit Aufrufer keinen Erfolg annehmen.
      return null;
    }
  },

  cancel: async (jobId) => {
    await ttsService.cancel(jobId);
  },

  attachQueue: () =>
    ttsService.subscribe((snap) => set({ queue: snap.jobs, activeJobId: snap.activeJobId })),
}));
