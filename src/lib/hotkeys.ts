/**
 * Tastenkürzel (rein, ohne React): Liste, Abgleich mit Tastaturereignissen und die Regel,
 * wann ein Eingabefeld Tasten für sich behält.
 *
 * Strg (Windows/Linux) und Cmd (macOS) gelten gleich. Umschalt muss genau stimmen, damit
 * Strg+T nicht Strg+Umschalt+T auslöst. Einzel-Tasten wie `?` laufen nie aus Eingabefeldern heraus.
 */

export type HotkeyId =
  | "palette"
  | "help"
  | "settings"
  | "theme"
  | "streamerMode"
  | "page1"
  | "page2"
  | "page3"
  | "page4"
  | "page5"
  | "page6"
  | "page7"
  | "page8"
  | "page9";

export interface HotkeyDef {
  id: HotkeyId;
  /** `event.key` in Kleinbuchstaben (außer Sonderzeichen). */
  key: string;
  /** Strg bzw. Cmd nötig. */
  mod: boolean;
  shift: boolean;
  /** Löst auch aus, wenn ein Eingabefeld den Fokus hat. */
  inInputs: boolean;
  /** i18n-Schlüssel der Beschriftung in der Kürzel-Hilfe. */
  labelKey: string;
}

export const HOTKEYS: readonly HotkeyDef[] = [
  { id: "palette", key: "k", mod: true, shift: false, inInputs: true, labelKey: "hotkeys.palette" },
  { id: "help", key: "?", mod: false, shift: false, inInputs: false, labelKey: "hotkeys.help" },
  { id: "settings", key: ",", mod: true, shift: false, inInputs: true, labelKey: "hotkeys.settings" },
  { id: "theme", key: "t", mod: true, shift: true, inInputs: true, labelKey: "hotkeys.theme" },
  { id: "streamerMode", key: "l", mod: true, shift: true, inInputs: true, labelKey: "hotkeys.streamerMode" },
  { id: "page1", key: "1", mod: true, shift: false, inInputs: true, labelKey: "hotkeys.pageN" },
  { id: "page2", key: "2", mod: true, shift: false, inInputs: true, labelKey: "hotkeys.pageN" },
  { id: "page3", key: "3", mod: true, shift: false, inInputs: true, labelKey: "hotkeys.pageN" },
  { id: "page4", key: "4", mod: true, shift: false, inInputs: true, labelKey: "hotkeys.pageN" },
  { id: "page5", key: "5", mod: true, shift: false, inInputs: true, labelKey: "hotkeys.pageN" },
  { id: "page6", key: "6", mod: true, shift: false, inInputs: true, labelKey: "hotkeys.pageN" },
  { id: "page7", key: "7", mod: true, shift: false, inInputs: true, labelKey: "hotkeys.pageN" },
  { id: "page8", key: "8", mod: true, shift: false, inInputs: true, labelKey: "hotkeys.pageN" },
  { id: "page9", key: "9", mod: true, shift: false, inInputs: true, labelKey: "hotkeys.pageN" },
];

/** Nummer der Seite (1–9) zu einer `pageN`-Kennung, sonst null. */
export function pageIndexOf(id: HotkeyId): number | null {
  const match = /^page([1-9])$/.exec(id);
  return match ? Number(match[1]) - 1 : null;
}

interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** Eingabefelder und bearbeitbare Bereiche behalten ihre Tasten. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (target as HTMLInputElement).type;
    return !["button", "checkbox", "radio", "range", "submit", "reset", "file", "image", "color"].includes(type);
  }
  return false;
}

/**
 * Welches Kürzel (falls eines) passt zu diesem Tastendruck? Alt-Kombinationen und Tasten ohne
 * Treffer ergeben null. Das `?` kommt je nach Tastaturbelegung mit oder ohne Umschalt an;
 * deshalb zählt dort nur das erzeugte Zeichen.
 */
export function matchHotkey(event: KeyLike, typing: boolean): HotkeyDef | null {
  if (event.altKey) return null;
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  for (const def of HOTKEYS) {
    if (def.key !== key || def.mod !== mod) continue;
    if (def.mod && def.shift !== event.shiftKey) continue;
    if (typing && !def.inInputs) continue;
    return def;
  }
  return null;
}
