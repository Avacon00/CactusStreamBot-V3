/**
 * Alert (§08): Fehler sind sichtbar, verständlich und wiederholbar —
 * nicht ausschließlich console.error.
 */

import * as React from "react";
import { AlertTriangle, CheckCircle2, Info, XCircle } from "lucide-react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

type AlertVariant = "info" | "success" | "warning" | "destructive";

const variantClasses: Record<AlertVariant, string> = {
  info: "border-chart-2/40 bg-chart-2/10",
  success: "border-success/40 bg-success/10",
  warning: "border-warning/40 bg-warning/10",
  destructive: "border-destructive/40 bg-destructive/10",
};

const variantIcon: Record<AlertVariant, React.ComponentType<{ className?: string }>> = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  destructive: XCircle,
};

export interface AlertProps extends React.ComponentProps<"div"> {
  variant?: AlertVariant;
  /** Optionaler Retry — Fehler müssen wiederholbar sein (§08). */
  onRetry?: () => void;
  retryLabel?: string;
}

export const Alert = React.forwardRef<HTMLDivElement, AlertProps>(function Alert(
  { className, variant = "info", children, onRetry, retryLabel, ...props },
  ref,
) {
  // Default-Label übersetzen statt hartkodiert deutsch (Befund 11.11.): eine
  // geteilte UI-Primitive mit deutschem Default zeigt im EN-UI Deutsch, sobald
  // ein Aufrufer das Label weglässt. Sicher: Alerts rendern nur unter <App>,
  // und App hängt unter dem LanguageProvider (main.tsx).
  const { t } = useI18n();
  const label = retryLabel ?? t("common.retry");
  const Icon = variantIcon[variant];
  return (
    <div
      ref={ref}
      role={variant === "destructive" ? "alert" : "status"}
      className={cn("flex items-start gap-3 rounded-2xl border p-3.5", variantClasses[variant], className)}
      {...props}
    >
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div className="flex-1 space-y-1">{children}</div>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 rounded-md border border-border px-2 py-1 text-caption hover:bg-secondary/60"
        >
          {label}
        </button>
      ) : null}
    </div>
  );
});

