/**
 * useCommandsStore (§4.4/§12): Befehle inkl. Aliasen, Import/Export.
 * Async-Regeln §06: Lesefehler behalten alte Daten; Mutationen erst nach
 * Persistenz in den lokalen Bestand übernehmen; Generation-Guard gegen stale Reads.
 */

import { create } from "zustand";
import type { CommandAlias, CommandImportExport, CommandWithTimer } from "@cactus/contracts";
import { commandsRepo } from "@/services/database/repositories/commands";
import { createGenerationGuard, runAsync, saveDraft } from "@/lib/async-action";

const listGuard = createGenerationGuard();

export interface CommandsState {
  items: CommandWithTimer[];
  aliases: CommandAlias[];
  loading: boolean;
  error: string | null;
  saveError: string | null;

  load: () => Promise<void>;
  create: (draft: Omit<CommandWithTimer, "id" | "count">) => Promise<boolean>;
  update: (command: CommandWithTimer) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  setAliases: (commandId: string, names: string[]) => Promise<boolean>;
  importCommands: (payload: CommandImportExport) => Promise<{ imported: number; skipped: number } | null>;
  exportCommands: () => CommandImportExport;
}

export const useCommandsStore = create<CommandsState>((set, get) => ({
  items: [],
  aliases: [],
  loading: false,
  error: null,
  saveError: null,

  load: async () => {
    await runAsync(async () => {
      const [items, aliases] = await Promise.all([commandsRepo.list(), commandsRepo.listAliases()]);
      return { items, aliases };
    }, {
      guard: listGuard,
      set: (partial) => {
        if ("loading" in partial) set({ loading: partial.loading ?? false });
        if ("error" in partial) set({ error: partial.error ?? null });
        if (partial.data) set({ items: partial.data.items, aliases: partial.data.aliases });
      },
    });
  },

  create: async (draft) => {
    const result = await saveDraft(() => commandsRepo.create(draft));
    if (result.ok) {
      set((s) => ({ items: [...s.items, result.value], saveError: null }));
      return true;
    }
    set({ saveError: result.error });
    return false;
  },

  update: async (command) => {
    const result = await saveDraft(() => commandsRepo.update(command));
    if (result.ok) {
      set((s) => ({
        items: s.items.map(c => c.id === command.id
          ? { ...result.value, count: c.count, timerLastRunAt: c.timerLastRunAt }
          : c),
        saveError: null,
      }));
      return true;
    }
    set({ saveError: result.error });
    return false;
  },

  remove: async (id) => {
    const result = await saveDraft(() => commandsRepo.remove(id));
    if (result.ok) {
      set((s) => ({
        items: s.items.filter((c) => c.id !== id),
        aliases: s.aliases.filter((a) => a.commandId !== id),
        saveError: null,
      }));
      return true;
    }
    set({ saveError: result.error });
    return false;
  },

  setAliases: async (commandId, names) => {
    const result = await saveDraft(() => commandsRepo.setAliases(commandId, names));
    if (result.ok) {
      set((s) => ({
        aliases: [...s.aliases.filter((a) => a.commandId !== commandId), ...result.value],
        saveError: null,
      }));
      return true;
    }
    set({ saveError: result.error });
    return false;
  },

  importCommands: async (payload) => {
    const result = await saveDraft(() => commandsRepo.importCommands(payload));
    if (result.ok) {
      // Nach Import neu laden statt selbst zusammenzustückeln (Single Source of Truth DB).
      await get().load();
      set({ saveError: null });
      return result.value;
    }
    set({ saveError: result.error });
    return null;
  },

  exportCommands: () => {
    const { items, aliases } = get();
    return { version: 1, exportedAt: new Date().toISOString(), commands: items, aliases };
  },
}));
