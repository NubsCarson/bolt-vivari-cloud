import type { ComponentProps } from "react";
import { cn, focusRing } from "../lib/cn.ts";

export type SelectProps = ComponentProps<"select">;

/** A native dropdown selector styled with design system tokens. */
export function Select({ className, children, ...props }: SelectProps) {
  return (
    <select
      className={cn(
        focusRing,
        "h-8 rounded-md border border-input bg-background px-2.5 text-xs font-medium text-foreground transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
}
