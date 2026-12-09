import { describe, expect, it } from "vitest";
import { runtimeStringsFor } from "@/hooks/runtime-strings";
import type { Quote } from "@/services/database/repositories/quotes";
import { quoteCommandReply, type QuoteStore } from "./quotes";

const strings = runtimeStringsFor("de");

function memoryStore(): QuoteStore & { items: Quote[] } {
  const items: Quote[] = [];
  return {
    items,
    async add(input) {
      const quote: Quote = {
        id: `id-${items.length + 1}`,
        number: (items.at(-1)?.number ?? 0) + 1,
        text: input.text.trim(),
        addedBy: input.addedBy,
        game: input.game ?? "",
        createdAtMs: 0,
      };
      items.push(quote);
      return quote;
    },
    async getByNumber(number) {
      return items.find((q) => q.number === number) ?? null;
    },
    async random() {
      return items[0] ?? null;
    },
    async remove(number) {
      const index = items.findIndex((q) => q.number === number);
      if (index === -1) return false;
      items.splice(index, 1);
      return true;
    },
  };
}

const viewer = { isModerator: false, addedBy: "Zuschauer" };
const mod = { isModerator: true, addedBy: "Moderator" };

describe("quoteCommandReply", () => {
  it("meldet, wenn es noch keine Zitate gibt", async () => {
    expect(await quoteCommandReply({ argsText: "", ...viewer }, memoryStore(), strings)).toBe(strings.quoteNone());
  });

  it("lässt nur die Moderation Zitate hinzufügen und entfernen", async () => {
    const store = memoryStore();
    expect(await quoteCommandReply({ argsText: "add Hallo Welt", ...viewer }, store, strings)).toBe(strings.quoteModsOnly());
    expect(store.items).toHaveLength(0);

    expect(await quoteCommandReply({ argsText: "add Hallo Welt", ...mod }, store, strings)).toBe(strings.quoteAdded(1));
    expect(store.items[0]?.text).toBe("Hallo Welt");

    expect(await quoteCommandReply({ argsText: "del 1", ...viewer }, store, strings)).toBe(strings.quoteModsOnly());
    expect(store.items).toHaveLength(1);
    expect(await quoteCommandReply({ argsText: "del 1", ...mod }, store, strings)).toBe(strings.quoteRemoved(1));
    expect(await quoteCommandReply({ argsText: "del 1", ...mod }, store, strings)).toBe(strings.quoteNotFound(1));
  });

  it("zeigt zufällige und nummerierte Zitate samt Urheber", async () => {
    const store = memoryStore();
    await quoteCommandReply({ argsText: "add Erstes", ...mod }, store, strings);
    await quoteCommandReply({ argsText: "add Zweites", ...mod }, store, strings);

    expect(await quoteCommandReply({ argsText: "", ...viewer }, store, strings)).toBe(strings.quoteResponse(1, "Erstes", "Moderator"));
    expect(await quoteCommandReply({ argsText: "#2", ...viewer }, store, strings)).toBe(strings.quoteResponse(2, "Zweites", "Moderator"));
    expect(await quoteCommandReply({ argsText: "9", ...viewer }, store, strings)).toBe(strings.quoteNotFound(9));
  });

  it("zeigt bei unverständlicher Eingabe die Nutzung", async () => {
    expect(await quoteCommandReply({ argsText: "blubb", ...viewer }, memoryStore(), strings)).toBe(strings.quoteUsage());
  });
});
