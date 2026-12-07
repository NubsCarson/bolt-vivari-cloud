import { type ReactNode, useId } from "react";
import { X } from "lucide-react";
import { cn, focusRing } from "../lib/cn.ts";

export interface NativeDialogProps {
  /** Controls whether the native `<dialog>` is open in the top layer. */
  readonly open: boolean;
  /** Invoked when the dialog is dismissed via Escape, backdrop click, or close button. */
  readonly onOpenChange: (open: boolean) => void;
  /** Visible heading announced as the modal's accessible name. */
  readonly title: string;
  /** Optional subtitle rendered under the dialog heading. */
  readonly description?: string;
  /** Accessible name for the close button. */
  readonly closeLabel?: string;
  /** Optional extra classes on the `<dialog>` surface. */
  readonly className?: string;
  /** Modal body contents. */
  readonly children: ReactNode;
}

function isPointerOutside(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

/** A native HTML `<dialog>` modal opened via `showModal()` with top-layer focus containment and scroll isolation. */
export function NativeDialog({
  open,
  onOpenChange,
  title,
  description,
  closeLabel = "Close",
  className,
  children,
}: NativeDialogProps) {
  const titleId = useId();
  const descriptionId = useId();

  const attachDialog = (node: HTMLDialogElement | null) => {
    if (!node) return;
    if (open) {
      if (!node.open) {
        if (typeof node.showModal === "function") {
          node.showModal();
        } else {
          node.setAttribute("open", "");
        }
      }
    } else if (node.open) {
      if (typeof node.close === "function") {
        node.close();
      } else {
        node.removeAttribute("open");
      }
    }

    const onClose = () => {
      node.returnValue = "";
      onOpenChange(false);
    };

    let pressedOutside = false;
    const onPointerDown = (event: PointerEvent) => {
      pressedOutside = isPointerOutside(event, node);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutside && isPointerOutside(event, node)) {
        if (typeof node.close === "function") {
          node.close();
        } else {
          onOpenChange(false);
        }
      }
      pressedOutside = false;
    };

    node.addEventListener("close", onClose);
    const needsLightDismissFallback = typeof HTMLDialogElement === "undefined" || !("closedBy" in HTMLDialogElement.prototype);
    if (needsLightDismissFallback) {
      node.addEventListener("pointerdown", onPointerDown);
      node.addEventListener("pointerup", onPointerUp);
    }

    return () => {
      node.removeEventListener("close", onClose);
      if (needsLightDismissFallback) {
        node.removeEventListener("pointerdown", onPointerDown);
        node.removeEventListener("pointerup", onPointerUp);
      }
    };
  };

  if (!open) return null;

  return (
    <dialog
      ref={attachDialog}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      {...({ closedby: "any" } as Record<string, string>)}
      data-obsidian="glass"
      className={cn(
        "m-auto w-[min(92vw,42rem)] max-h-[88dvh] overflow-y-auto rounded-xl border border-border bg-popover p-6 text-popover-foreground shadow-elevated",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-4 border-b border-border pb-4">
        <div className="flex flex-col gap-1">
          <h1 id={titleId} className="text-lg leading-tight font-semibold tracking-tight text-foreground">
            {title}
          </h1>
          {description && (
            <p id={descriptionId} className="text-sm text-muted-foreground">
              {description}
            </p>
          )}
        </div>
        <button
          type="button"
          aria-label={closeLabel}
          onClick={() => onOpenChange(false)}
          className={cn(
            focusRing,
            "inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-transparent text-muted-foreground transition-colors hover:border-border hover:bg-surface-elevated hover:text-foreground hover:shadow-control",
          )}
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
      <div className="pt-4">{children}</div>
    </dialog>
  );
}
