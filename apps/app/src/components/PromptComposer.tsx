import { useRef, useState } from "react";
import { ArrowUp, AtSign, ChevronDown, Crosshair, FileCode2, ImagePlus, Square, Wand2, X } from "lucide-react";
import {
  ALLOWED_IMAGE_ATTACHMENT_MEDIA_TYPES,
  MAX_CHAT_IMAGE_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENT_BYTES,
  type ChatIntent,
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
import type { PromptDraft, UnsentPrompt } from "../state/types.ts";

export interface PromptComposerProps {
  readonly lane: LaneSelection;
  readonly tier: SubscriptionTier;
  readonly busy: boolean;
  readonly disabled?: boolean;
  readonly busyEnhance?: boolean;
  readonly placeholder: string;
  readonly compact?: boolean;
  readonly hero?: boolean;
  readonly freeStarter?: FreeStarterStatus | null;
  readonly puter?: PuterAuthState;
  readonly hybridFreeEnabled?: boolean;
  readonly usingFreeStarter?: boolean;
  readonly onConnectPuter?: () => void;
  readonly chatIntent?: ChatIntent;
  readonly onChatIntentChange?: (intent: ChatIntent) => void;
  readonly availableFiles?: readonly string[];
  readonly contextFiles?: readonly string[];
  readonly onAddContextFile?: (path: string) => void;
  readonly onRemoveContextFile?: (path: string) => void;
  readonly selectedElement?: VivariSelectedElement | null;
  readonly onClearSelectedElement?: () => void;
  readonly unsentPrompt?: UnsentPrompt | null;
  readonly onDraftChange?: (draft: PromptDraft | null) => void;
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
  { value: "auto", label: "Auto", detail: "Smart routing" },
  { value: "fast", label: "Fast", detail: "Quick edits" },
  { value: "frontier_code", label: "Frontier", detail: "Build and revise apps" },
  { value: "reasoning", label: "Reasoning", detail: "Deep thinking (Scale)" },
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
      ? `Free (${freeStarter.remainingToday}/${freeStarter.dailyLimit})`
      : "Free";
  }
  if (isPuterPresetId(lane)) {
    return getPuterPreset(lane).shortLabel;
  }
  if (lane === "auto") {
    if (tier === "free" && puter?.signedIn) {
      return "Puter Auto";
    }
    if (usingFreeStarter && freeStarter) {
      return `Free (${freeStarter.remainingToday}/${freeStarter.dailyLimit})`;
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
      triggerClassName="h-7 max-w-36 shrink-0 rounded-lg border-transparent bg-transparent px-1.5 text-xs sm:px-2 font-normal text-muted-foreground hover:bg-surface-elevated hover:text-foreground"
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
                Free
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
                    Daily free ({freeStarter.remainingToday}/{freeStarter.dailyLimit} left)
                  </span>
                  <span className="text-muted-foreground">
                    {freeStarter.globalExhausted
                      ? "Daily pool full"
                      : starterAvailable
                        ? "Text & code · Free"
                        : "Daily limit reached"}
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
                    <span className="text-muted-foreground">{preset.description}</span>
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
                  Connect Puter (Free) →
                </button>
              )}

              <Separator className="my-1" />
              <span className="px-2.5 pt-0.5 pb-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                Pro &amp; Scale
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

function ContextChipsStrip({
  contextFiles,
  onRemove,
}: {
  readonly contextFiles: readonly string[];
  readonly onRemove?: (path: string) => void;
}) {
  if (contextFiles.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {contextFiles.map((filePath) => (
        <span
          key={filePath}
          className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 py-0.5 pr-1.5 pl-2 font-mono text-xs text-foreground"
        >
          <FileCode2 className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="max-w-40 truncate">@{filePath}</span>
          {onRemove && (
            <button
              type="button"
              aria-label={`Remove context file ${filePath}`}
              onClick={() => onRemove(filePath)}
              className="inline-flex size-4 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="size-2.5" aria-hidden="true" />
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

function ContextFilePickerPopover({
  availableFiles,
  contextFiles,
  onAdd,
}: {
  readonly availableFiles: readonly string[];
  readonly contextFiles: readonly string[];
  readonly onAdd: (path: string) => void;
}) {
  const [query, setQuery] = useState("");
  const normalized = query.trim().toLowerCase();
  const candidates = availableFiles
    .filter((filePath) => !contextFiles.includes(filePath))
    .filter((filePath) => (normalized ? filePath.toLowerCase().includes(normalized) : true))
    .slice(0, 14);

  return (
    <Popover
      triggerLabel="Add file context"
      triggerClassName="size-7 shrink-0 justify-center rounded-lg border-transparent bg-transparent p-0 text-muted-foreground hover:bg-surface-elevated hover:text-foreground"
      contentClassName="w-64 p-2"
      trigger={<AtSign className="size-3.5" aria-hidden="true" />}
    >
      {(close) => (
        <div className="flex flex-col gap-1.5">
          <Input
            id="composer-context-file-search"
            name="contextFileSearch"
            aria-label="Filter files to mention"
            placeholder="Pick a file..."
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-7 text-xs"
          />
          {candidates.length === 0 ? (
            <p className="px-2 py-2 text-xs text-muted-foreground">No files available.</p>
          ) : (
            <ul className="flex max-h-44 flex-col gap-0.5 overflow-y-auto">
              {candidates.map((filePath) => (
                <li key={filePath}>
                  <button
                    type="button"
                    onClick={() => {
                      onAdd(filePath);
                      setQuery("");
                      close();
                    }}
                    className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left font-mono text-xs text-foreground hover:bg-accent"
                  >
                    <FileCode2 className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="truncate">{filePath}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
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

function ComposerToolbar({
  compact,
  hero,
  disabled,
  busy,
  busyEnhance,
  usingFreeStarter,
  attachmentsCount,
  draftHasText,
  fileInputRef,
  onPickFiles,
  availableFiles,
  contextFiles,
  onAddContextFile,
  chatIntent,
  onChatIntentChange,
  onEnhance,
  lane,
  tier,
  canUseReasoning,
  freeStarter,
  puter,
  hybridFreeEnabled,
  onConnectPuter,
  onLaneChange,
  onStop,
}: {
  readonly compact: boolean;
  readonly hero: boolean;
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly busyEnhance: boolean;
  readonly usingFreeStarter: boolean;
  readonly attachmentsCount: number;
  readonly draftHasText: boolean;
  readonly fileInputRef: React.RefObject<HTMLInputElement | null>;
  readonly onPickFiles: (files: FileList) => void;
  readonly availableFiles: readonly string[];
  readonly contextFiles: readonly string[];
  readonly onAddContextFile?: (path: string) => void;
  readonly chatIntent: ChatIntent;
  readonly onChatIntentChange?: (intent: ChatIntent) => void;
  readonly onEnhance?: () => void;
  readonly lane: LaneSelection;
  readonly tier: SubscriptionTier;
  readonly canUseReasoning: boolean;
  readonly freeStarter: FreeStarterStatus | null;
  readonly puter?: PuterAuthState;
  readonly hybridFreeEnabled: boolean;
  readonly onConnectPuter?: () => void;
  readonly onLaneChange: (lane: LaneSelection) => void;
  readonly onStop?: () => void;
}) {
  return (
    <div className="flex flex-nowrap items-center justify-between gap-1.5 pt-1">
      <div data-obsidian="tab-scroll" className="-my-1 flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto py-1 sm:gap-1">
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
              onPickFiles(event.target.files);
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
              ? "Image uploads require Pro ($20/mo) or your own API key"
              : "Attach screenshot or image"
          }
          disabled={
            disabled ||
            busy ||
            usingFreeStarter ||
            attachmentsCount >= MAX_CHAT_IMAGE_ATTACHMENTS
          }
          onClick={() => fileInputRef.current?.click()}
          className="size-7 shrink-0 rounded-lg text-muted-foreground hover:bg-surface-elevated hover:text-foreground"
        >
          <ImagePlus className="size-3.5" aria-hidden="true" />
        </Button>

        {onAddContextFile && availableFiles.length > 0 && (
          <div className="hidden shrink-0 sm:flex">
            <ContextFilePickerPopover
              availableFiles={availableFiles}
              contextFiles={contextFiles}
              onAdd={onAddContextFile}
            />
          </div>
        )}

        {onChatIntentChange && (
          <div
            role="group"
            aria-label="Chat mode"
            data-obsidian="segmented"
            className="inline-flex shrink-0 items-center rounded-lg p-0.5 text-xs"
          >
            <button
              type="button"
              aria-pressed={chatIntent === "build"}
              data-obsidian={chatIntent === "build" ? "segmented-active" : undefined}
              onClick={() => onChatIntentChange("build")}
              className={`rounded-md px-1.5 py-0.5 font-medium transition-[background-color,color,box-shadow] sm:px-2 ${
                chatIntent === "build"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Build
            </button>
            <button
              type="button"
              aria-pressed={chatIntent === "discuss"}
              data-obsidian={chatIntent === "discuss" ? "segmented-active" : undefined}
              onClick={() => onChatIntentChange("discuss")}
              className={`rounded-md px-1.5 py-0.5 font-medium transition-[background-color,color,box-shadow] sm:px-2 ${
                chatIntent === "discuss"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Discuss
            </button>
          </div>
        )}

        {onEnhance && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="Enhance prompt"
            title="Enhance prompt"
            disabled={disabled || busy || busyEnhance || !draftHasText}
            onClick={onEnhance}
            className="h-7 shrink-0 gap-1 rounded-lg px-1.5 text-xs text-muted-foreground hover:bg-surface-elevated hover:text-foreground sm:px-2"
          >
            {busyEnhance ? (
              <Spinner size="sm" aria-hidden />
            ) : (
              <Wand2 className="size-3.5" aria-hidden="true" />
            )}
            <span className={compact ? "sr-only" : undefined}>Enhance</span>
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

      <div className="flex shrink-0 items-center gap-1.5">
        {busy && onStop ? (
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Stop generation"
            onClick={onStop}
            className="size-8 rounded-full shadow-control"
          >
            <Square className="size-3" aria-hidden="true" />
          </Button>
        ) : hero && !compact ? (
          <button
            type="submit"
            disabled={disabled || !draftHasText || busy}
            aria-label="Send prompt"
            data-obsidian="discover-cta"
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-primary px-3.5 text-xs font-medium text-primary-foreground shadow-control transition-opacity disabled:pointer-events-none disabled:opacity-45"
          >
            <span>Build</span>
            <ArrowUp className="size-3.5" aria-hidden="true" />
          </button>
        ) : (
          <Button
            type="submit"
            variant="primary"
            size="icon"
            disabled={disabled || !draftHasText || busy}
            aria-label="Send prompt"
            className="size-8 rounded-full shadow-control"
          >
            <ArrowUp className="size-4" aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
}

function InlineMentionListbox({
  files,
  activeIndex,
  onHover,
  onSelect,
}: {
  readonly files: readonly string[];
  readonly activeIndex: number;
  readonly onHover: (index: number) => void;
  readonly onSelect: (filePath: string) => void;
}) {
  if (files.length === 0) return null;
  return (
    <div
      role="listbox"
      aria-label="Matching workspace files"
      data-obsidian="glass"
      className="flex flex-wrap items-center gap-1 rounded-xl border border-border p-1.5 shadow-menu"
    >
      {files.map((filePath, idx) => {
        const active = idx === activeIndex;
        return (
          <button
            key={filePath}
            type="button"
            role="option"
            aria-selected={active}
            onMouseEnter={() => onHover(idx)}
            onClick={() => onSelect(filePath)}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-xs text-foreground transition-colors ${
              active
                ? "bg-surface-elevated shadow-control"
                : "bg-transparent hover:bg-surface-elevated/70"
            }`}
          >
            <FileCode2 className="size-3 text-muted-foreground" aria-hidden="true" />
            <span>{filePath}</span>
          </button>
        );
      })}
    </div>
  );
}

function useUnsentPrompt(
  unsentPrompt: UnsentPrompt | null,
  draft: string,
  setDraft: (text: string) => void,
  setAttachments: (attachments: readonly ImageAttachment[]) => void,
): void {
  const [seen, setSeen] = useState<UnsentPrompt | null>(null);
  if (unsentPrompt === seen) return;
  setSeen(unsentPrompt);
  if (!unsentPrompt && draft === seen?.text && !seen.isTyped) {
    setDraft("");
    setAttachments([]);
  }
  if (!unsentPrompt || draft.trim().length > 0) return;
  setDraft(unsentPrompt.text);
  setAttachments(unsentPrompt.attachments ?? []);
}

function useDraft(
  unsentPrompt: UnsentPrompt | null,
  onDraftChange: ((draft: PromptDraft | null) => void) | undefined,
) {
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<readonly ImageAttachment[]>([]);
  useUnsentPrompt(unsentPrompt, draft, setDraft, setAttachments);
  const writeDraft = (text: string) => {
    setDraft(text);
    onDraftChange?.({ text, attachments });
  };
  const clearDraft = () => {
    setDraft("");
    setAttachments([]);
    onDraftChange?.(null);
  };
  return { attachments, clearDraft, draft, setAttachments, writeDraft };
}

export function PromptComposer({
  lane,
  tier,
  busy,
  disabled = false,
  busyEnhance = false,
  placeholder,
  compact = false,
  hero = false,
  freeStarter = null,
  puter,
  hybridFreeEnabled = false,
  usingFreeStarter = false,
  onConnectPuter,
  chatIntent = "build",
  onChatIntentChange,
  availableFiles = [],
  contextFiles = [],
  onAddContextFile,
  onRemoveContextFile,
  selectedElement = null,
  onClearSelectedElement,
  unsentPrompt = null,
  onDraftChange,
  onLaneChange,
  onSubmit,
  onEnhance,
  onStop,
}: PromptComposerProps) {
  const { attachments, clearDraft, draft, setAttachments, writeDraft } = useDraft(unsentPrompt, onDraftChange);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [dismissedMentionDraft, setDismissedMentionDraft] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const boxRef = useRef<HTMLFormElement | null>(null);
  const canUseReasoning = tier === "scale";

  const addImageFiles = async (fileList: FileList | readonly File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;
    if (usingFreeStarter) {
      setAttachmentError("Image uploads require Pro ($20/mo) or your own API key.");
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
    clearDraft();
    setAttachmentError(null);
    if (selectedElement) {
      onClearSelectedElement?.();
    }
    onSubmit(outgoingPrompt, outgoingAttachments);
  };

  const triggerEnhance = async () => {
    if (!onEnhance || disabled || busy || busyEnhance || draft.trim().length === 0) return;
    const res = await onEnhance(draft);
    if (res?.enhancedPrompt && boxRef.current) {
      writeDraft(res.enhancedPrompt);
    }
  };

  const mentionMatch = onAddContextFile ? /(?:^|\s)@([a-zA-Z0-9_./-]*)$/.exec(draft) : null;
  const mentionQuery = mentionMatch?.[1]?.toLowerCase() ?? null;
  const inlineMentionFiles =
    mentionQuery !== null && dismissedMentionDraft !== draft
      ? availableFiles
          .filter((filePath) => !contextFiles.includes(filePath))
          .filter((filePath) => filePath.toLowerCase().includes(mentionQuery))
          .slice(0, 5)
      : [];
  const activeMentionIndex =
    inlineMentionFiles.length > 0 ? mentionIndex % inlineMentionFiles.length : 0;

  const applyInlineMention = (filePath: string) => {
    if (!onAddContextFile) return;
    onAddContextFile(filePath);
    writeDraft(draft.replace(/(?:^|\s)@[a-zA-Z0-9_./-]*$/, " ").trimStart());
    setMentionIndex(0);
    setDismissedMentionDraft(null);
  };

  return (
    <form
      ref={boxRef}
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
      className={`flex flex-col gap-2 rounded-xl border bg-card p-3 shadow-elevated transition-[border-color,box-shadow] focus-within:border-ring ${
        dragActive ? "border-ring bg-surface-elevated" : "border-border"
      } ${compact ? "min-h-0" : ""}`}
    >
      <AttachmentStrip attachments={attachments} onRemove={removeAttachment} />

      <ContextChipsStrip contextFiles={contextFiles} onRemove={onRemoveContextFile} />

      <SelectedElementChip
        selectedElement={selectedElement}
        onClear={onClearSelectedElement}
      />

      <InlineMentionListbox
        files={inlineMentionFiles}
        activeIndex={activeMentionIndex}
        onHover={setMentionIndex}
        onSelect={applyInlineMention}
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
        disabled={disabled} readOnly={busy}
        onChange={(event) => {
          writeDraft(event.target.value);
          setMentionIndex(0);
          setDismissedMentionDraft(null);
        }}
        onPaste={(event) => {
          const files = busy ? null : event.clipboardData?.files;
          if (files && files.length > 0) {
            const images = Array.from(files).filter((f) => f.type.startsWith("image/"));
            if (images.length > 0) {
              event.preventDefault();
              void addImageFiles(images);
            }
          }
        }}
        onKeyDown={(event) => {
          if (inlineMentionFiles.length > 0 && !event.nativeEvent.isComposing) {
            if (event.key === "ArrowDown" || event.key === "ArrowRight") {
              event.preventDefault();
              setMentionIndex((prev) => (prev + 1) % inlineMentionFiles.length);
              return;
            }
            if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
              event.preventDefault();
              setMentionIndex(
                (prev) => (prev - 1 + inlineMentionFiles.length) % inlineMentionFiles.length,
              );
              return;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              setDismissedMentionDraft(draft);
              return;
            }
            if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
              const chosen = inlineMentionFiles[activeMentionIndex];
              if (chosen) {
                event.preventDefault();
                applyInlineMention(chosen);
                return;
              }
            }
          }
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submitNow();
          }
        }}
        className={`resize-none border-none bg-transparent px-1 py-0.5 text-base shadow-none read-only:opacity-50 focus-visible:ring-0 sm:text-sm ${
          compact ? "max-h-32 min-h-8 lg:max-h-60 lg:min-h-15" : "max-h-[50dvh]"
        }`}
      />

      <ComposerToolbar
        compact={compact}
        hero={hero}
        disabled={disabled}
        busy={busy}
        busyEnhance={busyEnhance}
        usingFreeStarter={usingFreeStarter}
        attachmentsCount={attachments.length}
        draftHasText={draft.trim().length > 0}
        fileInputRef={fileInputRef}
        onPickFiles={(list) => void addImageFiles(list)}
        availableFiles={availableFiles}
        contextFiles={contextFiles}
        onAddContextFile={onAddContextFile}
        chatIntent={chatIntent}
        onChatIntentChange={onChatIntentChange}
        onEnhance={onEnhance ? () => void triggerEnhance() : undefined}
        lane={lane}
        tier={tier}
        canUseReasoning={canUseReasoning}
        freeStarter={freeStarter}
        puter={puter}
        hybridFreeEnabled={hybridFreeEnabled}
        onConnectPuter={onConnectPuter}
        onLaneChange={onLaneChange}
        onStop={onStop}
      />
    </form>
  );
}
