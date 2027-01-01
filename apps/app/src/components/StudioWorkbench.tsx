import { useState } from "react";
import {
  ArrowUpRight,
  Bot,
  Check,
  ChevronRight,
  Code2,
  Copy,
  Crosshair,
  ExternalLink,
  Eye,
  FileCode2,
  GitFork,
  Hammer,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Rocket,
  RotateCcw,
  Smartphone,
  Tablet,
  Terminal as TerminalIcon,
  Wrench,
} from "lucide-react";
import {
  Button,
  Input,
  Select,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@repo/ui";
import type { ChatFileAction, ChatMessage, ChatShellAction } from "@repo/contracts";
import type {
  PlatformSnapshot,
  PlatformStore,
  PreviewViewport,
  StudioTab,
} from "../state/platform-store.ts";
import { buildPreviewTabUrl } from "../lib/preview-tab.ts";
import { extractStudioError } from "../state/studio-errors.ts";
import {
  findUnsentPrompt,
  getFreeStarterStatus,
  isHybridFreeModeAvailable,
  isSending,
  isUsingFreeStarterLane,
} from "../state/types.ts";
import { type AppPhase, findShownProject, isWorkspaceOpening, resolveAppPhase } from "./app-phase.ts";
import { ChatMarkdown } from "./ChatMarkdown.tsx";
import { CutOffNote } from "./CutOffNote.tsx";
import { ElizaCeoPanel } from "./ElizaCeoPanel.tsx";
import { FreeAiContinueCard } from "./FreeAiContinueCard.tsx";
import { isVersionGone } from "./kept-versions.ts";
import { LaunchGtmPanel } from "./LaunchGtmPanel.tsx";
import { PromptComposer } from "./PromptComposer.tsx";
import { StoppedNote } from "./StoppedNote.tsx";
import { StudioCodeView } from "./StudioCodeView.tsx";
import { StudioTerminalView } from "./StudioTerminalView.tsx";

export interface StudioWorkbenchProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

const LAMP_LABELS: Readonly<Record<AppPhase, string>> = {
  building: "Building",
  starting: "Starting",
  running: "Ready",
  broken: "Error",
  stopped: "Not running",
  empty: "No app yet",
};

const NO_OUTPUT: PlatformSnapshot["terminal"] = [];
const NARROW_WIDTH = 1024;
const PHONE_WIDTH = 640;
const LOW_HEIGHT = 640;

function hasNoRoomForChatAndCode(): boolean {
  const { innerWidth, innerHeight } = window;
  return innerWidth < PHONE_WIDTH || (innerWidth < NARROW_WIDTH && innerHeight < LOW_HEIGHT);
}

function viewportWidthClass(viewport: PreviewViewport): string {
  if (viewport === "mobile") return "max-w-sm";
  if (viewport === "tablet") return "max-w-3xl";
  return "w-full";
}

function resolvePreviewSrc(baseUrl: string | null, rawPath: string): string | null {
  if (!baseUrl) return null;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed === "/") return baseUrl;
  try {
    const parsedBase = new URL(baseUrl);
    const normalizedSub = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
    const basePath = parsedBase.pathname.replace(/\/+$/, "");
    if (basePath.startsWith("/preview/")) {
      const target = new URL(`${parsedBase.origin}${basePath}${normalizedSub}`);
      target.search = [target.search, parsedBase.search].map((part) => part.slice(1)).filter(Boolean).join("&");
      return target.href;
    }
    return new URL(normalizedSub, parsedBase.origin).toString();
  } catch {
    return baseUrl;
  }
}

