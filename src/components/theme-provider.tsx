/**
 * ThemeProvider (§07/§09, CONVENTIONS §4.2).
 *
 * - theme: light | dark | system — Systemänderungen werden LIVE übernommen.
 * - Persistenz: localStorage["cactus.theme.v3"]. Eine feste Akzentfarbe (Prototyp), keine Auswahl.
 * - App-weite Schriftskalierung (appearance.fontSize, 50–200 %) und reduzierte
 *   Bewegung (appearance.reducedMotion) werden hier GLOBAL auf <html> angewandt —
 *   ab App-Start, nicht erst beim Öffnen der Appearance-Section (§08). Der
 *   Draft hat Vorrang, damit der Settings-Slider sofort sichtbar wirkt.
 * - OBS-Overlays sind hiervon unberührt: Gateway-Seiten laden index.css nicht
 *   und haben ein eigenes dunkles Sheet (§09/§15).
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { DEFAULT_APPEARANCE, type ThemeMode } from "@cactus/contracts";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { CactusCursor } from "@/components/layout/cactus-cursor";

const THEME_KEY = "cactus.theme.v3";

interface ThemeContextValue {
  theme: ThemeMode;
  setTheme: (mode: ThemeMode) => void;
  resolvedTheme: "light" | "dark";
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readStored<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw && (allowed as readonly string[]).includes(raw)) return raw as T;
  } catch {
    // localStorage kann blockiert sein (Private Mode) — Fallback ist ein echter Zustand.
  }
  return fallback;
}

function systemPrefersDark(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

export function ThemeProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const [theme, setThemeState] = useState<ThemeMode>(() =>
    readStored<ThemeMode>(THEME_KEY, ["light", "dark", "system"], "system"),
  );
  const [systemDark, setSystemDark] = useState<boolean>(systemPrefersDark);

  // Systemänderungen live übernehmen (§09).
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent): void => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    setSystemDark(mq.matches);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const resolvedTheme: "light" | "dark" =
    theme === "system" ? (systemDark ? "dark" : "light") : theme;

  // Klassen auf <html> steuern das Thema (§09).
  useEffect(() => {
    const el = document.documentElement;
    el.classList.toggle("dark", resolvedTheme === "dark");
  }, [resolvedTheme]);

  // App-weite Appearance-Einstellungen GLOBAL anwenden (§08). Draft zuerst =
  // Live-Vorschau im Settings-Slider; vor dem Settings-Load bleibt Standard.
  const fontScale = useSettingsStore(
    (s) => (s.draft ?? s.settings)?.appearance.fontSize ?? 100,
  );
  const reducedMotion = useSettingsStore(
    (s) => (s.draft ?? s.settings)?.appearance.reducedMotion ?? false,
  );
  const glassLevel = useSettingsStore(
    (s) => (s.draft ?? s.settings)?.appearance.glassLevel ?? DEFAULT_APPEARANCE.glassLevel,
  );

  useEffect(() => {
    const el = document.documentElement;
    // rem-Basis skalieren; 100 % = Browser-Default (Inline-Style entfernen).
    const clamped = Math.min(200, Math.max(50, Math.round(fontScale)));
    if (clamped === 100) {
      el.style.fontSize = "";
    } else {
      el.style.fontSize = `${clamped}%`;
    }
  }, [fontScale]);

  useEffect(() => {
    document.documentElement.dataset.reducedMotion = reducedMotion
      ? "true"
      : "false";
  }, [reducedMotion]);

  useEffect(() => {
    document.documentElement.dataset.glassLevel = glassLevel;
  }, [glassLevel]);

  const setTheme = useCallback((mode: ThemeMode) => {
    setThemeState(mode);
    try {
      localStorage.setItem(THEME_KEY, mode);
    } catch {
      /* Persistenz-Fehler ist nicht fatal — Session bleibt funktional. */
    }
  }, []);

  const value = useMemo(
    () => ({ theme, setTheme, resolvedTheme }),
    [theme, setTheme, resolvedTheme],
  );

  return (
    <ThemeContext.Provider value={value}>
      {children}
      <CactusCursor />
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    // Lauter Fehler statt stiller Default (§06): Provider fehlt im Baum.
    throw new Error(
      "useTheme muss innerhalb von <ThemeProvider> verwendet werden",
    );
  }
  return ctx;
}
