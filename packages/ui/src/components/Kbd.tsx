import type { ComponentProps } from "react";
import { cn } from "../lib/cn.ts";

export type KbdProps = ComponentProps<"kbd">;

/** A monochrome keyboard shortcut keycap rendered in monospace. */
export function Kbd({ className, ...props }: KbdProps) {
  return (
    <kbd
      className={cn(
        "inline-flex items-center justify-center rounded-md border border-border bg-surface-elevated px-1.5 py-0.5 font-mono text-xs leading-none font-medium text-muted-foreground shadow-control",
        className,
      )}
      {...props}
    />
  );
}
