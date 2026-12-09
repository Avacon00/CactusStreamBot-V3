/**
 * Button (§08, CONVENTIONS §4.3):
 * - Eine dominante Hauptaktion pro Region (variant "default"); Utility = outline/ghost;
 *   Gefahr = destructive mit eindeutiger Bedeutung.
 * - busy: Label bleibt sichtbar, Spinner + aria-busy, Doppelausführung sofort gesperrt.
 */

import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cn } from "@/lib/utils";
import { Spinner } from "./spinner";

type ButtonVariant = "default" | "secondary" | "outline" | "ghost" | "destructive";
type ButtonSize = "sm" | "default" | "lg" | "page" | "icon";

const variantClasses: Record<ButtonVariant, string> = {
  default: "bg-primary text-primary-foreground hover:bg-primary-hover",
  secondary: "bg-secondary text-secondary-foreground hover:bg-secondary/80",
  outline: "border border-border bg-card hover:bg-secondary/60",
  ghost: "bg-transparent hover:bg-secondary/60",
  destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: "h-8 px-3 text-[length:13px] rounded-lg gap-1.5",
  default: "h-9 px-3.5 text-[length:13.5px] rounded-lg gap-1.5",
  lg: "h-10 px-4 text-sm rounded-lg gap-2",
  /** Seitenkopf-Aktionen im Nightbot-Maßstab: 36 px, 8 px Radius. */
  page: "h-9 px-3.5 text-[length:13.5px] rounded-lg gap-1.5",
  icon: "h-8 w-8 rounded-lg",
};

export interface ButtonProps extends React.ComponentProps<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Label bleibt sichtbar, Spinner + aria-busy, sofortige Doppelausführungssperre (§08). */
  busy?: boolean;
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = "default", size = "default", busy = false, disabled, asChild = false, children, ...props },
  ref,
) {
  const Comp = asChild ? Slot : "button";
  return (
    <Comp
      ref={ref}
      className={cn(
        "inline-flex items-center justify-center whitespace-nowrap font-medium",
        "transition-[color,background-color,border-color,box-shadow,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
        "active:scale-[0.97] disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100",
        "disabled:pointer-events-none disabled:opacity-50",
        variantClasses[variant],
        sizeClasses[size],
        className,
      )}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...props}
    >
      {/* asChild: Radix-Slot verlangt GENAU ein Kind — ein Spinner daneben
          (auch als null) ließ jede <Button asChild><Link/></Button> mit
          „Slot failed to slot onto its children" abstürzen (Befund 16.11.2026,
          Einstellungen → Song-Wünsche). Links haben keinen busy-Zustand. */}
      {asChild ? (
        children
      ) : (
        <>
          {busy ? <Spinner size={size === "sm" ? 13 : 15} /> : null}
          {children}
        </>
      )}
    </Comp>
  );
});

/** Für asChild-Links (z. B. <Button asChild><a …/></Button>). */
export function buttonVariants(variant: ButtonVariant = "default", size: ButtonSize = "default"): string {
  return cn(
    "inline-flex items-center justify-center whitespace-nowrap font-medium",
    "transition-[color,background-color,border-color,box-shadow,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
    "active:scale-[0.97] disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100",
    "disabled:pointer-events-none disabled:opacity-50",
    variantClasses[variant],
    sizeClasses[size],
  );
}
