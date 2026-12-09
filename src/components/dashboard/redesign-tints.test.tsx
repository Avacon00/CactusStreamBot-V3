// @vitest-environment jsdom
/**
 * Redesign v3, Etappe 1: Pastell-Tints sind stabil je Nutzer/Sound, und die
 * Widget-Zuordnung steht als CSS-Regel (Light + Dark) in index.css.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/services/twitch/chat", () => ({ twitchChat: { send: vi.fn() } }));
vi.mock("@/services/twitch/api", () => ({ twitchApi: {} }));
vi.mock("@/services/database", () => ({ communityRepo: {}, commandsRepo: {} }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { chatNameTint } from "./widgets";
import { padTintIndex } from "@/pages/SoundboardPage";

const CSS = readFileSync(
  path.resolve(import.meta.dirname, "../../index.css"),
  "utf8",
);

describe("Chat-Namen-Tints", () => {
  it("derselbe Nutzer bekommt immer denselben Tint", () => {
    expect(chatNameTint("4242", "Kaktus")).toBe(chatNameTint("4242", "Kaktus"));
  });

  it("verteilt viele Nutzer auf alle fünf Tints", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i += 1)
      seen.add(chatNameTint(String(1000 + i), `user${i}`));
    expect([...seen].sort()).toEqual(["blau", "gelb", "lila", "mint", "rosa"]);
  });

  it("ohne userId zählt der Anzeigename", () => {
    expect(chatNameTint("", "Gast")).toBe(chatNameTint("", "Gast"));
  });
});

describe("Soundboard-Pad-Tints", () => {
  it("stabil je Sound und über mehrere Sounds verteilt", () => {
    expect(padTintIndex("sound-1")).toBe(padTintIndex("sound-1"));
    const seen = new Set<number>();
    for (let i = 0; i < 100; i += 1) seen.add(padTintIndex(`sound-${i}`));
    expect(seen.size).toBe(5);
  });
});

describe("index.css", () => {
  it("jedes Dashboard-Widget hat einen Tint in Hell und Dunkel", () => {
    for (const kind of [
      "chat",
      "session-info",
      "activity-feed",
      "song-queue",
      "live-queues",
      "connection-status",
      "quick-actions",
      "soundboard-quick",
      "alerts-preview",
      "goals",
      "obs-stats",
    ]) {
      expect(CSS, `light ${kind}`).toContain(
        `.dashboard-themed-widget[data-widget-theme="${kind}"]`,
      );
      expect(CSS, `dark ${kind}`).toContain(
        `.dark .dashboard-themed-widget[data-widget-theme="${kind}"]`,
      );
    }
  });

  it("verwendet die Prototyp-Breakpoints 640, 940 und 1500 Pixel", () => {
    expect(CSS).toContain("@container dashboard (min-width: 40rem)");
    expect(CSS).toContain("@container dashboard (min-width: 58.75rem)");
    expect(CSS).toContain("@container dashboard (min-width: 93.75rem)");
    expect(CSS).toContain("minmax(0, 1.3fr) minmax(0, 1fr) minmax(0, 1.05fr)");
    expect(CSS).not.toMatch(
      /\.dashboard-grid \{ grid-template-columns: repeat\((4|6),/,
    );
  });

  it("keine Neon-Altfarben der früheren Widget-Akzente mehr", () => {
    for (const neon of [
      "#8b5cf6",
      "#10b981",
      "#38bdf8",
      "#f59e0b",
      "#06b6d4",
    ]) {
      expect(CSS).not.toContain(neon);
    }
  });
});
