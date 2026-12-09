/**
 * Badge + StatusBadge (§08: Auswahl/Status nie ausschließlich durch Farbe —
 * StatusBadge zeigt immer Icon + Text).
 */

import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CircleSlash,
  Info,
  Loader2,
  XCircle,
} from "lucide-react";
import type { ConnectionState } from "@cactus/contracts";
import { cn } from "@/lib/utils";

type BadgeVariant = "neutral" | "info" | "success" | "warning" | "danger" | "outline";

const badgeClasses: Record<BadgeVariant, string> = {
  neutral: "tint-grau bg-[var(--tint-f)] text-[var(--tint-i)]",
  info: "tint-blau bg-[var(--tint-f)] text-[var(--tint-i)]",
  success: "tint-mint bg-[var(--tint-f)] text-[var(--tint-i)]",
  warning: "tint-gelb bg-[var(--tint-f)] text-[var(--tint-i)]",
  danger: "tint-rosa bg-[var(--tint-f)] text-[var(--tint-i)]",
  outline: "border border-border bg-card text-muted-foreground",
};

export interface BadgeProps extends React.ComponentProps<"span"> {
  variant?: BadgeVariant;
}

export function Badge({ className, variant = "neutral", ...props }: BadgeProps): React.JSX.Element {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-meta font-semibold",
        badgeClasses[variant],
        className,
      )}
      {...props}
    />
  );
}

export type StatusBadgeStatus = "neutral" | "info" | "success" | "warning" | "danger" | "checking";

const statusIcon: Record<StatusBadgeStatus, React.ComponentType<{ className?: string }>> = {
  neutral: CircleSlash,
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  danger: XCircle,
  checking: Loader2,
};

const statusToBadge: Record<StatusBadgeStatus, BadgeVariant> = {
  neutral: "neutral",
  info: "info",
  success: "success",
  warning: "warning",
  danger: "danger",
  checking: "info",
};

export interface StatusBadgeProps extends React.ComponentProps<"span"> {
  status: StatusBadgeStatus;
  label: string;
}

/** Immer Icon + Text — Status nie ausschließlich durch Farbe ausdrücken (§08). */
export function StatusBadge({ status, label, className, ...props }: StatusBadgeProps): React.JSX.Element {
  const Icon = statusIcon[status];
  return (
    <Badge variant={statusToBadge[status]} className={className} {...props}>
      <Icon className={cn("size-3.5", status === "checking" && "animate-spin")} aria-hidden="true" />
      <span>{label}</span>
    </Badge>
  );
}

/**
 * Verbindungszustand → Badge-Status + i18n-Key-Suffix.
 * Nicht konfiguriert / Prüfung läuft / verbunden / eingeschränkt fallen NICHT
 * in einen gemeinsamen Grünpunkt (§07).
 */
export function connectionBadgeStatus(state: ConnectionState): StatusBadgeStatus {
  switch (state) {
    case "connected":
      return "success";
    case "checking":
    case "reconnecting":
      return "checking";
    case "degraded":
      return "warning";
    case "error":
      return "danger";
    case "disconnected":
      return "danger";
    case "not-configured":
      return "neutral";
  }
}
