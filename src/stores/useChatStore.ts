/**
 * useChatStore (§4.4/§11): gemeinsamer Chat-Feed als Ringpuffer (max. 500).
 * - Quellen (Twitch/YouTube) liefern normalisierte Nachrichten; Dedupe über msg.id
 *   passiert bereits im Chat-Service (messageId), hier zusätzlich als Sicherheitsnetz.
 * - `pause` friert die ANZEIGE ein; Nachrichten laufen weiter in den Puffer
 *   (Moderation muss auch rückwirkend sehen können, was passiert ist).
 * - `remove` übernimmt Löschungen durch Twitch; `removalCount` sagt Veröffentlichern, dass etwas SOFORT
 *   verschwinden muss.
 */

import { create } from "zustand";
import { isRemovedBy, type ChatRemoval, type NormalizedChatMessage } from "@cactus/contracts";

const CHAT_BUFFER_LIMIT = 500;

export interface ChatState {
  messages: NormalizedChatMessage[];
  pause: boolean;
  /** Anzahl verworfener Nachrichten, seit der Puffer zuletzt geleert wurde (Ehrlichkeit §06). */
  droppedCount: number;
  /** Zählt Löschungen, die sichtbare Nachrichten entfernt haben. */
  removalCount: number;

  push: (msg: NormalizedChatMessage) => void;
  pushBatch: (msgs: NormalizedChatMessage[]) => void;
  remove: (removal: ChatRemoval) => void;
  clear: () => void;
  setPause: (paused: boolean) => void;
}

function appendRing(
  current: NormalizedChatMessage[],
  incoming: NormalizedChatMessage[],
): { messages: NormalizedChatMessage[]; dropped: number } {
  if (incoming.length === 0) return { messages: current, dropped: 0 };

  // Dedupe-Sicherheitsnetz: gleiche id nicht doppelt aufnehmen.
  const seen = new Set(current.map((m) => m.id));
  const fresh: NormalizedChatMessage[] = [];
  let dropped = 0;
  for (const msg of incoming) {
    if (seen.has(msg.id)) {
      dropped += 1;
      continue;
    }
    seen.add(msg.id);
    fresh.push(msg);
  }

  const merged = [...current, ...fresh];
  if (merged.length <= CHAT_BUFFER_LIMIT) {
    return { messages: merged, dropped };
  }
  const overflow = merged.length - CHAT_BUFFER_LIMIT;
  return { messages: merged.slice(overflow), dropped: dropped + overflow };
}

export const useChatStore = create<ChatState>((set) => ({
  messages: [],
  pause: false,
  droppedCount: 0,
  removalCount: 0,

  push: (msg) =>
    set((s) => {
      const { messages, dropped } = appendRing(s.messages, [msg]);
      return dropped > 0 ? { messages, droppedCount: s.droppedCount + dropped } : { messages };
    }),

  pushBatch: (msgs) =>
    set((s) => {
      const { messages, dropped } = appendRing(s.messages, msgs);
      return dropped > 0 ? { messages, droppedCount: s.droppedCount + dropped } : { messages };
    }),

  remove: (removal) =>
    set((s) => {
      const messages = s.messages.filter((m) => !isRemovedBy(m, removal));
      return messages.length === s.messages.length ? s : { messages, removalCount: s.removalCount + 1 };
    }),

  clear: () => set({ messages: [], droppedCount: 0 }),

  setPause: (paused) => set({ pause: paused }),
}));
