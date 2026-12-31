import { type ReactNode, useId, useRef, useState } from "react";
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

interface PopoverToggleEvent extends Event {
  readonly newState?: string;
}

function positionPopoverPanel(triggerEl: HTMLElement, panelEl: HTMLElement): void {
  const margin = 8;
  const gap = 8;
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;
  const triggerRect = triggerEl.getBoundingClientRect();
  const panelRect = panelEl.getBoundingClientRect();
  const panelWidth = panelRect.width > 0 ? panelRect.width : 256;
  const panelHeight = panelRect.height > 0 ? panelRect.height : 200;

  const preferRightAlign = triggerRect.left + triggerRect.width / 2 > vw / 2;
  const desiredLeft = preferRightAlign ? triggerRect.right - panelWidth : triggerRect.left;
  const maxLeft = Math.max(margin, vw - panelWidth - margin);
  const left = Math.max(margin, Math.min(desiredLeft, maxLeft));

  const fitsBelow = triggerRect.bottom + gap + panelHeight <= vh - margin;
  const fitsAbove = triggerRect.top - gap - panelHeight >= margin;
  const rawTop =
    fitsBelow || !fitsAbove
      ? triggerRect.bottom + gap
      : triggerRect.top - gap - panelHeight;
  const maxTop = Math.max(margin, vh - panelHeight - margin);
  const top = Math.max(margin, Math.min(rawTop, maxTop));

  panelEl.style.left = `${String(Math.round(left))}px`;
  panelEl.style.top = `${String(Math.round(top))}px`;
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
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [nativeOpen, setNativeOpen] = useState(false);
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

  const attachNativePanel = (node: HTMLDivElement | null) => {
    if (!node) return;
    let listeningWindow = false;
    const reposition = () => {
      if (triggerRef.current) {
        positionPopoverPanel(triggerRef.current, node);
      }
    };
    const detachWindow = () => {
      if (!listeningWindow) return;
      listeningWindow = false;
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
    const onToggle = (event: Event) => {
      const state = (event as PopoverToggleEvent).newState;
      const isOpen = state === "open";
      setNativeOpen(isOpen);
      if (isOpen) {
        reposition();
        if (!listeningWindow) {
          listeningWindow = true;
          window.addEventListener("resize", reposition);
          window.addEventListener("scroll", reposition, true);
        }
      } else {
        detachWindow();
      }
    };
    node.addEventListener("toggle", onToggle);
    return () => {
      node.removeEventListener("toggle", onToggle);
      detachWindow();
    };
  };

  const attachFallbackWrapper = (wrapper: HTMLDivElement | null) => {
    if (!wrapper || supportsNativePopover) return;
    const onPointerDown = (event: MouseEvent) => {
      if (event.target instanceof Node && !wrapper.contains(event.target)) {
        setFallbackOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setFallbackOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  };

  const body = typeof children === "function" ? children(close) : children;

  return (
    <div ref={attachFallbackWrapper} className="relative inline-flex min-w-0 has-[>button.shrink-0]:shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-label={triggerLabel}
        aria-expanded={supportsNativePopover ? nativeOpen : fallbackOpen}
        {...(supportsNativePopover ? { popoverTarget: panelId } : {})}
        onClick={() => {
          if (!supportsNativePopover) {
            setFallbackOpen((prev) => !prev);
          }
        }}
        className={cn(
          focusRing,
          "inline-flex min-w-0 items-center gap-2 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-foreground shadow-control transition-[background-color,border-color,box-shadow] hover:bg-accent",
          triggerClassName,
        )}
      >
        {trigger}
      </button>
      {supportsNativePopover ? (
        <div
          ref={attachNativePanel}
          id={panelId}
          {...({ popover: "auto" } as Record<string, string>)}
          data-obsidian="glass"
          className={cn(
            "fixed inset-auto m-0 max-h-[calc(100dvh-1rem)] w-64 overflow-y-auto rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-menu",
            contentClassName,
          )}
        >
          {body}
        </div>
      ) : (
        fallbackOpen && (
          <div
            id={panelId}
            data-obsidian="glass"
            className={cn(
              "absolute top-full right-0 z-50 mt-2 max-h-[calc(100dvh-1rem)] w-64 overflow-y-auto rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-menu",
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
