import * as React from "react";
import { cn } from "@/lib/utils";

/** Ladezustand-Platzhalter (§08: sichtbare Ladevorgänge gehören zum Funktionsumfang). */
export function Skeleton({ className, ...props }: React.ComponentProps<"div">): React.JSX.Element {
  return <div aria-hidden="true" className={cn("animate-pulse rounded-md bg-muted", className)} {...props} />;
}