function CollapsibleEditSummary({
  messageId,
  fileOps,
  shellOps,
  onOpenFile,
}: {
  readonly messageId: string;
  readonly fileOps: readonly ChatFileAction[];
  readonly shellOps: readonly ChatShellAction[];
  readonly onOpenFile: (path: string) => void;
}) {
  const uniqueFiles = [...new Set(fileOps.map((op) => op.path))];
  if (uniqueFiles.length === 0 && shellOps.length === 0) return null;

  const summaryLabel =
    uniqueFiles.length > 0
      ? `Edited ${uniqueFiles.length} ${uniqueFiles.length === 1 ? "file" : "files"}`
      : `Ran ${shellOps.length} ${shellOps.length === 1 ? "command" : "commands"}`;

  return (
    <details className="group rounded-lg border border-border/80 bg-card/60 px-3 py-2 text-xs">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-muted-foreground transition-colors hover:text-foreground">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <ChevronRight
            className="size-3.5 transition-transform group-open:rotate-90"
            aria-hidden="true"
          />
          <span>{summaryLabel}</span>
        </span>
        {shellOps.length > 0 && uniqueFiles.length > 0 && (
          <span className="font-mono text-muted-foreground/80">
            {shellOps.length} cmd
          </span>
        )}
      </summary>
      <div className="mt-2 flex flex-col gap-1 border-t border-border/70 pt-2">
        {fileOps.map((op) => (
          <button
            key={`${messageId}:${op.op}:${op.path}`}
            type="button"
            onClick={() => onOpenFile(op.path)}
            className="flex items-center gap-2 rounded-md px-1.5 py-1 text-left font-mono text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <FileCode2 className="size-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{op.path}</span>
          </button>
        ))}
        {shellOps.map((shell) => (
          <div
            key={`${messageId}:${shell.command}:${shell.cwd ?? ""}`}
            className="truncate px-1.5 py-0.5 font-mono text-xs text-muted-foreground"
          >
            $ {shell.command}
          </div>
        ))}
      </div>
    </details>
  );
}

function AssistantMessageActions({
  message,
  busy,
  versionGone,
  onBuildPlan,
  onRewind,
  onFork,
}: {
  readonly message: ChatMessage;
  readonly busy: boolean;
  readonly versionGone: boolean;
  readonly onBuildPlan: () => void;
  readonly onRewind: () => void;
  readonly onFork: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const isDiscussReply = message.content.chatIntent === "discuss";

  const handleCopy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(message.content.text).catch(() => undefined);
    }
    setCopied(true);
  };

  return (
    <div className="flex flex-wrap items-center gap-1 pt-0.5 text-xs">
      {isDiscussReply && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={onBuildPlan}
          className="h-6 gap-1 rounded-md px-2 text-xs"
        >
          <Hammer className="size-3" aria-hidden="true" />
          <span>Build this plan</span>
        </Button>
      )}
      {!versionGone && (
        <button
          type="button"
          disabled={busy}
          onClick={onRewind}
          className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-45"
        >
          <RotateCcw className="size-3" aria-hidden="true" />
          <span>Rewind here</span>
        </button>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={onFork}
        className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-45"
      >
        <GitFork className="size-3" aria-hidden="true" />
        <span>Fork</span>
      </button>
      <button
        type="button"
        onClick={handleCopy}
        className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        {copied ? (
          <>
            <Check className="size-3" aria-hidden="true" />
            <span>Copied</span>
          </>
        ) : (
          <>
            <Copy className="size-3" aria-hidden="true" />
            <span>Copy</span>
          </>
        )}
      </button>
    </div>
  );
}

function StudioLamp({ snapshot }: Pick<StudioWorkbenchProps, "snapshot">) {
  const phase = resolveAppPhase(snapshot);
  const ready = phase === "running";
  const thinking = snapshot.busyChat && snapshot.chatIntent === "discuss";
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-border bg-surface-elevated px-2.5 py-0.5 shadow-control">
      <span
        data-obsidian={ready ? "status-ping" : undefined}
        className={`size-1.5 rounded-full ${
          ready ? "bg-ok" : phase === "broken" ? "bg-destructive" : "bg-muted-foreground"
        }`}
      />
      {ready && (
        <span className="inline-flex items-end gap-0.5" aria-hidden="true">
          <span data-obsidian="status-bar" className="h-2 w-0.5 rounded-full bg-ok/70" />
          <span data-obsidian="status-bar" className="h-3 w-0.5 rounded-full bg-ok/85" />
          <span data-obsidian="status-bar" className="h-2.5 w-0.5 rounded-full bg-ok" />
          <span data-obsidian="status-bar" className="h-3 w-0.5 rounded-full bg-ok" />
        </span>
      )}
      <span className="font-mono text-[11px] text-foreground">
        {thinking ? "Thinking" : LAMP_LABELS[phase]}
      </span>
    </span>
  );
}

