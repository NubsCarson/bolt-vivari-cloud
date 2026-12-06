import { useRef, useState } from "react";
import { ArrowUp, ChevronDown, Crosshair, ImagePlus, Square, Wand2, X } from "lucide-react";
import {
  ALLOWED_IMAGE_ATTACHMENT_MEDIA_TYPES,
  MAX_CHAT_IMAGE_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENT_BYTES,
  type EnhancePromptResponse,
  type FreeStarterStatus,
  type ImageAttachment,
  type ImageAttachmentMediaType,
  type SubscriptionTier,
  type VivariSelectedElement,
} from "@repo/contracts";
import { Button, Input, Popover, Separator, Spinner, Textarea } from "@repo/ui";
import {
  getPuterPreset,
  isPuterPresetId,
  PUTER_MODEL_PRESETS,
} from "../lib/puter-ai.ts";
import type { LaneSelection, PuterAuthState } from "../state/platform-store.ts";

export interface PromptComposerProps {
  readonly lane: LaneSelection;
  readonly tier: SubscriptionTier;
  readonly busy: boolean;
  readonly disabled?: boolean;
  readonly busyEnhance?: boolean;
  readonly placeholder: string;
  readonly compact?: boolean;
  readonly freeStarter?: FreeStarterStatus | null;
  readonly puter?: PuterAuthState;
  readonly hybridFreeEnabled?: boolean;
  readonly usingFreeStarter?: boolean;
  readonly onConnectPuter?: () => void;
  readonly selectedElement?: VivariSelectedElement | null;
  readonly onClearSelectedElement?: () => void;
  readonly onLaneChange: (lane: LaneSelection) => void;
  readonly onSubmit: (prompt: string, attachments?: readonly ImageAttachment[]) => void;
  readonly onEnhance?: (prompt: string) => Promise<EnhancePromptResponse | null>;
  readonly onStop?: () => void;
}

const LANE_OPTIONS: ReadonlyArray<{
  readonly value: LaneSelection;
  readonly label: string;
  readonly detail: string;
}> = [
  { value: "auto", label: "Auto", detail: "Smart cloud routing" },
  { value: "fast", label: "Fast", detail: "Quick questions and edits" },
  { value: "frontier_code", label: "Frontier", detail: "Build and revise apps" },
  { value: "reasoning", label: "Reasoning", detail: "Extended thinking (Scale)" },
];

function laneDisplayName(
  lane: LaneSelection,
  tier: SubscriptionTier,
  freeStarter: FreeStarterStatus | null | undefined,
  puter: PuterAuthState | undefined,
  usingFreeStarter: boolean,
): string {
  if (lane === "free_starter") {
    return freeStarter
      ? `Free Starter (${freeStarter.remainingToday}/${freeStarter.dailyLimit})`
      : "Free Starter";
  }
  if (isPuterPresetId(lane)) {
    return getPuterPreset(lane).shortLabel;
  }
  if (lane === "auto") {
    if (tier === "free" && puter?.signedIn) {
      return "Puter Auto";
    }
    if (usingFreeStarter && freeStarter) {
      return `Free Starter (${freeStarter.remainingToday}/${freeStarter.dailyLimit})`;
    }
  }
  return LANE_OPTIONS.find((item) => item.value === lane)?.label ?? "Auto";
}

function isAllowedMediaType(value: string): value is ImageAttachmentMediaType {
  return (ALLOWED_IMAGE_ATTACHMENT_MEDIA_TYPES as readonly string[]).includes(value);
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("Could not read image file."));
      }
    };
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.readAsDataURL(file);
  });
}

