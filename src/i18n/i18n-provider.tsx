/**
 * LanguageProvider (§4.1):
 * - Erkennung: localStorage["cactus.lang.v3"] → Browser-Locale (de* → de, sonst en).
 * - Sprachwechsel persistiert sofort; <html lang> wird mitgesetzt.
 * - Fehlende Keys: Key selbst + console.warn im Dev-Modus.
 */

import * as React from "react";
import de from "@/languages/de.json";
import en from "@/languages/en.json";
import { detectAppLang, writeStoredLang, type Lang } from "./app-language";
import { interpolate, lookupKey, type I18nApi } from "./use-i18n";

export const I18nContext = React.createContext<I18nApi | null>(null);

const DICTS: Record<Lang, unknown> = { de, en };
const isDev = import.meta.env.DEV;

export function LanguageProvider(props: { children: React.ReactNode }): React.JSX.Element {
  const [lang, setLangState] = React.useState<Lang>(detectAppLang);

  const setLang = React.useCallback((next: Lang) => {
    setLangState(next);
    // Einzige Sprach-Quelle (app-language.ts) — Laufzeittexte außerhalb React
    // (Alerts/TTS/!sr) lesen denselben Wert, sonst driftet die UI davon.
    writeStoredLang(next);
  }, []);

  React.useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const t = React.useCallback(
    (key: string, vars?: Record<string, string | number>): string => {
      const template = lookupKey(DICTS[lang], key);
      if (template === null) {
        if (isDev) console.warn(`[i18n] Fehlender Schlüssel "${key}" in ${lang}.json`);
        return key;
      }
      return interpolate(template, vars);
    },
    [lang],
  );

  const api = React.useMemo<I18nApi>(() => ({ lang, setLang, t }), [lang, setLang, t]);

  return <I18nContext.Provider value={api}>{props.children}</I18nContext.Provider>;
}