function StudioChatRail({
  snapshot,
  store,
  splitPercent,
  detectedError,
  open,
  onOpenFile,
}: StudioWorkbenchProps & {
  readonly splitPercent: number;
  readonly detectedError: string | null;
  readonly open: boolean;
  readonly onOpenFile: (path: string) => void;
}) {
  const {
    messages,
    streamingDraft,
    selectedLane,
    auth,
    busyChat,
    busyEnhance,
    autoRepair,
  } = snapshot;
  const tier = auth.billing?.tier ?? "free";
  const freeStarter = getFreeStarterStatus(snapshot);
  const hybridFree = isHybridFreeModeAvailable(snapshot);
  const usingFreeStarter = isUsingFreeStarterLane(snapshot);
  const workspaceOpening = isWorkspaceOpening(snapshot);
  const shownProject = findShownProject(snapshot);

  return (
    <section
      id="studio-chat"
      data-pane="studio"
      aria-label="Studio chat"
      hidden={!open}
      style={{ flexBasis: `${splitPercent}%` }}
      className={`${open ? "flex" : "hidden"} h-full min-h-0 shrink-0 max-lg:basis-1/2! flex-col overflow-hidden rounded-xl border border-border bg-card shadow-panel`}
    >
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-chrome/70 px-3.5 lg:h-11">
        <p aria-hidden="true" className="truncate text-xs font-semibold tracking-tight text-foreground">
          {shownProject?.title ?? "Builder Studio"}
        </p>
        <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          {shownProject?.runtimeAdapter === "eliza_os" && (
            <span className="rounded-full border border-border bg-surface-elevated px-2 py-0.5 font-mono text-[11px] text-foreground">
              Eliza
            </span>
          )}
          {autoRepair.active ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-elevated px-2 py-0.5 text-warn shadow-control">
              <Spinner size="sm" aria-hidden />
              <span className="font-mono text-[11px]">
                Repair {autoRepair.attempt}/{autoRepair.maxAttempts}
              </span>
            </span>
          ) : (
            <StudioLamp snapshot={snapshot} />
          )}
        </div>
      </div>

      {autoRepair.active && (
        <div className="shrink-0 border-b border-border px-3.5 py-2">
          <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
            <Spinner size="sm" aria-hidden />
            <div className="flex flex-col">
              <span className="font-medium text-foreground">
                Fixing preview error ({autoRepair.attempt}/{autoRepair.maxAttempts})
              </span>
              {autoRepair.diagnosis && (
                <span className="text-muted-foreground">{autoRepair.diagnosis}</span>
              )}
            </div>
          </div>
        </div>
      )}

      <div
        data-scroll="chat"
        data-obsidian="scroll"
        className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto overscroll-contain px-3.5 py-4"
      >
        <div className="mb-auto flex flex-col gap-5">
          {messages.map((msg) => (
            <article
              key={msg.id}
              className={
                msg.role === "user"
                  ? "ml-8 flex flex-col gap-2 rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-foreground shadow-control"
                  : "flex flex-col gap-2.5 px-0.5 text-sm text-foreground"
              }
            >
              {msg.content.attachments && msg.content.attachments.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {msg.content.attachments.map((att) => (
                    <img
                      key={att.id ?? `${msg.id}:${att.name}:${att.dataUrl.slice(0, 32)}`}
                      src={att.dataUrl}
                      alt={att.name}
                      className="size-12 rounded-md border border-border object-cover"
                    />
                  ))}
                </div>
              )}

              {msg.role === "assistant" ? (
                <ChatMarkdown content={msg.content.text} />
              ) : (
                <p className="leading-relaxed whitespace-pre-wrap">{msg.content.text}</p>
              )}

              {Boolean(msg.content.fileOps?.length || msg.content.shellOps?.length) && (
                <CollapsibleEditSummary
                  messageId={msg.id}
                  fileOps={msg.content.fileOps ?? []}
                  shellOps={msg.content.shellOps ?? []}
                  onOpenFile={onOpenFile}
                />
              )}

              <CutOffNote message={msg} snapshot={snapshot} store={store} />

              {msg.role === "assistant" && (
                <AssistantMessageActions
                  message={msg}
                  busy={busyChat || snapshot.snapshotHistory.restoring}
                  versionGone={isVersionGone(snapshot, msg.content.snapshotId)}
                  onBuildPlan={() => {
                    store.setChatIntent("build");
                    void store.sendPrompt(
                      "Implement the plan we just discussed in this workspace.",
                      true,
                      undefined,
                      "build",
                    );
                  }}
                  onRewind={() =>
                    void store.rewindWorkspace({
                      messageId: msg.id,
                      ...(msg.content.snapshotId ? { snapshotId: msg.content.snapshotId } : {}),
                    })
                  }
                  onFork={() => void store.forkWorkspace({ upToMessageId: msg.id })}
                />
              )}
            </article>
          ))}

          {busyChat && streamingDraft && (
            <article className="flex flex-col gap-2 px-0.5 text-sm text-foreground">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Spinner size="sm" aria-hidden />
                <span>
                  {snapshot.chatIntent === "discuss" ? "Thinking..." : "Applying changes..."}
                </span>
              </div>
              {streamingDraft.text && <ChatMarkdown content={streamingDraft.text} />}
              {streamingDraft.fileOps.length > 0 && (
                <p className="font-mono text-xs text-muted-foreground">
                  Editing {streamingDraft.fileOps.length}{" "}
                  {streamingDraft.fileOps.length === 1 ? "file" : "files"}...
                </p>
              )}
            </article>
          )}

          <StoppedNote snapshot={snapshot} />
        </div>
      </div>

      {detectedError && !autoRepair.active && (
        <div className="shrink-0 border-t border-destructive/30 bg-destructive/10 px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="line-clamp-2 min-w-0 flex-1 font-mono text-xs text-destructive">
              {detectedError}
            </span>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => void store.triggerRepair(detectedError, 1)}
              className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
            >
              <Wrench className="size-3" aria-hidden="true" />
              <span>Fix with AI</span>
            </Button>
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-col gap-2 border-t border-border p-3">
        <FreeAiContinueCard snapshot={snapshot} store={store} compact />
        <PromptComposer
          lane={selectedLane}
          tier={tier}
          busy={isSending(snapshot)}
          disabled={workspaceOpening}
          busyEnhance={busyEnhance}
          compact
          freeStarter={freeStarter}
          puter={snapshot.puter}
          hybridFreeEnabled={hybridFree}
          usingFreeStarter={usingFreeStarter}
          onConnectPuter={() => store.openPuterAuthBridge()}
          chatIntent={snapshot.chatIntent}
          onChatIntentChange={(intent) => store.setChatIntent(intent)}
          availableFiles={Object.keys(snapshot.files).sort()}
          contextFiles={snapshot.contextFiles}
          onAddContextFile={(path) => store.addContextFile(path)}
          onRemoveContextFile={(path) => store.removeContextFile(path)}
          selectedElement={snapshot.selectedElement}
          onClearSelectedElement={() => store.clearSelectedElement()}
          unsentPrompt={findUnsentPrompt(snapshot)}
          placeholder={
            workspaceOpening
              ? "Opening workspace…"
              : snapshot.chatIntent === "discuss"
                ? "Ask or plan. No files change..."
                : "Ask for a change or a fix..."
          }
          onLaneChange={(lane) => store.setLane(lane)}
          onSubmit={(prompt, attachments) => void store.sendPrompt(prompt, true, attachments)}
          onDraftChange={(draft) => store.keepDraft(draft)}
          onEnhance={(prompt) => store.enhancePrompt(prompt)}
          onStop={busyChat ? () => store.stopStreaming() : undefined}
        />
      </div>
    </section>
  );
}

