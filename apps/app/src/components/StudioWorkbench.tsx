import { useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  CheckCircle2,
  Cloud,
  Code2,
  Download,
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
  Badge,
  Button,
  ScrollArea,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@repo/ui";
import type {
  PlatformSnapshot,
  PlatformStore,
  PreviewViewport,
  StudioTab,
} from "../state/platform-store.ts";
import { ChatMarkdown } from "./ChatMarkdown.tsx";
import { CloudPanel } from "./CloudPanel.tsx";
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
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Back to chat home"
            onClick={() => store.returnHome()}
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
          </Button>
          <h1
            id="studio-heading"
            tabIndex={-1}
            className="truncate text-sm font-semibold text-foreground outline-none"
          >
            {activeWorkspace?.title ?? "Builder Studio"}
          </h1>
        </div>
        <div className="flex items-center gap-1.5">
          {autoRepair.active && (
            <Badge variant="warn">
              <Wrench className="size-3" aria-hidden="true" />
              <span>
                Repair {autoRepair.attempt}/{autoRepair.maxAttempts}
              </span>
            </Badge>
          )}
          <Badge variant={runtimeStatus === "ready" ? "ok" : runtimeStatus === "error" ? "destructive" : "info"}>
            {runtimeStatus === "ready" ? "Live" : runtimeStatus}
          </Badge>
        </div>
      </div>

      {autoRepair.active && (
        <div className="border-b border-border px-3 py-2">
          <Alert variant="info">
            <div className="flex items-center gap-2">
              <Spinner size="sm" aria-hidden />
              <div className="flex flex-col text-xs">
                <span className="font-semibold">
                  Auto-repairing preview (attempt {autoRepair.attempt}/{autoRepair.maxAttempts})
                </span>
                {autoRepair.diagnosis && <span className="text-muted-foreground">{autoRepair.diagnosis}</span>}
              </div>
            </div>
          </Alert>
        </div>
      )}

      {!autoRepair.active && autoRepair.manualError && (
        <div className="border-b border-border px-3 py-2">
          <Alert variant="destructive">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-col text-xs">
                <span className="font-semibold">Preview error needs attention</span>
                <span className="line-clamp-2">{autoRepair.manualError}</span>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void store.triggerRepair(autoRepair.manualError ?? "Runtime error", 1)}
              >
                <Wrench className="size-3.5" aria-hidden="true" />
                <span>Retry Repair</span>
              </Button>
            </div>
          </Alert>
        </div>
      )}

      <ScrollArea className="min-h-0 flex-1 px-3 py-3">
        <div className="flex flex-col gap-3">
          {messages.map((msg) => (
            <article
              key={msg.id}
              className={
                msg.role === "user"
                  ? "ml-6 rounded-xl border border-primary/20 bg-primary/8 px-3.5 py-2.5 text-sm text-foreground"
                  : "mr-2 flex flex-col gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm text-foreground"
              }
            >
              {msg.role === "assistant" ? (
                <ChatMarkdown content={msg.content.text} />
              ) : (
                <p className="leading-relaxed whitespace-pre-wrap">{msg.content.text}</p>
              )}
              {msg.content.fileOps && msg.content.fileOps.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {msg.content.fileOps.map((op) => (
                    <button
                      key={`${msg.id}:${op.op}:${op.path}`}
                      type="button"
                      onClick={() => {
                        store.selectFile(op.path);
                        store.setActiveTab("code");
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-xs text-foreground hover:bg-accent"
                    >
                      <FileCode2 className="size-3 text-primary" aria-hidden="true" />
                      <span>
                        {op.op} {op.path}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {msg.content.shellOps && msg.content.shellOps.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {msg.content.shellOps.map((shell) => (
                    <Badge key={`${msg.id}:${shell.command}:${shell.cwd ?? ""}`} variant="outline" className="font-mono">
                      $ {shell.command}
                    </Badge>
                  ))}
                </div>
              )}
              {msg.role === "assistant" && (msg.modelId || msg.creditsCharged > 0) && (
                <div className="flex items-center justify-between pt-1 text-xs text-muted-foreground">
                  <span className="font-mono">{msg.modelId ?? "cloud-router"}</span>
                  {msg.creditsCharged > 0 && <span className="tabular-nums">{msg.creditsCharged} cr</span>}
                </div>
              )}
            </article>
          ))}

          {streamingDraft && (
            <article className="mr-2 flex flex-col gap-2 rounded-xl border border-primary/30 bg-card px-3.5 py-2.5 text-sm text-foreground">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Spinner size="sm" aria-hidden />
                <span className="motion-safe:animate-pulse">Streaming changes into Vivari...</span>
              </div>
              {streamingDraft.text && <ChatMarkdown content={streamingDraft.text} />}
              {streamingDraft.fileOps.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {streamingDraft.fileOps.map((op) => (
                    <Badge key={`stream:${op.op}:${op.path}`} variant="secondary" className="font-mono">
                      {op.op} {op.path}
                    </Badge>
                  ))}
                </div>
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
          compact
          placeholder="Describe a feature, fix, or run '/goal <objective>' for Eliza CEO..."
          onLaneChange={(lane) => store.setLane(lane)}
          onSubmit={(prompt) => void store.sendPrompt(prompt, true)}
          onStop={() => store.stopStreaming()}
        />
      </div>
    </section>
  );
}

function StudioPreviewStage({ snapshot, store }: StudioWorkbenchProps) {
  const { previewState, activePreviewUrl, previewViewport } = snapshot;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-1.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          {previewState?.crashed ? (
            <AlertTriangle className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="size-3.5 shrink-0 text-ok" aria-hidden="true" />
          )}
          <span className="truncate font-mono text-muted-foreground">
            {activePreviewUrl ?? "Booting isolated Vivari preview..."}
          </span>
        </div>
        <Badge variant={previewState?.crashed ? "destructive" : previewState?.ready ? "ok" : "secondary"}>
          {previewState?.crashed ? "Recovering" : previewState?.ready ? "Healthy" : "Starting"}
        </Badge>
      </div>

      <div className="flex min-h-96 flex-1 justify-center overflow-hidden rounded-lg border border-border bg-background shadow-sm">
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
              <p className="text-sm font-medium text-foreground">
                Preparing in-browser Vivari runtime
              </p>
              <p className="max-w-sm text-xs text-muted-foreground">
                Your app mounts inside an isolated browser sandbox with live HMR and automatic crash
                recovery.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function StudioWorkbench({ snapshot, store }: StudioWorkbenchProps) {
  const [splitPercent, setSplitPercent] = useState(38);
  const {
    activeTab,
    previewViewport,
    files,
    fileTree,
    selectedFilePath,
    terminal,
    activePreviewUrl,
    resolvedTheme,
  } = snapshot;

  const onDragStart = (startEvent: React.PointerEvent<HTMLDivElement>) => {
    const startX = startEvent.clientX;
    const startPct = splitPercent;
    const width = window.innerWidth || 1200;
    const onMove = (moveEvent: PointerEvent) => {
      const deltaPct = ((moveEvent.clientX - startX) / width) * 100;
      setSplitPercent(Math.min(58, Math.max(26, Math.round(startPct + deltaPct))));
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
          if (event.key === "ArrowRight") setSplitPercent((pct) => Math.min(58, pct + 3));
        }}
        className="hidden w-1.5 cursor-col-resize bg-border/60 transition-colors hover:bg-primary/50 focus-visible:bg-primary lg:block"
      />

      <section
        data-pane="studio"
        aria-label="Browser builder workbench"
        className="flex min-h-0 flex-1 flex-col bg-muted/25 p-3"
      >
        <Tabs
          value={activeTab}
          onValueChange={(value) => store.setActiveTab(value as StudioTab)}
          className="flex min-h-0 flex-1 flex-col gap-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TabsList>
              <TabsTrigger value="preview">
                <Eye className="size-3.5" aria-hidden="true" />
                <span>Preview</span>
              </TabsTrigger>
              <TabsTrigger value="code">
                <Code2 className="size-3.5" aria-hidden="true" />
                <span>Code</span>
              </TabsTrigger>
              <TabsTrigger value="terminal">
                <TerminalIcon className="size-3.5" aria-hidden="true" />
                <span>Terminal</span>
              </TabsTrigger>
              <TabsTrigger value="cloud">
                <Cloud className="size-3.5" aria-hidden="true" />
                <span>Cloud</span>
              </TabsTrigger>
              <TabsTrigger value="launch">
                <Rocket className="size-3.5" aria-hidden="true" />
                <span>Launch</span>
              </TabsTrigger>
              <TabsTrigger value="eliza_ceo">
                <Bot className="size-3.5" aria-hidden="true" />
                <span>Eliza CEO</span>
              </TabsTrigger>
            </TabsList>

            <div className="flex flex-wrap items-center gap-1.5">
              {activeTab === "preview" && (
                <>
                  <div className="inline-flex items-center rounded-md border border-border bg-card p-0.5">
                    <Button
                      variant={previewViewport === "desktop" ? "secondary" : "ghost"}
                      size="icon"
                      aria-label="Desktop preview width"
                      onClick={() => store.setPreviewViewport("desktop")}
                      className="size-7"
                    >
                      <Monitor className="size-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      variant={previewViewport === "tablet" ? "secondary" : "ghost"}
                      size="icon"
                      aria-label="Tablet preview width"
                      onClick={() => store.setPreviewViewport("tablet")}
                      className="size-7"
                    >
                      <Tablet className="size-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      variant={previewViewport === "mobile" ? "secondary" : "ghost"}
                      size="icon"
                      aria-label="Mobile preview width"
                      onClick={() => store.setPreviewViewport("mobile")}
                      className="size-7"
                    >
                      <Smartphone className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>

                  <Button
                    variant="outline"
                    size="icon"
                    aria-label="Reload live preview"
                    onClick={() => store.reloadPreview()}
                    className="size-8"
                  >
                    <RefreshCw className="size-3.5" aria-hidden="true" />
                  </Button>
                  {activePreviewUrl && (
                    <Button variant="outline" size="icon" aria-label="Open preview in new tab" className="size-8" asChild>
                      <a href={activePreviewUrl} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className="size-3.5" aria-hidden="true" />
                      </a>
                    </Button>
                  )}
                </>
              )}

              <Button
                variant="outline"
                size="sm"
                onClick={() => void store.exportWorkspaceZip()}
                aria-label="Export workspace as ZIP"
              >
                <Download className="size-3.5" aria-hidden="true" />
                <span data-toolbar-label="">Export ZIP</span>
              </Button>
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

          <TabsContent value="terminal" className="min-h-0 flex-1">
            <StudioTerminalView chunks={terminal} theme={resolvedTheme} />
          </TabsContent>

          <TabsContent value="cloud" className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-card p-4">
            <CloudPanel snapshot={snapshot} store={store} />
          </TabsContent>

          <TabsContent value="launch" className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-card p-4">
            <LaunchGtmPanel snapshot={snapshot} store={store} />
          </TabsContent>

          <TabsContent value="eliza_ceo" className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-card p-4">
            <ElizaCeoPanel snapshot={snapshot} store={store} />
          </TabsContent>
        </Tabs>
      </section>
    </main>
  );
}
