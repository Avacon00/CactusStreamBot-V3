/** Kürzel-Hilfe: zeigt alle Tastenkürzel; Strg und Cmd gelten gleich. */

import * as React from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useI18n } from "@/i18n";
import { HOTKEYS, type HotkeyDef } from "@/lib/hotkeys";

function keysOf(def: HotkeyDef): string[] {
  const keys: string[] = [];
  if (def.mod) keys.push("Strg/Cmd");
  if (def.shift) keys.push("Umschalt");
  keys.push(def.key === "?" || def.key === "," ? def.key : def.key.toUpperCase());
  return keys;
}

export function ShortcutHelp({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }): React.JSX.Element {
  const { t, lang } = useI18n();
  // Die Seiten 1–9 stehen als eine Zeile; alle anderen einzeln.
  const rows = HOTKEYS.filter((h) => h.id !== "page2" && !/^page[3-9]$/.test(h.id));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("hotkeys.title")}</DialogTitle>
          <DialogDescription>{t("hotkeys.description")}</DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-2 overflow-y-auto">
          {rows.map((def) => {
            const keys = keysOf(def).map((k) => (k === "Umschalt" && lang === "en" ? "Shift" : k === "Strg/Cmd" && lang === "en" ? "Ctrl/Cmd" : k));
            const label = def.id === "page1" ? t("hotkeys.pages") : t(def.labelKey);
            const combo = def.id === "page1" ? [keys[0] ?? "", "1–9"] : keys;
            return (
              <li key={def.id} className="flex items-center justify-between gap-4 text-sm">
                <span>{label}</span>
                <span className="flex shrink-0 items-center gap-1">
                  {combo.map((k) => (
                    <kbd key={k} className="rounded-md border border-border bg-field px-1.5 py-0.5 font-mono text-meta">
                      {k}
                    </kbd>
                  ))}
                </span>
              </li>
            );
          })}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
