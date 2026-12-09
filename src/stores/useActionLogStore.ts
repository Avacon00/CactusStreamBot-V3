/**
 * Protokoll der Aktions-Läufe seit App-Start (nur im Speicher, bewusst nicht gespeichert).
 * Neueste zuerst, höchstens `MAX_ENTRIES`.
 */

import { create } from "zustand";
import type { ActionRunLog } from "@/services/actions/engine";

const MAX_ACTION_LOG_ENTRIES = 100;

export interface ActionLogState {
  entries: ActionRunLog[];
  push: (entry: ActionRunLog) => void;
  clear: () => void;
}

export const useActionLogStore = create<ActionLogState>((set) => ({
  entries: [],
  push: (entry) => set((state) => ({ entries: [entry, ...state.entries].slice(0, MAX_ACTION_LOG_ENTRIES) })),
  clear: () => set({ entries: [] }),
}));