function ProjectNotOpened({ snapshot, store }: StudioWorkbenchProps) {
  const { route } = snapshot;
  return (
    <div className="flex flex-col items-center justify-center gap-3 p-8 text-center">
      <p className="text-sm font-medium text-foreground">This project did not open</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          if (route.kind === "studio") void store.openWorkspace(route.workspaceId);
        }}
      >
        Try again
      </Button>
    </div>
  );
}

function PreviewNotRunning({ snapshot, store }: StudioWorkbenchProps) {
  const isEmpty = Object.keys(snapshot.files).length === 0;
  const canStart = Boolean(snapshot.files["package.json"]?.trim());
  return (
    <div data-appear="late" className="flex flex-col items-center justify-center gap-3 p-8 text-center">
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium text-foreground">
          {isEmpty ? "There is no app here yet" : "The preview is not running"}
        </p>
        <p className="max-w-xs text-xs text-muted-foreground">
          {isEmpty
            ? "Write in the chat what to build."
            : canStart
              ? "Start it to see your app."
              : "This project has no package.json, so there is nothing to start. Ask in the chat to add one."}
        </p>
      </div>
      {canStart && (
        <Button type="button" variant="outline" size="sm" onClick={() => void store.restartDevServer()}>
          Start preview
        </Button>
      )}
    </div>
  );
}

