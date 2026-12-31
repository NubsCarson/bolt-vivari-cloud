import { useState } from "react";
import {
  Check,
  Copy,
  CornerDownLeft,
  Globe,
  RotateCw,
  Square,
  Terminal as TerminalIcon,
  Trash2,
  Wrench,
} from "lucide-react";
import type { VivariBrowserLogEntry, VivariTerminalChunk } from "@repo/contracts";
import { Badge, Button, Input } from "@repo/ui";
import { stripAnsi } from "../state/studio-errors.ts";

export interface StudioTerminalViewProps {
  readonly chunks: readonly VivariTerminalChunk[];
  readonly browserLogs?: readonly VivariBrowserLogEntry[];
  readonly runningCommand?: string | null;
  readonly typedCommandRuns?: boolean;
  readonly theme: "light" | "dark";
  readonly detectedError?: string | null;
  readonly autoRepairActive?: boolean;
  readonly onFixWithAi?: (errorTrace: string) => void;
  readonly onRunCommand?: (command: string) => Promise<void> | void;
  readonly onStopCommand?: () => void;
  readonly onRestartServer?: () => Promise<void> | void;
  readonly onClear?: () => void;
  readonly onClearBrowserLogs?: () => void;
}

function chunkStreamClass(stream: VivariTerminalChunk["stream"]): string {
  if (stream === "stderr") return "text-destructive";
  if (stream === "system") return "text-muted-foreground";
  return "text-foreground";
}

