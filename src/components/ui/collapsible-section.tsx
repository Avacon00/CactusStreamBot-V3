/**
 * Einklappbarer Abschnitt im Prototyp-Look: Karte mit farbiger, ganz klickbarer Kopfzeile
 * (Fredoka-Titel, Untertitel, Pfeil) und Inhalt darunter. Der Inhalt wird nur bei
 * geöffnetem Abschnitt eingehängt, außer wenn keepMounted gesetzt ist.
 */

import * as React from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export type SectionTint = "mint" | "rosa" | "blau" | "gelb" | "lila" | "grau";

export function CollapsibleSection({
  id,
  title,
  subtitle,
  tint,
  defaultOpen = true,
  open: openProp,
  onOpenChange,
  keepMounted = false,
  headerExtra,
  headerAction,
  children,
  className,
}: {
  id: string;
  title: string;
  subtitle?: string;
  tint: SectionTint;
  defaultOpen?: boolean;
  /** Gesteuerter Zustand (optional): z. B. wenn ein Knopf außerhalb den Abschnitt öffnet. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Hält laufende Inhalte wie eine Iframe-Vorschau beim Einklappen eingehängt. */
  keepMounted?: boolean;
  /** Rechts in der Kopfzeile (z. B. Statuspille), vor dem Pfeil. */
  headerExtra?: React.ReactNode;
  /** Eigenständige Aktion neben dem Aufklappknopf. */
  headerAction?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}): React.JSX.Element {
  const [innerOpen, setInnerOpen] = React.useState(defaultOpen);
  const open = openProp ?? innerOpen;
  const setOpen = (next: boolean | ((prev: boolean) => boolean)): void => {
    const value = typeof next === "function" ? next(open) : next;
    setInnerOpen(value);
    onOpenChange?.(value);
  };
  const heading = (
    <h2 className="m-0 min-w-0 flex-1">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open || keepMounted ? `${id}-body` : undefined}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2.5 bg-[var(--tint-f)] px-4 py-2.5 text-left text-[var(--tint-i)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex min-w-0 flex-1 flex-col leading-snug">
          <span id={`${id}-title`} className="font-display text-[length:15px] font-semibold">{title}</span>
          {subtitle ? <span className="text-[length:12.5px] font-normal opacity-85">{subtitle}</span> : null}
        </span>
        {headerExtra}
        <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0 transition-transform", !open && "-rotate-90")} />
      </button>
    </h2>
  );
  return (
    <section
      id={id}
      className={cn(`tint-${tint}`, "overflow-hidden rounded-xl bg-card shadow-[0_0_0_1px_var(--border)]", className)}
      aria-labelledby={`${id}-title`}
    >
      {headerAction ? (
        <div className="flex flex-wrap items-center bg-[var(--tint-f)]">
          {heading}
          <div className="p-2 sm:pr-4">{headerAction}</div>
        </div>
      ) : heading}
      {open || keepMounted ? (
        <div id={`${id}-body`} hidden={!open} className="space-y-3 p-4">
          {children}
        </div>
      ) : null}
    </section>
  );
}
