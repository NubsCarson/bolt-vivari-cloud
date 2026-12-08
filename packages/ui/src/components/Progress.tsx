import type { ComponentProps } from "react";
import * as ProgressPrimitive from "@radix-ui/react-progress";
import { cn } from "../lib/cn.ts";

export type ProgressProps = Omit<ComponentProps<typeof ProgressPrimitive.Root>, "children"> & {
  /** How much is done, from 0 to `max`; leave out while the amount is unknown. */
  value?: number | null;
  /** The value that means done. */
  max?: number;
};

/** A bar for work whose length is known. Name it with `aria-label`. */
export function Progress({ value, max = 100, className, ...props }: ProgressProps) {
  // Radix reads a value outside 0 to `max` as unknown, so it is given the one the bar shows.
  const safeMax = max > 0 ? max : 100;
  const done = value == null ? null : max > 0 ? Math.min(Math.max(value, 0), max) : 0;
  const ratio = done === null || max <= 0 ? 0 : done / max;
  return (
    <ProgressPrimitive.Root value={done} max={safeMax} className={cn("h-2 w-full overflow-hidden rounded-full border border-border bg-background/80 shadow-inset", className)} {...props}>
      <ProgressPrimitive.Indicator
        className={cn("size-full origin-left rounded-full bg-primary transition-transform", done === null && "animate-pulse")}
        style={done === null ? undefined : { transform: `scaleX(${ratio})` }}
      />
    </ProgressPrimitive.Root>
  );
}
