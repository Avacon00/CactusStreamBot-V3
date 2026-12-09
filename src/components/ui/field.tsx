/**
 * Field: Label + Control + Hint + Error als Einheit (§07/§08 — lange Formulare
 * behalten sichtbare Labels und verständliche Hilfen; Fehler sind sichtbar).
 */

import * as React from "react";
import { cn } from "@/lib/utils";

export const Field = React.forwardRef<HTMLDivElement, React.ComponentProps<"div">>(function Field(
  { className, ...props },
  ref,
) {
  return <div ref={ref} className={cn("flex flex-col gap-1.5", className)} {...props} />;
});

export const FieldLabel = React.forwardRef<HTMLLabelElement, React.ComponentProps<"label">>(function FieldLabel(
  { className, ...props },
  ref,
) {
  return <label ref={ref} className={cn("text-label font-semibold leading-snug", className)} {...props} />;
});

export const FieldHint = React.forwardRef<HTMLParagraphElement, React.ComponentProps<"p">>(function FieldHint(
  { className, ...props },
  ref,
) {
  return <p ref={ref} className={cn("text-label text-muted-foreground", className)} {...props} />;
});

export const FieldError = React.forwardRef<HTMLParagraphElement, React.ComponentProps<"p">>(function FieldError(
  { className, ...props },
  ref,
) {
  return (
    // text-destructive-text (Befund 11.11.): Feldfehler sind 12–13px-Fließtext,
    // --destructive trug im Dark-Mode nur 3.66:1 auf --card.
    <p ref={ref} role="alert" className={cn("text-caption text-destructive-text", className)} {...props} />
  );
});
