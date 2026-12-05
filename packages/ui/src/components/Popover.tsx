import { type ReactNode, useId, useState } from "react";
import { cn, focusRing } from "../lib/cn.ts";

export interface PopoverProps {
  /** Trigger label or custom visual contents inside the trigger button. */
  readonly trigger?: ReactNode;
  /** Accessible label for the trigger button when the trigger is compact or icon-only. */
  readonly triggerLabel?: string;
  /** Optional class on the trigger button. */
  readonly triggerClassName?: string;
  /** Optional class on the floating popover panel. */
  readonly contentClassName?: string;
  /** Popover menu body or render callback receiving a `close` helper. */
  readonly children?: ReactNode | ((close: () => void) => ReactNode);
}

/** A lightweight top-layer menu backed by the native HTML Popover API with graceful fallback. */
export function Popover({
  trigger = "Menu",
  triggerLabel = "Open menu",
  triggerClassName,
  contentClassName,
  children,
}: PopoverProps) {
  const panelId = useId();
  const [fallbackOpen, setFallbackOpen] = useState(false);

  const supportsNativePopover =
    typeof HTMLElement !== "undefined" && Object.hasOwn(HTMLElement.prototype, "popover");

  const close = () => {
    if (supportsNativePopover) {
      const el = document.getElementById(panelId);
      el?.hidePopover();
    } else {
      setFallbackOpen(false);
    }
  };

  const body = typeof children === "function" ? children(close) : children;

  return (
    <div className="relative inline-flex">
      <button
        type="button"
        aria-label={triggerLabel}
        aria-expanded={!supportsNativePopover ? fallbackOpen : undefined}
        {...(supportsNativePopover ? { popoverTarget: panelId } : {})}
        onClick={() => {
          if (!supportsNativePopover) {
            setFallbackOpen((prev) => !prev);
          }
        }}
        className={cn(
          focusRing,
          "inline-flex items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent",
          triggerClassName,
        )}
      >
        {trigger}
      </button>
      {supportsNativePopover ? (
        <div
          id={panelId}
          {...({ popover: "auto" } as Record<string, string>)}
          className={cn(
            "m-0 mt-2 ml-auto w-64 rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-lg",
            contentClassName,
          )}
        >
          {body}
        </div>
      ) : (
        fallbackOpen && (
          <div
            id={panelId}
            className={cn(
              "absolute top-full right-0 z-50 mt-2 w-64 rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-lg",
              contentClassName,
            )}
          >
            {body}
          </div>
        )
      )}
    </div>
  );
}
