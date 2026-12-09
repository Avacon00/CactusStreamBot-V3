/**
 * Segmentierte Auswahl (Prototyp): Pillenleiste, aktive Option in der Akzentfarbe.
 * Zugänglich als radiogroup mit radio-Knöpfen nach dem ARIA-Radiogruppen-Muster: Tab erreicht nur die
 * gewählte Option, Pfeiltasten wechseln (und wählen) die Nachbarn, Pos1/Ende springen an die Ränder.
 */

import * as React from "react";
import { cn } from "@/lib/utils";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  /** Farbpunkt vor dem Namen (Farbauswahl). */
  swatch?: string;
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className,
  compact = false,
  disabled = false,
}: {
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange: (next: T) => void;
  ariaLabel: string;
  className?: string;
  /** Schmale Variante für enge Spalten: kleinere Knöpfe, Umbruch in eine zweite Zeile. */
  compact?: boolean;
  /** Gesperrt: keine Auswahl möglich (z. B. weil das Theme feste Farben hat). */
  disabled?: boolean;
}): React.JSX.Element {
  const buttons = React.useRef<Array<HTMLButtonElement | null>>([]);
  const selected = options.findIndex((option) => option.value === value);
  // Ohne passende Auswahl bleibt die Gruppe über die erste Option erreichbar.
  const tabStop = selected >= 0 ? selected : 0;

  const move = (event: React.KeyboardEvent<HTMLButtonElement>, from: number): void => {
    const last = options.length - 1;
    let target: number;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        target = from === last ? 0 : from + 1;
        break;
      case "ArrowLeft":
      case "ArrowUp":
        target = from === 0 ? last : from - 1;
        break;
      case "Home":
        target = 0;
        break;
      case "End":
        target = last;
        break;
      default:
        return;
    }
    event.preventDefault();
    const next = options[target];
    if (!next) return;
    onChange(next.value);
    buttons.current[target]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      className={cn(
        "inline-flex gap-1 rounded-lg border border-border bg-field p-1",
        compact && "flex-wrap",
        disabled && "opacity-50",
        className,
      )}
    >
      {options.map((option, index) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={index === tabStop ? 0 : -1}
            disabled={disabled}
            onKeyDown={(event) => move(event, index)}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md text-[length:13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed",
              compact ? "min-h-7 px-2.5" : "min-h-8 px-3.5",
              active
                ? "bg-primary font-semibold text-primary-foreground"
                : "font-medium text-muted-foreground hover:bg-card hover:text-foreground",
            )}
          >
            {option.swatch ? (
              <span
                aria-hidden="true"
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: option.swatch }}
              />
            ) : null}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
