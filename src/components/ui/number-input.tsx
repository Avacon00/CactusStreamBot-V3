import * as React from "react";
import { Input, type InputProps } from "@/components/ui/input";

/**
 * Zahlenfeld, das beim Tippen stehen lässt, was man tippt. Ein Feld, das jeden Tastendruck sofort auf seine Grenzen
 * zurückbiegt, lässt sich nicht leeren: „30“ löschen ergab „1“, die nächste „5“ dann „15“ (Live-Probe 08.12.2026).
 *
 * `onValueChange` kommt nur bei einer lesbaren Zahl; begrenzen darf der Aufrufer. Beim Verlassen zeigt das Feld
 * wieder den gespeicherten Wert.
 */
export function NumberInput({
  value,
  onValueChange,
  onBlur,
  ...props
}: Omit<InputProps, "type" | "value" | "onChange"> & {
  value: number | string;
  onValueChange: (value: number) => void;
}): React.JSX.Element {
  const [typed, setTyped] = React.useState<string | null>(null);
  return (
    <Input
      {...props}
      type="number"
      value={typed ?? value}
      onChange={(event) => {
        setTyped(event.target.value);
        const next = event.target.valueAsNumber;
        if (Number.isFinite(next)) onValueChange(next);
      }}
      onBlur={(event) => {
        setTyped(null);
        onBlur?.(event);
      }}
    />
  );
}
