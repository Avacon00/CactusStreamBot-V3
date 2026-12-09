/**
 * Befehlspalette (Strg/Cmd+K): Eingabe plus Trefferliste, bedienbar nur mit der Tastatur.
 * Hand gebaut (Dialog + Combobox + Listbox) statt mit einer zusätzlichen Bibliothek.
 * Der Fokus bleibt im Eingabefeld; die markierte Zeile wird über `aria-activedescendant` angesagt,
 * die Trefferzahl über eine Live-Region.
 */

import * as React from "react";
import { Search } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { filterEntries, type PaletteEntry } from "@/lib/palette-entries";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: readonly PaletteEntry[];
  onSelect: (entry: PaletteEntry) => void;
}

export function CommandPalette({ open, onOpenChange, entries, onSelect }: CommandPaletteProps): React.JSX.Element {
  const { t } = useI18n();
  const [query, setQuery] = React.useState("");
  const [active, setActive] = React.useState(0);
  const listId = React.useId();
  const listRef = React.useRef<HTMLUListElement | null>(null);

  React.useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
    }
  }, [open]);

  const results = React.useMemo(() => filterEntries(entries, query), [entries, query]);
  const current = results.length === 0 ? 0 : Math.min(active, results.length - 1);
  const optionId = (index: number): string => `${listId}-opt-${index}`;

  React.useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[id="${optionId(current)}"]`)?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, results]);

  const choose = (entry: PaletteEntry | undefined): void => {
    if (!entry) return;
    onOpenChange(false);
    onSelect(entry);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (results.length > 0) setActive((current + 1) % results.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (results.length > 0) setActive((current - 1 + results.length) % results.length);
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(Math.max(0, results.length - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(results[current]);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-[20%] max-w-xl translate-y-0 gap-3 p-4">
        <DialogTitle className="sr-only">{t("palette.title")}</DialogTitle>
        <DialogDescription className="sr-only">{t("palette.description")}</DialogDescription>
        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={results.length > 0 ? optionId(current) : undefined}
            aria-label={t("palette.inputLabel")}
            placeholder={t("palette.placeholder")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            autoComplete="off"
            spellCheck={false}
            className="h-11 w-full rounded-xl border border-border bg-field pl-9 pr-10 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        <ul id={listId} role="listbox" aria-label={t("palette.listLabel")} ref={listRef} className="max-h-[50vh] overflow-y-auto">
          {results.map((entry, index) => (
            <li
              key={entry.id}
              id={optionId(index)}
              role="option"
              aria-selected={index === current}
              onMouseMove={() => setActive(index)}
              onClick={() => choose(entry)}
              className={cn(
                "flex cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm",
                index === current ? "bg-sidebar-accent font-medium" : "hover:bg-sidebar-accent/60",
              )}
            >
              <span className="min-w-0 truncate">{entry.label}</span>
              <span className="shrink-0 text-meta text-muted-foreground">{entry.hint}</span>
            </li>
          ))}
        </ul>
        <p role="status" className={results.length === 0 ? "rounded-lg border border-border p-3 text-caption text-muted-foreground" : "sr-only"}>
          {results.length === 0 ? t("palette.noResult", { query: query.trim() }) : t("palette.count", { count: results.length })}
        </p>
      </DialogContent>
    </Dialog>
  );
}
