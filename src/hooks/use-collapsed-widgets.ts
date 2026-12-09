/**
 * Eingeklappte Dashboard-Karten (Redesign v3, Etappe 2).
 *
 * Reine Ansichtspräferenz je Gerät: liegt in localStorage, NICHT im Layout
 * (dashboard.layout) und nicht in der Datenbank — Einklappen soll weder das
 * gespeicherte Layout verändern noch Entwurfsschutz/Dirty-Zustand auslösen.
 * Jeder Zugriff ist abgesichert (privates Fenster, geblockter Speicher).
 */

import * as React from "react";

const KEY = "cactus.dashboard.collapsed.v1";

function read(): Set<string> {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function write(ids: Set<string>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([...ids]));
  } catch {
    // Speicher nicht verfügbar: Einklappen gilt dann nur bis zum Neuladen.
  }
}

/** Zustand je Widget-ID; `toggle` schreibt sofort in den Speicher. */
export function useCollapsedWidget(widgetId: string): { collapsed: boolean; toggle: () => void } {
  const [collapsed, setCollapsed] = React.useState(() => read().has(widgetId));

  const toggle = React.useCallback(() => {
    setCollapsed((current) => {
      const next = !current;
      const ids = read();
      if (next) ids.add(widgetId);
      else ids.delete(widgetId);
      write(ids);
      return next;
    });
  }, [widgetId]);

  return { collapsed, toggle };
}
