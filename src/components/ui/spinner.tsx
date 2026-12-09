import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SpinnerProps extends React.ComponentProps<"svg"> {
  size?: number;
}

/** Ladeindikator — von Buttons (busy) und Ladezuständen verwendet. */
export function Spinner({ size = 16, className, ...props }: SpinnerProps): React.JSX.Element {
  return (
    <Loader2
      aria-hidden="true"
      width={size}
      height={size}
      className={cn("animate-spin", className)}
      {...props}
    />
  );
}
