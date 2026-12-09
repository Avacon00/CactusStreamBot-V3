/**
 * useActionsStore: Aktionen des Automations-Baukastens.
 * Wie bei den Befehlen: Lesefehler behalten die alten Daten, Änderungen erst nach erfolgreichem Speichern in den
 * lokalen Bestand, ein Generation-Guard schützt vor veralteten Lesevorgängen. Nach jedem Speichern liest die
 * Engine ihre Liste neu (`invalidateActionsCache`).
 */

import { create } from "zustand";
import type { ActionDefinition } from "@cactus/contracts";
import { createGenerationGuard } from "@/lib/async-action";
import { invalidateActionsCache } from "@/hooks/use-actions";
import { actionsRepo } from "@/services/database/repositories/actions";

const listGuard = createGenerationGuard();

export interface ActionsState {
  items: ActionDefinition[];
  loading: boolean;
  error: string | null;
  load: () => Promise<void>;
  /** Legt an (ohne `id`) oder ändert (mit `id`); wirft die Fehlermeldung der Prüfung/Datenbank. */
  save: (input: unknown, id?: string) => Promise<ActionDefinition>;
  setEnabled: (id: string, enabled: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const useActionsStore = create<ActionsState>((set, get) => ({
  items: [],
  loading: false,
  error: null,

  async load() {
    const ticket = listGuard.next();
    set({ loading: true });
    try {
      const items = await actionsRepo.list();
      if (listGuard.isCurrent(ticket)) set({ items, error: null, loading: false });
    } catch (err) {
      if (listGuard.isCurrent(ticket)) set({ error: message(err), loading: false }); // alte Daten bleiben
    }
  },

  async save(input, id) {
    const stored = id === undefined ? await actionsRepo.create(input) : await actionsRepo.update(id, input);
    invalidateActionsCache();
    await get().load();
    return stored;
  },

  async setEnabled(id, enabled) {
    await actionsRepo.setEnabled(id, enabled);
    invalidateActionsCache();
    set((state) => ({ items: state.items.map((a) => (a.id === id ? { ...a, enabled } : a)) }));
  },

  async remove(id) {
    await actionsRepo.remove(id);
    invalidateActionsCache();
    set((state) => ({ items: state.items.filter((a) => a.id !== id) }));
  },
}));
