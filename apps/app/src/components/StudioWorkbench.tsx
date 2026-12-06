import { useState } from "react";
import {
  Bot,
  ChevronRight,
  Code2,
  ExternalLink,
  Eye,
  FileCode2,
  Monitor,
  RefreshCw,
  Rocket,
  Smartphone,
  Tablet,
  Terminal as TerminalIcon,
  Wrench,
} from "lucide-react";
import {
  Alert,
  Button,
  ScrollArea,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@repo/ui";
import type { ChatFileAction, ChatShellAction } from "@repo/contracts";
import type {
  PlatformSnapshot,
  PlatformStore,
  PreviewViewport,
  StudioTab,
} from "../state/platform-store.ts";
import { ChatMarkdown } from "./ChatMarkdown.tsx";
import { ElizaCeoPanel } from "./ElizaCeoPanel.tsx";
import { LaunchGtmPanel } from "./LaunchGtmPanel.tsx";
import { PromptComposer } from "./PromptComposer.tsx";
import { StudioCodeView } from "./StudioCodeView.tsx";
import { StudioTerminalView } from "./StudioTerminalView.tsx";

export interface StudioWorkbenchProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

function viewportWidthClass(viewport: PreviewViewport): string {
  if (viewport === "mobile") return "max-w-sm";
  if (viewport === "tablet") return "max-w-3xl";
  return "w-full";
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

function StudioChatRail({
  snapshot,
  store,
  splitPercent,
}: StudioWorkbenchProps & { readonly splitPercent: number }) {
  const {
    activeWorkspace,
    messages,
    streamingDraft,
    selectedLane,
    auth,
    busyChat,
    busyEnhance,
    runtimeStatus,
    autoRepair,
  } = snapshot;
  const tier = auth.billing?.tier ?? "free";

  return (
    <section
      data-pane="studio"
      aria-labelledby="studio-heading"
      style={{ flexBasis: `${splitPercent}%` }}
      className="flex min-h-0 shrink-0 flex-col border-b border-border bg-background lg:border-r lg:border-b-0"
    >
      <div className="flex h-11 items-center justify-between gap-2 border-b border-border px-3.5">
        <h1
          id="studio-heading"
          tabIndex={-1}
          className="truncate text-xs font-medium text-foreground outline-none"
        >
          {activeWorkspace?.title ?? "Builder Studio"}
        </h1>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {autoRepair.active ? (
            <span className="inline-flex items-center gap-1.5 text-warn">
              <Spinner size="sm" aria-hidden />
              <span>
                Repair {autoRepair.attempt}/{autoRepair.maxAttempts}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <span
                className={`size-1.5 rounded-full ${
                  runtimeStatus === "ready"
                    ? "bg-ok"
                    : runtimeStatus === "error"
                      ? "bg-destructive"
                      : "bg-muted-foreground"
                }`}
              />
              <span>{runtimeStatus === "ready" ? "Ready" : runtimeStatus}</span>
            </span>
          )}
        </div>
      </div>

      {autoRepair.active && (
        <div className="border-b border-border px-3.5 py-2">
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

      {!autoRepair.active && autoRepair.manualError && (
        <div className="border-b border-border px-3.5 py-2">
          <Alert variant="destructive">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="line-clamp-2 text-xs">{autoRepair.manualError}</span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void store.triggerRepair(autoRepair.manualError ?? "Runtime error", 1)}
                className="h-7 px-2.5 text-xs"
              >
                <Wrench className="size-3" aria-hidden="true" />
                <span>Fix with AI</span>
              </Button>
            </div>
          </Alert>
        </div>
      )}

      <ScrollArea className="min-h-0 flex-1 px-3.5 py-4">
        <div className="flex flex-col gap-5">
          {messages.map((msg) => (
            <article
              key={msg.id}
              className={
                msg.role === "user"
                  ? "ml-8 flex flex-col gap-2 rounded-xl bg-muted/70 px-3.5 py-2.5 text-sm text-foreground"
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
                  onOpenFile={(path) => {
                    store.selectFile(path);
                    store.setActiveTab("code");
                  }}
                />
              )}
            </article>
          ))}

          {streamingDraft && (
            <article className="flex flex-col gap-2 px-0.5 text-sm text-foreground">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Spinner size="sm" aria-hidden />
                <span>Applying changes...</span>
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
        </div>
      </ScrollArea>

      <div className="border-t border-border p-3">
        <PromptComposer
          lane={selectedLane}
          tier={tier}
          busy={busyChat}
          busyEnhance={busyEnhance}
          compact
          placeholder="Ask for a change, fix, or run '/goal <objective>' for Eliza CEO..."
          onLaneChange={(lane) => store.setLane(lane)}
          onSubmit={(prompt, attachments) => void store.sendPrompt(prompt, true, attachments)}
          onEnhance={(prompt) => store.enhancePrompt(prompt)}
          onStop={() => store.stopStreaming()}
        />
      </div>
    </section>
  );
}

function StudioPreviewStage({ snapshot, store }: StudioWorkbenchProps) {
  const { activePreviewUrl, previewViewport } = snapshot;

  return (
    <div className="flex min-h-96 flex-1 justify-center overflow-hidden rounded-xl border border-border bg-background">
      {activePreviewUrl ? (
        <iframe
          ref={store.attachPreviewIframe}
          src={activePreviewUrl}
          title="Live application preview"
          className={`block h-full border-none bg-background transition-all ${viewportWidthClass(previewViewport)}`}
        />
      ) : (
        <div className="flex flex-col items-center justify-center gap-3 p-8 text-center">
          <Spinner size="md" aria-hidden />
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium text-foreground">Starting live preview</p>
            <p className="max-w-xs text-xs text-muted-foreground">
              Mounting your app inside an isolated browser runtime.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

export function StudioWorkbench({ snapshot, store }: StudioWorkbenchProps) {
  const [splitPercent, setSplitPercent] = useState(36);
  const {
    activeTab,
    previewViewport,
    files,
    fileTree,
    selectedFilePath,
    terminal,
    activePreviewUrl,
    previewState,
    autoRepair,
    resolvedTheme,
  } = snapshot;

  const activePreviewError = previewState?.crashed
    ? (previewState.lastError ?? "Runtime preview error")
    : autoRepair.manualError;

  const onDragStart = (startEvent: React.PointerEvent<HTMLDivElement>) => {
    const startX = startEvent.clientX;
    const startPct = splitPercent;
    const width = window.innerWidth || 1200;
    const onMove = (moveEvent: PointerEvent) => {
      const deltaPct = ((moveEvent.clientX - startX) / width) * 100;
      setSplitPercent(Math.min(56, Math.max(26, Math.round(startPct + deltaPct))));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <main className="flex min-h-0 flex-1 flex-col overflow-hidden lg:h-[calc(100dvh-3.5rem)] lg:flex-row">
      <StudioChatRail snapshot={snapshot} store={store} splitPercent={splitPercent} />

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize chat and workbench panes"
        tabIndex={0}
        onPointerDown={onDragStart}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") setSplitPercent((pct) => Math.max(26, pct - 3));
          if (event.key === "ArrowRight") setSplitPercent((pct) => Math.min(56, pct + 3));
        }}
        className="hidden w-px cursor-col-resize bg-border transition-colors hover:bg-foreground/40 focus-visible:bg-foreground lg:block"
      />

      <section
        data-pane="studio"
        aria-label="Browser builder workbench"
        className="flex min-h-0 flex-1 flex-col bg-muted/20 p-3"
      >
        <Tabs
          value={activeTab}
          onValueChange={(value) => store.setActiveTab(value as StudioTab)}
          className="flex min-h-0 flex-1 flex-col gap-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TabsList className="h-8 bg-card/80">
              <TabsTrigger value="preview" className="h-7 px-2.5 text-xs">
                <Eye className="size-3.5" aria-hidden="true" />
                <span>Preview</span>
              </TabsTrigger>
              <TabsTrigger value="code" className="h-7 px-2.5 text-xs">
                <Code2 className="size-3.5" aria-hidden="true" />
                <span>Code</span>
              </TabsTrigger>
              <TabsTrigger value="console" className="h-7 px-2.5 text-xs">
                <TerminalIcon className="size-3.5" aria-hidden="true" />
                <span>Console</span>
              </TabsTrigger>
              <TabsTrigger value="launch" className="h-7 px-2.5 text-xs">
                <Rocket className="size-3.5" aria-hidden="true" />
                <span>Launch</span>
              </TabsTrigger>
              <TabsTrigger value="eliza_ceo" className="h-7 px-2.5 text-xs">
                <Bot className="size-3.5" aria-hidden="true" />
                <span>Eliza CEO</span>
              </TabsTrigger>
            </TabsList>

            <div className="flex flex-wrap items-center gap-1.5">
              {activePreviewError && !autoRepair.active && (
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => void store.triggerRepair(activePreviewError, 1)}
                  className="h-8 gap-1.5 rounded-lg px-2.5 text-xs"
                >
                  <Wrench className="size-3.5" aria-hidden="true" />
                  <span>Fix with AI</span>
                </Button>
              )}

              {activeTab === "preview" && (
                <>
                  <div className="inline-flex items-center rounded-lg border border-border bg-card p-0.5">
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
                    variant="outline"
                    size="icon"
                    aria-label="Reload live preview"
                    onClick={() => store.reloadPreview()}
                    className="size-8 rounded-lg"
                  >
                    <RefreshCw className="size-3.5" aria-hidden="true" />
                  </Button>

                  {activePreviewUrl && (
                    <Button
                      variant="outline"
                      size="icon"
                      aria-label="Open preview in new tab"
                      className="size-8 rounded-lg"
                      asChild
                    >
                      <a href={activePreviewUrl} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className="size-3.5" aria-hidden="true" />
                      </a>
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>

          <TabsContent value="preview" className="flex min-h-0 flex-1 flex-col">
            <StudioPreviewStage snapshot={snapshot} store={store} />
          </TabsContent>

          <TabsContent value="code" className="min-h-0 flex-1">
            <StudioCodeView
              fileTree={fileTree}
              files={files}
              selectedFilePath={selectedFilePath}
              theme={resolvedTheme}
              onSelectFile={(path) => store.selectFile(path)}
              onChangeContent={(path, content) => void store.updateFileContent(path, content)}
            />
          </TabsContent>

          <TabsContent value="console" className="min-h-0 flex-1">
            <StudioTerminalView chunks={terminal} theme={resolvedTheme} />
          </TabsContent>
          <TabsContent value="launch" className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-card p-4">
            <LaunchGtmPanel snapshot={snapshot} store={store} />
          </TabsContent>

          <TabsContent value="eliza_ceo" className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-card p-4">
            <ElizaCeoPanel snapshot={snapshot} store={store} />
          </TabsContent>
        </Tabs>
      </section>
    </main>
  );
}