function StudioPreviewStage({
  snapshot,
  store,
  previewSrc,
  isDragging,
}: StudioWorkbenchProps & {
  readonly previewSrc: string | null;
  readonly isDragging: boolean;
}) {
  const { previewViewport, previewState, autoRepair } = snapshot;
  const phase = resolveAppPhase(snapshot);
  const overlayError = previewState?.crashed
    ? (previewState.lastError ?? "Runtime preview error")
    : autoRepair.manualError;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background">
      {snapshot.inspectorEnabled && (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-3 py-1.5 text-xs text-muted-foreground"
        >
          <span className="inline-flex items-center gap-1.5">
            <Crosshair className="size-3.5 text-foreground" aria-hidden="true" />
            <span>Click any element in the preview to target it with AI · Esc to cancel</span>
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => store.toggleInspectorMode(false)}
            className="h-6 px-2 text-xs"
          >
            Cancel
          </Button>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 justify-center overflow-hidden">
        {previewSrc ? (
          <iframe
            ref={store.attachPreviewIframe}
            src={previewSrc}
            title="Live application preview"
            className={`block h-full border-none bg-background transition-all ${viewportWidthClass(previewViewport)} ${
              isDragging ? "pointer-events-none select-none" : ""
            }`}
          />
        ) : snapshot.runtimeStatus === "error" ? (
          <div className="flex flex-col items-center justify-center gap-3 p-8 text-center">
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium text-foreground">The live preview could not start</p>
              <p className="max-w-xs text-xs text-muted-foreground">
                Reload the page. If it happens again, update your browser.
              </p>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => window.location.reload()}>
              Reload page
            </Button>
          </div>
        ) : isWorkspaceOpening(snapshot) && snapshot.projectNotOpened ? (
          <ProjectNotOpened snapshot={snapshot} store={store} />
        ) : phase !== "building" && phase !== "starting" ? (
          <PreviewNotRunning snapshot={snapshot} store={store} />
        ) : (
          <div className="flex flex-col items-center justify-center gap-3 p-8 text-center">
            <Spinner size="md" aria-hidden />
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium text-foreground">Starting live preview</p>
              <p className="max-w-xs text-xs text-muted-foreground">
                Preparing your live app preview.
              </p>
            </div>
          </div>
        )}
      </div>

      {overlayError && !autoRepair.active && (
        <div
          role="alert"
          className="absolute inset-x-3 bottom-3 z-20 flex flex-col gap-2.5 rounded-xl border border-destructive/40 bg-background/95 p-3 shadow-lg backdrop-blur-md sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-xs font-semibold text-destructive">Preview error detected</span>
            <span className="line-clamp-2 font-mono text-xs text-muted-foreground">
              {overlayError}
            </span>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => void store.triggerRepair(overlayError, 1)}
              className="h-7 gap-1.5 px-2.5 text-xs"
            >
              <Wrench className="size-3" aria-hidden="true" />
              <span>Fix with AI</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => store.setActiveTab("console")}
              className="h-7 px-2.5 text-xs"
            >
              Console
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => store.reloadPreview()}
              className="h-7 px-2.5 text-xs"
            >
              Reload
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function StudioWorkbenchToolbar({
  snapshot,
  store,
  chatOpen,
  onToggleChat,
  detectedError,
  previewPathDraft,
  onPreviewPathDraftChange,
  onCommitPreviewPath,
  openUrl,
}: StudioWorkbenchProps & {
  readonly chatOpen: boolean;
  readonly onToggleChat: () => void;
  readonly detectedError: string | null;
  readonly previewPathDraft: string;
  readonly onPreviewPathDraftChange: (next: string) => void;
  readonly onCommitPreviewPath: () => void;
  readonly openUrl: string | null;
}) {
  const { activeTab, previewViewport, autoRepair } = snapshot;

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
      <div className="flex max-w-full min-w-0 items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={chatOpen ? "Collapse chat sidebar" : "Expand chat sidebar"}
          aria-controls="studio-chat"
          aria-expanded={chatOpen}
          title={chatOpen ? "Collapse chat sidebar" : "Expand chat sidebar"}
          onClick={onToggleChat}
          className="size-8 shrink-0 rounded-lg"
        >
          {chatOpen ? (
            <PanelLeftClose className="size-3.5" aria-hidden="true" />
          ) : (
            <PanelLeftOpen className="size-3.5" aria-hidden="true" />
          )}
        </Button>

        <TabsList data-obsidian="tab-scroll" className="h-8 min-w-0 gap-0 overflow-x-auto rounded-lg p-0.5 sm:gap-1">
          <TabsTrigger value="preview" className="h-7 px-1.5 text-xs sm:px-2.5">
            <Eye className="hidden size-3.5 sm:block" aria-hidden="true" />
            <span>Preview</span>
          </TabsTrigger>
          <TabsTrigger value="code" className="h-7 px-1.5 text-xs sm:px-2.5">
            <Code2 className="hidden size-3.5 sm:block" aria-hidden="true" />
            <span>Code</span>
          </TabsTrigger>
          <TabsTrigger value="console" className="h-7 gap-1.5 px-1.5 text-xs sm:px-2.5">
            <TerminalIcon className="hidden size-3.5 sm:block" aria-hidden="true" />
            <span>Console</span>
            {detectedError && !autoRepair.active && (
              <span className="size-1.5 rounded-full bg-destructive" aria-hidden="true" />
            )}
          </TabsTrigger>
          <TabsTrigger value="launch" className="h-7 px-1.5 text-xs sm:px-2.5">
            <Rocket className="hidden size-3.5 sm:block" aria-hidden="true" />
            <span>Launch</span>
          </TabsTrigger>
          <TabsTrigger value="eliza_ceo" className="h-7 px-1.5 text-xs sm:px-2.5">
            <Bot className="hidden size-3.5 sm:block" aria-hidden="true" />
            <span>Eliza CEO</span>
          </TabsTrigger>
        </TabsList>
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {detectedError && !autoRepair.active && (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => void store.triggerRepair(detectedError, 1)}
            className="h-8 gap-1.5 rounded-lg px-2.5 text-xs"
          >
            <Wrench className="size-3.5" aria-hidden="true" />
            <span>Fix with AI</span>
          </Button>
        )}

        {activeTab === "preview" && (
          <>
            {snapshot.previews.length > 1 && (
              <Select
                id="studio-preview-port"
                name="previewPort"
                aria-label="Select preview port"
                value={String(snapshot.activePreviewPort ?? snapshot.previews[0]?.port ?? "")}
                onChange={(event) => {
                  const nextPort = Number(event.target.value);
                  if (Number.isFinite(nextPort) && nextPort > 0) {
                    store.selectPreviewPort(nextPort);
                  }
                }}
                className="h-8 w-24 rounded-lg bg-card font-mono text-xs"
              >
                {snapshot.previews.map((item) => (
                  <option key={item.port} value={String(item.port)}>
                    :{item.port}
                  </option>
                ))}
              </Select>
            )}

            <form
              className="hidden items-center sm:flex"
              onSubmit={(event) => {
                event.preventDefault();
                onCommitPreviewPath();
              }}
            >
              <Input
                id="studio-preview-path"
                name="previewPath"
                aria-label="Preview route path"
                value={previewPathDraft}
                onChange={(event) => onPreviewPathDraftChange(event.target.value)}
                onBlur={onCommitPreviewPath}
                placeholder="/"
                className="h-8 w-36 rounded-lg bg-background/75 px-2.5 font-mono text-xs shadow-inset md:w-48"
              />
            </form>

            <div
              data-obsidian="segmented"
              className="hidden items-center rounded-lg p-0.5 sm:inline-flex"
            >
              <Button
                variant={previewViewport === "desktop" ? "secondary" : "ghost"}
                size="icon"
                aria-label="Desktop preview width"
                onClick={() => store.setPreviewViewport("desktop")}
                className="size-7 rounded-md"
              >
                <Monitor className="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                variant={previewViewport === "tablet" ? "secondary" : "ghost"}
                size="icon"
                aria-label="Tablet preview width"
                onClick={() => store.setPreviewViewport("tablet")}
                className="size-7 rounded-md"
              >
                <Tablet className="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                variant={previewViewport === "mobile" ? "secondary" : "ghost"}
                size="icon"
                aria-label="Mobile preview width"
                onClick={() => store.setPreviewViewport("mobile")}
                className="size-7 rounded-md"
              >
                <Smartphone className="size-3.5" aria-hidden="true" />
              </Button>
            </div>

            <Button
              type="button"
              variant={snapshot.inspectorEnabled ? "secondary" : "outline"}
              size="icon"
              aria-label="Inspect element in preview"
              aria-pressed={snapshot.inspectorEnabled}
              title="Inspect element in preview"
              onClick={() => store.toggleInspectorMode()}
              className="size-8 rounded-lg"
            >
              <Crosshair className="size-3.5" aria-hidden="true" />
            </Button>

            <Button
              variant="outline"
              size="icon"
              aria-label="Reload live preview"
              onClick={() => store.reloadPreview()}
              className="size-8 rounded-lg"
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
            </Button>

            {openUrl && (
              <Button
                variant="outline"
                size="icon"
                aria-label="Open preview in new tab"
                className="size-8 rounded-lg"
                asChild
              >
                <a href={openUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                </a>
              </Button>
            )}

            {snapshot.health?.managedProvisioningEnabled === false && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="Ship on slop.tech"
                title="Hand off to slop.tech"
                onClick={() => store.openModal("publish", "slop")}
                className="hidden h-8 gap-1 rounded-lg px-2.5 text-xs text-muted-foreground hover:text-foreground lg:inline-flex"
              >
                <span>slop.tech</span>
                <ArrowUpRight className="size-3" aria-hidden="true" />
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function useKeptTab(isOpen: boolean, projectKey: string | null): true | undefined {
  const [keptProject, setKeptProject] = useState<string | null>(null);
  if (isOpen && keptProject !== projectKey) setKeptProject(projectKey);
  return projectKey !== null && keptProject === projectKey ? true : undefined;
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
export function StudioWorkbench({ snapshot, store }: StudioWorkbenchProps) {
  const [splitPercent, setSplitPercent] = useState(36);
  const [chatOpen, setChatOpen] = useState(true);
  const [isDragging, setIsDragging] = useState(false);
  const [previewPath, setPreviewPath] = useState("/");
  const [previewPathDraft, setPreviewPathDraft] = useState("/");
  const {
    activeTab,
    files,
    fileTree,
    selectedFilePath,
    terminal,
    activePreviewUrl,
    autoRepair,
    resolvedTheme,
  } = snapshot;

  const projectKey = isWorkspaceOpening(snapshot) ? null : (snapshot.activeWorkspace?.id ?? null);
  const keepsCode = useKeptTab(activeTab === "code", projectKey);
  const keepsConsole = useKeptTab(activeTab === "console", projectKey);

  const detectedError = extractStudioError(snapshot);
  const previewSrc = resolvePreviewSrc(activePreviewUrl, previewPath);
  const baselineFiles = snapshot.snapshotHistory.selectedDetail?.files;

  const attachStudioShortcuts = (node: HTMLElement | null) => {
    if (!node || typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && store.getSnapshot().inspectorEnabled) {
        event.preventDefault();
        store.toggleInspectorMode(false);
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "b") {
        event.preventDefault();
        setChatOpen((prev) => !prev);
      } else if (key === "s") {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  };

  const showCode = () => {
    if (!snapshot.busyChat && hasNoRoomForChatAndCode()) setChatOpen(false);
    store.setActiveTab("code");
  };

  const commitPreviewPath = () => {
    const cleaned = previewPathDraft.trim();
    const normalized = !cleaned || cleaned === "/" ? "/" : cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
    setPreviewPathDraft(normalized);
    setPreviewPath(normalized);
  };

  const onDragStart = (startEvent: React.PointerEvent<HTMLDivElement>) => {
    startEvent.preventDefault();
    const startX = startEvent.clientX;
    const startPct = splitPercent;
    const width = window.innerWidth || 1200;
    setIsDragging(true);
    const onMove = (moveEvent: PointerEvent) => {
      const deltaPct = ((moveEvent.clientX - startX) / width) * 100;
      setSplitPercent(Math.min(56, Math.max(24, Math.round(startPct + deltaPct))));
    };
    const onUp = () => {
      setIsDragging(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return (
    <main
      ref={attachStudioShortcuts}
      data-layout="studio"
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden bg-background p-2 lg:flex-row lg:gap-0 lg:p-2.5"
    >
      <h1 id="studio-heading" tabIndex={-1} className="sr-only">
        {findShownProject(snapshot)?.title ?? "Builder Studio"}
      </h1>
      <StudioChatRail
        snapshot={snapshot}
        store={store}
        splitPercent={splitPercent}
        detectedError={detectedError}
        open={chatOpen}
        onOpenFile={(path) => {
          store.selectFile(path);
          showCode();
        }}
      />

      {chatOpen && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize chat and workbench panes"
          tabIndex={0}
          onPointerDown={onDragStart}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") setSplitPercent((pct) => Math.max(24, pct - 3));
            if (event.key === "ArrowRight") setSplitPercent((pct) => Math.min(56, pct + 3));
          }}
          className="group hidden w-2.5 shrink-0 cursor-col-resize items-center justify-center focus-visible:outline-none lg:flex"
        >
          <span className="h-12 w-1 rounded-full bg-border transition-colors group-hover:bg-foreground/50 group-focus-visible:bg-foreground" />
        </div>
      )}

      <section
        data-pane="studio"
        aria-label="Browser builder workbench"
        className="flex h-full min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card p-2.5 shadow-panel"
      >
        <Tabs
          value={activeTab}
          onValueChange={(value) => (value === "code" ? showCode() : store.setActiveTab(value as StudioTab))}
          className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden"
        >
          <StudioWorkbenchToolbar
            snapshot={snapshot}
            store={store}
            chatOpen={chatOpen}
            onToggleChat={() => setChatOpen((prev) => !prev)}
            detectedError={detectedError}
            previewPathDraft={previewPathDraft}
            onPreviewPathDraftChange={setPreviewPathDraft}
            onCommitPreviewPath={commitPreviewPath}
            openUrl={previewSrc && buildPreviewTabUrl(previewSrc, navigator.userAgent)}
          />

          <TabsContent value="preview" className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <StudioPreviewStage
              snapshot={snapshot}
              store={store}
              previewSrc={previewSrc}
              isDragging={isDragging}
            />
          </TabsContent>

          <TabsContent
            value="code"
            forceMount={keepsCode}
            className="flex min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden"
          >
            <StudioCodeView
              key={projectKey}
              visible={activeTab === "code"}
              fileTree={fileTree}
              files={files}
              baselineFiles={baselineFiles}
              lockedFiles={snapshot.lockedFiles}
              selectedFilePath={selectedFilePath}
              fileTakenByAi={snapshot.fileTakenByAi}
              theme={resolvedTheme}
              onSelectFile={(path) => store.selectFile(path)}
              onChangeContent={(path, content) => store.updateFileContent(path, content)}
              onCreateFile={(path, content) => void store.createFile(path, content)}
              onRenameFile={(oldPath, newPath) => void store.renameFile(oldPath, newPath)}
              onDeleteFile={(path) => void store.deleteFile(path)}
              onToggleLockFile={(path) => store.toggleLockFile(path)}
            />
          </TabsContent>

          <TabsContent
            value="console"
            forceMount={keepsConsole}
            className="flex min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden"
          >
            <StudioTerminalView
              key={projectKey}
              chunks={activeTab === "console" ? terminal : NO_OUTPUT}
              browserLogs={snapshot.browserLogs}
              runningCommand={snapshot.runningCommand}
              typedCommandRuns={snapshot.typedCommandRuns}
              theme={resolvedTheme}
              detectedError={detectedError}
              autoRepairActive={autoRepair.active}
              onFixWithAi={(trace) => void store.triggerRepair(trace, 1)}
              onRunCommand={(cmd) => store.runTerminalCommand(cmd)}
              onStopCommand={store.stopTerminalCommand}
              onRestartServer={() => store.restartDevServer()}
              onClear={() => store.clearTerminal()}
              onClearBrowserLogs={() => store.clearBrowserLogs()}
            />
          </TabsContent>
          <TabsContent value="launch" className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-card p-4">
            {isWorkspaceOpening(snapshot) ? <Spinner size="md" /> : <LaunchGtmPanel snapshot={snapshot} store={store} />}
          </TabsContent>

          <TabsContent value="eliza_ceo" className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-card p-4">
            {isWorkspaceOpening(snapshot) ? <Spinner size="md" /> : <ElizaCeoPanel snapshot={snapshot} store={store} />}
          </TabsContent>
        </Tabs>
      </section>
    </main>
  );
}