function AttachmentStrip({
  attachments,
  onRemove,
}: {
  readonly attachments: readonly ImageAttachment[];
  readonly onRemove: (id: string) => void;
}) {
  if (attachments.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 pb-1">
      {attachments.map((item) => {
        const key = item.id ?? `${item.name}:${item.dataUrl.slice(0, 48)}`;
        return (
          <div
            key={key}
            className="inline-flex items-center gap-2 rounded-lg border border-border bg-muted/50 py-1 pr-2 pl-1.5 text-xs text-foreground"
          >
            <img src={item.dataUrl} alt={item.name} className="size-7 rounded object-cover" />
            <span className="max-w-28 truncate">{item.name}</span>
            <button
              type="button"
              aria-label={`Remove ${item.name}`}
              onClick={() => onRemove(key)}
              className="inline-flex size-4 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

function LanePickerPopover({
  lane,
  tier,
  canUseReasoning,
  freeStarter,
  puter,
  hybridFreeEnabled,
  usingFreeStarter,
  onConnectPuter,
  onLaneChange,
}: {
  readonly lane: LaneSelection;
  readonly tier: SubscriptionTier;
  readonly canUseReasoning: boolean;
  readonly freeStarter?: FreeStarterStatus | null;
  readonly puter?: PuterAuthState;
  readonly hybridFreeEnabled: boolean;
  readonly usingFreeStarter: boolean;
  readonly onConnectPuter?: () => void;
  readonly onLaneChange: (lane: LaneSelection) => void;
}) {
  const showFreeSection = Boolean(hybridFreeEnabled || puter?.signedIn || freeStarter?.enabled);
  const starterAvailable = Boolean(
    freeStarter?.enabled && !freeStarter.globalExhausted && freeStarter.remainingToday > 0,
  );
  const triggerText = laneDisplayName(lane, tier, freeStarter, puter, usingFreeStarter);

  return (
    <Popover
      triggerLabel="Select model lane"
      triggerClassName="h-8 max-w-44 rounded-lg border-transparent bg-transparent px-2 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-foreground"
      contentClassName="w-64 p-1.5"
      trigger={
        <>
          <span className="truncate">{triggerText}</span>
          <ChevronDown className="size-3 shrink-0 opacity-70" aria-hidden="true" />
        </>
      }
    >
      {(close) => (
        <div className="flex flex-col gap-0.5">
          {showFreeSection && (
            <>
              <span className="px-2.5 pt-1 pb-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                Free AI ($0)
              </span>
              {freeStarter?.enabled && (
                <button
                  type="button"
                  disabled={!starterAvailable}
                  onClick={() => {
                    onLaneChange("free_starter");
                    close();
                  }}
                  className={`flex flex-col rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                    lane === "free_starter" || (lane === "auto" && usingFreeStarter)
                      ? "bg-accent text-foreground"
                      : "text-foreground hover:bg-accent/60"
                  } disabled:cursor-not-allowed disabled:opacity-45`}
                >
                  <span className="font-medium">
                    Free Starter ({freeStarter.remainingToday}/{freeStarter.dailyLimit} left today)
                  </span>
                  <span className="text-muted-foreground">
                    {freeStarter.globalExhausted
                      ? "Daily shared pool reached"
                      : starterAvailable
                        ? "Instant text & code · Zero popups"
                        : "Daily starter turns used"}
                  </span>
                </button>
              )}

              {PUTER_MODEL_PRESETS.map((preset) => {
                const active =
                  lane === preset.id ||
                  (lane === "auto" && tier === "free" && puter?.signedIn && preset.id === "puter_auto");
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      onLaneChange(preset.id);
                      close();
                    }}
                    className={`flex flex-col rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                      active ? "bg-accent text-foreground" : "text-foreground hover:bg-accent/60"
                    }`}
                  >
                    <span className="font-medium">{preset.label}</span>
                    <span className="text-muted-foreground">
                      {puter?.signedIn
                        ? preset.description
                        : "Connect free Puter account · Unlimited"}
                    </span>
                  </button>
                );
              })}

              {!puter?.signedIn && onConnectPuter && (
                <button
                  type="button"
                  onClick={() => {
                    close();
                    onConnectPuter();
                  }}
                  className="mt-0.5 rounded-md border border-border/80 bg-background/70 px-2.5 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-accent"
                >
                  Connect Puter account (Free) →
                </button>
              )}

              <Separator className="my-1" />
              <span className="px-2.5 pt-0.5 pb-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                Cloud Plans (Pro / Scale)
              </span>
            </>
          )}

          {LANE_OPTIONS.map((opt) => {
            const locked = opt.value === "reasoning" && !canUseReasoning;
            const active =
              lane === opt.value &&
              !(opt.value === "auto" && (usingFreeStarter || (tier === "free" && puter?.signedIn)));
            return (
              <button
                key={opt.value}
                type="button"
                disabled={locked}
                onClick={() => {
                  onLaneChange(opt.value);
                  close();
                }}
                className={`flex flex-col rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                  active ? "bg-accent text-foreground" : "text-foreground hover:bg-accent/60"
                } disabled:cursor-not-allowed disabled:opacity-45`}
              >
                <span className="font-medium">{opt.label}</span>
                <span className="text-muted-foreground">{opt.detail}</span>
              </button>
            );
          })}
        </div>
      )}
    </Popover>
  );
}

function SelectedElementChip({
  selectedElement,
  onClear,
}: {
  readonly selectedElement: VivariSelectedElement | null;
  readonly onClear?: () => void;
}) {
  if (!selectedElement) return null;
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/50 px-2.5 py-1.5 text-xs">
      <span className="inline-flex min-w-0 items-center gap-1.5 text-foreground">
        <Crosshair className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="font-mono font-medium">Target: &lt;{selectedElement.tagName}&gt;</span>
        {selectedElement.textSnippet.trim() && (
          <span className="truncate text-muted-foreground">
            &ldquo;{selectedElement.textSnippet.trim().slice(0, 48)}&rdquo;
          </span>
        )}
      </span>
      {onClear && (
        <button
          type="button"
          aria-label="Clear selected element"
          onClick={onClear}
          className="inline-flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="size-3" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function PromptComposer({
  lane,
  tier,
  busy,
  disabled = false,
  busyEnhance = false,
  placeholder,
  compact = false,
  freeStarter = null,
  puter,
  hybridFreeEnabled = false,
  usingFreeStarter = false,
  onConnectPuter,
  selectedElement = null,
  onClearSelectedElement,
  onLaneChange,
  onSubmit,
  onEnhance,
  onStop,
}: PromptComposerProps) {
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<readonly ImageAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const canUseReasoning = tier === "scale";

  const addImageFiles = async (fileList: FileList | readonly File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;
    if (usingFreeStarter) {
      setAttachmentError("Image uploads require Pro ($20/mo) or BYOK. Free Starter is text & code only.");
      return;
    }
    setAttachmentError(null);
    const next: ImageAttachment[] = [...attachments];

    for (const file of incoming) {
      if (next.length >= MAX_CHAT_IMAGE_ATTACHMENTS) {
        setAttachmentError(`Up to ${MAX_CHAT_IMAGE_ATTACHMENTS} images per message.`);
        break;
      }
      if (!isAllowedMediaType(file.type)) {
        setAttachmentError("Only PNG, JPEG, or WebP images are supported.");
        continue;
      }
      if (file.size > MAX_IMAGE_ATTACHMENT_BYTES) {
        setAttachmentError(`"${file.name}" exceeds the 2 MB image limit.`);
        continue;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        next.push({
          id: `img-${Date.now()}-${next.length}-${file.name}`,
          name: file.name || "screenshot.png",
          mediaType: file.type,
          dataUrl,
        });
      } catch {
        setAttachmentError(`Could not read "${file.name}".`);
      }
    }
    setAttachments(next);
  };

  const removeAttachment = (targetKey: string) => {
    setAttachments((prev) =>
      prev.filter((item) => (item.id ?? `${item.name}:${item.dataUrl.slice(0, 48)}`) !== targetKey),
    );
    setAttachmentError(null);
  };

  const submitNow = () => {
    const clean = draft.trim();
    if (!clean || disabled || busy) return;
    const outgoingAttachments = attachments.length > 0 ? [...attachments] : undefined;
    const snippet = selectedElement?.textSnippet.trim() ?? "";
    const outgoingPrompt = selectedElement
      ? `[Target element: ${selectedElement.selector} (<${selectedElement.tagName}>)${snippet ? ` "${snippet}"` : ""}]\n\n${clean}`
      : clean;
    setDraft("");
    setAttachments([]);
    setAttachmentError(null);
    if (selectedElement) {
      onClearSelectedElement?.();
    }
    onSubmit(outgoingPrompt, outgoingAttachments);
  };

  const triggerEnhance = async () => {
    if (!onEnhance || disabled || busy || busyEnhance || draft.trim().length === 0) return;
    const res = await onEnhance(draft);
    if (res?.enhancedPrompt) {
      setDraft(res.enhancedPrompt);
    }
  };

  return (
    <form
      data-vt="composer"
      onDragOver={(event) => {
        event.preventDefault();
        if (!dragActive) setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragActive(false);
        if (event.dataTransfer.files.length > 0) {
          void addImageFiles(event.dataTransfer.files);
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        submitNow();
      }}
      className={`flex flex-col gap-2 rounded-xl border bg-card p-3 transition-colors focus-within:border-foreground/30 ${
        dragActive ? "border-foreground/50 bg-accent/40" : "border-border"
      }`}
    >
      <AttachmentStrip attachments={attachments} onRemove={removeAttachment} />

      <SelectedElementChip
        selectedElement={selectedElement}
        onClear={onClearSelectedElement}
      />

      {attachmentError && (
        <p role="alert" className="px-1 text-xs text-destructive">
          {attachmentError}
        </p>
      )}

      <Textarea
        id={compact ? "studio-prompt-input" : "home-prompt-input"}
        name="prompt"
        aria-label="Ask or describe what to build"
        placeholder={placeholder}
        value={draft}
        rows={compact ? 2 : 3}
        disabled={disabled || busy}
        onChange={(event) => setDraft(event.target.value)}
        onPaste={(event) => {
          const files = event.clipboardData?.files;
          if (files && files.length > 0) {
            const images = Array.from(files).filter((f) => f.type.startsWith("image/"));
            if (images.length > 0) {
              event.preventDefault();
              void addImageFiles(images);
            }
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submitNow();
          }
        }}
        className="resize-none border-none bg-transparent px-1 py-0.5 text-sm shadow-none focus-visible:ring-0"
      />

      <div className="flex items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-1">
          <Input
            ref={fileInputRef}
            id={compact ? "studio-image-upload" : "home-image-upload"}
            name="attachments"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            aria-label="Upload screenshot or image"
            className="sr-only"
            onChange={(event) => {
              if (event.target.files) {
                void addImageFiles(event.target.files);
                event.target.value = "";
              }
            }}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Attach image"
            title={
              usingFreeStarter
                ? "Image uploads require Pro ($20/mo) or BYOK — Free Starter supports text & code only"
                : "Attach screenshot or image"
            }
            disabled={
              disabled ||
              busy ||
              usingFreeStarter ||
              attachments.length >= MAX_CHAT_IMAGE_ATTACHMENTS
            }
            onClick={() => fileInputRef.current?.click()}
            className="size-8 rounded-lg text-muted-foreground hover:text-foreground"
          >
            <ImagePlus className="size-4" aria-hidden="true" />
          </Button>

          {onEnhance && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Enhance prompt"
              title="Enhance prompt"
              disabled={disabled || busy || busyEnhance || draft.trim().length === 0}
              onClick={() => void triggerEnhance()}
              className="h-8 gap-1.5 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              {busyEnhance ? (
                <Spinner size="sm" aria-hidden />
              ) : (
                <Wand2 className="size-3.5" aria-hidden="true" />
              )}
              <span className={compact ? "hidden sm:inline" : undefined}>Enhance</span>
            </Button>
          )}

          <LanePickerPopover
            lane={lane}
            tier={tier}
            canUseReasoning={canUseReasoning}
            freeStarter={freeStarter}
            puter={puter}
            hybridFreeEnabled={hybridFreeEnabled}
            usingFreeStarter={usingFreeStarter}
            onConnectPuter={onConnectPuter}
            onLaneChange={onLaneChange}
          />
        </div>

        <div className="flex items-center gap-1.5">
          {busy && onStop ? (
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Stop generation"
              onClick={onStop}
              className="size-8 rounded-full"
            >
              <Square className="size-3" aria-hidden="true" />
            </Button>
          ) : (
            <Button
              type="submit"
              variant="primary"
              size="icon"
              disabled={disabled || draft.trim().length === 0 || busy}
              aria-label="Send prompt"
              className="size-8 rounded-full"
            >
              <ArrowUp className="size-4" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
