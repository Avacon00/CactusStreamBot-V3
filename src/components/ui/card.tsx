import * as React from "react";
import { cn } from "@/lib/utils";

export const Card = React.forwardRef<HTMLDivElement, React.ComponentProps<"div">>(function Card(
  { className, ...props },
  ref,
) {
  return (
    <div
      ref={ref}
      data-slot="card"
      className={cn("rounded-xl border border-border bg-card text-card-foreground shadow-card", className)}
      {...props}
    />
  );
});

export const CardHeader = React.forwardRef<HTMLDivElement, React.ComponentProps<"div">>(function CardHeader(
  { className, ...props },
  ref,
) {
  return <div ref={ref} data-slot="card-header" className={cn("flex flex-col gap-1.5 p-4", className)} {...props} />;
});

export const CardTitle = React.forwardRef<HTMLHeadingElement, React.ComponentProps<"h3">>(function CardTitle(
  { className, ...props },
  ref,
) {
  return <h3 ref={ref} data-slot="card-title" className={cn("text-card-title", className)} {...props} />;
});

export const CardDescription = React.forwardRef<HTMLParagraphElement, React.ComponentProps<"p">>(
  function CardDescription({ className, ...props }, ref) {
    return <p ref={ref} className={cn("text-caption text-muted-foreground", className)} {...props} />;
  },
);

export const CardContent = React.forwardRef<HTMLDivElement, React.ComponentProps<"div">>(function CardContent(
  { className, ...props },
  ref,
) {
  return <div ref={ref} data-slot="card-content" className={cn("p-4 pt-0", className)} {...props} />;
});