function buildKeyedChunks(
  chunks: readonly VivariTerminalChunk[],
): readonly { readonly key: string; readonly chunk: VivariTerminalChunk }[] {
  const seen = new Map<string, number>();
  return chunks.map((chunk) => {
    const base = `${String(chunk.timestamp)}:${chunk.stream}:${chunk.data.slice(0, 24)}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { key: `${base}:${String(count)}`, chunk };
  });
}

function browserLogBadgeVariant(level: VivariBrowserLogEntry["level"]): "destructive" | "warn" | "outline" {
  if (level === "error" || level === "network") return "destructive";
  if (level === "warn") return "warn";
  return "outline";
}

function RuntimeOutputPane({ chunks }: Pick<StudioTerminalViewProps, "chunks">) {
  return (
    <div
      data-scroll="console"
      data-obsidian="scroll"
      role="log"
      aria-label="Workspace console output"
      className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto overscroll-contain bg-background p-3 font-mono text-xs leading-relaxed"
    >
      {chunks.length === 0 ? (
        <p className="mb-auto text-muted-foreground">
          Terminal ready. Run commands inside your browser workspace below.
        </p>
      ) : (
        <div className="mb-auto flex flex-col gap-0.5">
          {buildKeyedChunks(chunks).map(({ key, chunk }) => (
            <span
              key={key}
              className={`whitespace-pre-wrap break-words ${chunkStreamClass(chunk.stream)}`}
            >
              {stripAnsi(chunk.data)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function BrowserLogsPane({
  browserLogs,
  autoRepairActive,
  onFixWithAi,
}: {
  readonly browserLogs: readonly VivariBrowserLogEntry[];
  readonly autoRepairActive: boolean;
  readonly onFixWithAi?: (errorTrace: string) => void;
}) {
  return (
    <div
      data-scroll="browser-logs"
      role="log"
      aria-label="Browser preview logs"
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-background p-3 font-mono text-xs leading-relaxed"
    >
      {browserLogs.length === 0 ? (
        <p className="text-muted-foreground">
          No browser warnings, errors, or failed network requests captured yet.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {browserLogs.map((entry) => (
            <li
              key={entry.id}
              className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-border bg-card/60 px-2.5 py-2"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex items-center gap-2">
                  <Badge variant={browserLogBadgeVariant(entry.level)}>
                    {entry.level === "network" && entry.status
                      ? `HTTP ${String(entry.status)}`
                      : entry.level.toUpperCase()}
                  </Badge>
                  {entry.url && (
                    <span className="truncate text-muted-foreground">{entry.url}</span>
                  )}
                </div>
                <span className="whitespace-pre-wrap break-words text-foreground">
                  {entry.message}
                </span>
              </div>
              {(entry.level === "error" || entry.level === "network") &&
                !autoRepairActive &&
                onFixWithAi && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      onFixWithAi(
                        entry.url ? `${entry.message} (${entry.url})` : entry.message,
                      )
                    }
                    className="h-6 shrink-0 gap-1 px-2 text-xs"
                  >
                    <Wrench className="size-3" aria-hidden="true" />
                    <span>Fix with AI</span>
                  </Button>
                )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TerminalCommandForm({
  command,
  running,
  canStop,
  history,
  historyIndex,
  onCommandChange,
  onHistorySelect,
  onStop,
  onSubmit,
}: {
  readonly command: string;
  readonly running: boolean;
  readonly canStop: boolean;
  readonly history: readonly string[];
  readonly historyIndex: number;
  readonly onCommandChange: (value: string) => void;
  readonly onHistorySelect: (nextIndex: number, value: string) => void;
  readonly onStop?: () => void;
  readonly onSubmit: () => void;
}) {
  return (
    <form
      className="flex shrink-0 items-center gap-2 border-t border-border bg-muted/20 px-3 py-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <span className="font-mono text-xs text-muted-foreground select-none" aria-hidden="true">
        $
      </span>
      <Input
        id="studio-terminal-command"
        name="terminalCommand"
        aria-label="Run terminal command"
        placeholder="Run command (e.g. npm run build, npm install)..."
        value={command}
        readOnly={running}
        onChange={(event) => onCommandChange(event.target.value)}
        onKeyDown={(event) => {
          if (running) return;
          if (event.key === "ArrowUp" && history.length > 0) {
            event.preventDefault();
            const nextIndex = Math.min(history.length - 1, historyIndex + 1);
            onHistorySelect(nextIndex, history[nextIndex] ?? "");
          } else if (event.key === "ArrowDown" && historyIndex >= 0) {
            event.preventDefault();
            const nextIndex = historyIndex - 1;
            onHistorySelect(nextIndex, nextIndex >= 0 ? (history[nextIndex] ?? "") : "");
          }
        }}
        className="h-8 flex-1 border-none bg-transparent px-1 font-mono text-xs shadow-none read-only:opacity-50 focus-visible:ring-0"
      />
      {canStop && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label="Stop command"
          onClick={onStop}
          className="h-7 shrink-0 gap-1 px-2.5 text-xs"
        >
          <span>Stop</span>
          <Square className="size-3" aria-hidden="true" />
        </Button>
      )}
      {!(running && canStop) && (
        <Button
          type="submit"
          variant="outline"
          size="sm"
          loading={running}
          disabled={command.trim().length === 0}
          className="h-7 shrink-0 gap-1 px-2.5 text-xs"
        >
          <span>Run</span>
          <CornerDownLeft className="size-3" aria-hidden="true" />
        </Button>
      )}
    </form>
  );
}

export function StudioTerminalView({
  chunks,
  browserLogs = [],
  runningCommand = null,
  typedCommandRuns = false,
  detectedError = null,
  autoRepairActive = false,
  onFixWithAi,
  onRunCommand,
  onStopCommand,
  onRestartServer,
  onClear,
  onClearBrowserLogs,
}: StudioTerminalViewProps) {
  const [pane, setPane] = useState<"runtime" | "browser">("runtime");
  const [command, setCommand] = useState("");
  const [running, setRunning] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [copiedCount, setCopiedCount] = useState<number | null>(null);
  const [history, setHistory] = useState<readonly string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);

  const handleCopy = () => {
    const text =
      pane === "runtime"
        ? chunks.map((chunk) => stripAnsi(chunk.data)).join("")
        : browserLogs
            .map((entry) => `[${entry.level.toUpperCase()}] ${entry.message}${entry.url ? ` (${entry.url})` : ""}`)
            .join("\n");
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => undefined);
    }
    setCopiedCount(pane === "runtime" ? chunks.length : browserLogs.length);
  };

  const handleRunCommand = async () => {
    const trimmed = command.trim();
    if (!trimmed || running || !onRunCommand) return;
    setRunning(true);
    setCommand("");
    setHistory((prev) => [trimmed, ...prev.filter((item) => item !== trimmed)].slice(0, 30));
    setHistoryIndex(-1);
    try {
      await onRunCommand(trimmed);
    } finally {
      setRunning(false);
    }
  };

  const handleRestartServer = async () => {
    if (!onRestartServer || restarting) return;
    setRestarting(true);
    try {
      await onRestartServer();
    } finally {
      setRestarting(false);
    }
  };

  const activeCount = pane === "runtime" ? chunks.length : browserLogs.length;
  const isCopied = copiedCount !== null && copiedCount === activeCount;
  const browserErrorCount = browserLogs.filter(
    (entry) => entry.level === "error" || entry.level === "network",
  ).length;
  const hasBrowserError = browserErrorCount > 0;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-panel">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-chrome/80 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div
            data-obsidian="segmented"
            className="inline-flex items-center rounded-lg p-0.5"
          >
            <button
              type="button"
              aria-pressed={pane === "runtime"}
              data-obsidian={pane === "runtime" ? "segmented-active" : undefined}
              onClick={() => {
                setPane("runtime");
                setCopiedCount(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-0.5 text-xs font-medium transition-[background-color,color,box-shadow] ${
                pane === "runtime"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <TerminalIcon className="size-3" aria-hidden="true" />
              <span>Runtime</span>
              <span className="font-mono text-[10px] opacity-75">{chunks.length}</span>
            </button>
            <button
              type="button"
              aria-pressed={pane === "browser"}
              data-obsidian={pane === "browser" ? "segmented-active" : undefined}
              onClick={() => {
                setPane("browser");
                setCopiedCount(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-0.5 text-xs font-medium transition-[background-color,color,box-shadow] ${
                pane === "browser"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Globe className="size-3" aria-hidden="true" />
              <span>Browser</span>
              <span className="font-mono text-[10px] opacity-75">{browserLogs.length}</span>
              {hasBrowserError && (
                <span className="size-1.5 rounded-full bg-destructive" aria-hidden="true" />
              )}
            </button>
          </div>

          {browserErrorCount > 0 && (
            <Badge variant="destructive" className="font-mono text-[10px] tabular-nums">
              {String(browserErrorCount)} {browserErrorCount === 1 ? "error" : "errors"}
            </Badge>
          )}

          {runningCommand && (
            <Badge variant="outline" className="gap-1.5 bg-surface-elevated font-mono text-[11px] shadow-control">
              <span
                data-obsidian="status-ping"
                className="size-1.5 rounded-full bg-ok"
                aria-hidden="true"
              />
              <span className="max-w-36 truncate">{runningCommand}</span>
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-1">
          {onRestartServer && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={restarting}
              onClick={() => void handleRestartServer()}
              className="h-7 gap-1 px-2 text-xs"
            >
              <RotateCw className="size-3" aria-hidden="true" />
              <span>Restart server</span>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={activeCount === 0}
            onClick={handleCopy}
            className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            {isCopied ? (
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
          </Button>
          {(pane === "runtime" ? onClear : onClearBrowserLogs) && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={activeCount === 0}
              onClick={() => {
                setCopiedCount(null);
                if (pane === "runtime") {
                  onClear?.();
                } else {
                  onClearBrowserLogs?.();
                }
              }}
              className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <Trash2 className="size-3" aria-hidden="true" />
              <span>Clear</span>
            </Button>
          )}
        </div>
      </div>

      {detectedError && !autoRepairActive && onFixWithAi && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-3 py-2 text-xs">
          <span className="line-clamp-2 min-w-0 flex-1 font-mono text-destructive">
            {detectedError}
          </span>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => onFixWithAi(detectedError)}
            className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
          >
            <Wrench className="size-3" aria-hidden="true" />
            <span>Fix with AI</span>
          </Button>
        </div>
      )}

      {pane === "runtime" ? (
        <RuntimeOutputPane chunks={chunks} />
      ) : (
        <BrowserLogsPane
          browserLogs={browserLogs}
          autoRepairActive={autoRepairActive}
          onFixWithAi={onFixWithAi}
        />
      )}

      {onRunCommand && (
        <TerminalCommandForm
          command={command}
          running={running}
          canStop={onStopCommand !== undefined && (running || typedCommandRuns)}
          onStop={onStopCommand}
          history={history}
          historyIndex={historyIndex}
          onCommandChange={(value) => {
            setCommand(value);
            setHistoryIndex(-1);
          }}
          onHistorySelect={(nextIndex, value) => {
            setHistoryIndex(nextIndex);
            setCommand(value);
          }}
          onSubmit={() => void handleRunCommand()}
        />
      )}
    </div>
  );
}
