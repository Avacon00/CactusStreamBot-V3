/**
 * Einträge der Befehlspalette (rein): bauen und filtern. Die Palette zeigt nur, was es wirklich gibt:
 * Seiten, Einstellungs-Bereiche, Schalter und die eingeschalteten Aktionen.
 */

import type { ActionDefinition } from "@cactus/contracts";
import { NAV_ITEMS } from "@/components/layout/app-sidebar";
import { EXTERNAL_FEATURES, SECTION_SYNONYMS } from "@/lib/search-index";
import { SETTINGS_SECTION_IDS } from "@/pages/settings/section-ids";

type PaletteEntryKind = "page" | "settings" | "toggle" | "help" | "action";

type PaletteTarget =
  | { type: "navigate"; to: string }
  | { type: "toggleTheme" }
  | { type: "toggleStreamerMode" }
  | { type: "toggleSidebar" }
  | { type: "showHelp" }
  | { type: "runAction"; actionId: string; name: string };

export interface PaletteEntry {
  id: string;
  kind: PaletteEntryKind;
  label: string;
  /** Zusatzzeile (z. B. „Seite“, „Läuft wirklich“). */
  hint: string;
  /** Zusätzliche Suchwörter (klein geschrieben). */
  keywords: readonly string[];
  target: PaletteTarget;
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** Alle Einträge in der Reihenfolge, in der sie bei leerer Eingabe erscheinen. */
export function buildPaletteEntries(t: Translate, actions: readonly ActionDefinition[]): PaletteEntry[] {
  const entries: PaletteEntry[] = [];
  for (const item of NAV_ITEMS) {
    const external = EXTERNAL_FEATURES.find((f) => f.to === item.to);
    entries.push({
      id: `page:${item.to}`,
      kind: "page",
      label: t(item.labelKey),
      hint: t("palette.kinds.page"),
      keywords: external?.keywords ?? [],
      target: { type: "navigate", to: item.to },
    });
  }
  for (const id of SETTINGS_SECTION_IDS) {
    entries.push({
      id: `settings:${id}`,
      kind: "settings",
      label: t(`settings.sectionTitles.${id}`),
      hint: t("palette.kinds.settings"),
      keywords: SECTION_SYNONYMS[id],
      target: { type: "navigate", to: `/settings/${id}` },
    });
  }
  const toggleHint = t("palette.kinds.toggle");
  entries.push(
    { id: "toggle:theme", kind: "toggle", label: t("palette.toggleTheme"), hint: toggleHint, keywords: ["theme", "dark", "light", "dunkel", "hell", "design"], target: { type: "toggleTheme" } },
    { id: "toggle:streamer", kind: "toggle", label: t("palette.toggleStreamerMode"), hint: toggleHint, keywords: ["streamer", "privacy", "privat", "verstecken", "hide"], target: { type: "toggleStreamerMode" } },
    { id: "toggle:sidebar", kind: "toggle", label: t("palette.toggleSidebar"), hint: toggleHint, keywords: ["sidebar", "seitenleiste", "navigation"], target: { type: "toggleSidebar" } },
    { id: "help:hotkeys", kind: "help", label: t("palette.showHotkeys"), hint: t("palette.kinds.help"), keywords: ["shortcut", "shortcuts", "tastenkürzel", "kürzel", "hotkeys", "keys", "tasten"], target: { type: "showHelp" } },
  );
  for (const action of actions) {
    if (!action.enabled) continue;
    entries.push({
      id: `action:${action.id}`,
      kind: "action",
      label: t("palette.runAction", { name: action.name }),
      hint: t("palette.kinds.action"),
      keywords: ["aktion", "action", "run", "ausführen", "start"],
      target: { type: "runAction", actionId: action.id, name: action.name },
    });
  }
  return entries;
}

/** Leere Eingabe: Seiten und Schalter zuerst, Einstellungs-Bereiche und Aktionen erst beim Suchen. */
const EMPTY_QUERY_KINDS: readonly PaletteEntryKind[] = ["page", "toggle", "help", "action"];

/** Teilwort-Treffer ohne Groß-/Kleinschreibung auf Name und Suchwörtern. */
export function filterEntries(entries: readonly PaletteEntry[], query: string): PaletteEntry[] {
  const q = query.trim().toLowerCase();
  if (q === "") return entries.filter((e) => EMPTY_QUERY_KINDS.includes(e.kind));
  const words = q.split(/\s+/);
  return entries.filter((e) => {
    const haystack = [e.label.toLowerCase(), ...e.keywords];
    return words.every((w) => haystack.some((h) => h.includes(w)));
  });
}
