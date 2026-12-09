/**
 * EmptyState (§08): erklärt Ursache und nächste Aktion — kein totes Loch.
 */

import * as React from "react";
import { cn } from "@/lib/utils";

export interface EmptyStateProps extends React.ComponentProps<"div"> {
  icon?: React.ComponentType<{ className?: string }>;
  title: string;
  description?: string;
  /** Nächste Aktion, z. B. "Befehl anlegen". */
  action?: React.ReactNode;
  /** Kompakte Variante für Widgets/Karten. */
  compact?: boolean;
}

export function EmptyState({ icon: Icon, title, description, action, compact, className, ...props }: EmptyStateProps): React.JSX.Element {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-2 rounded-3xl border border-dashed border-border text-center",
        compact ? "p-4" : "p-8",
        className,
      )}
      {...props}
    >
      {Icon ? (
        <Icon aria-hidden="true" className={cn("text-muted-foreground/60", compact ? "size-5" : "size-8")} />
      ) : null}
      <p className={cn("font-medium", compact ? "text-caption" : "text-label")}>{title}</p>
      {description ? <p className="max-w-md text-caption text-muted-foreground">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
