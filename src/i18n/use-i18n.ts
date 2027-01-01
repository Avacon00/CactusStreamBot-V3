/**
 * useI18n (§4.1): Dot-Path-Zugriff auf src/languages/{lang}.json + {var}-Interpolation.
 * - Fehlender Key → Key selbst rendern + console.warn (nur dev) — keine stillen Löcher.
 * - Wirft laut, wenn außerhalb des LanguageProvider verwendet.
 */

import { useContext } from "react";
import type { Lang } from "./app-language";
import { I18nContext } from "./i18n-provider";

export interface I18nApi {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: (key: string, vars?: Record<string, string | number>) => string;
}

/** Dot-Path-Lookup in einem verschachtelten Objekt. */
export function lookupKey(dict: unknown, key: string): string | null {
  let node: unknown = dict;
  for (const part of key.split(".")) {
    if (node === null || typeof node !== "object") return null;
    node = Object.getOwnPropertyDescriptor(node, part)?.value;
  }
  return typeof node === "string" ? node : null;
}

/** {var}-Interpolation; unbekannte Platzhalter bleiben literal stehen. */
export function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
  );
}

export function useI18n(): I18nApi {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n muss innerhalb von <LanguageProvider> verwendet werden.");
  }
  return ctx;
}
