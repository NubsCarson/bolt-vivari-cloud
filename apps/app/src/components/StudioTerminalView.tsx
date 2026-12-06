import { useState } from "react";
import { Check, Copy, CornerDownLeft, Terminal as TerminalIcon, Trash2, Wrench } from "lucide-react";
import type { VivariTerminalChunk } from "@repo/contracts";
import { Badge, Button, Input } from "@repo/ui";

export interface StudioTerminalViewProps {
  readonly chunks: readonly VivariTerminalChunk[];
  readonly theme: "light" | "dark";
  readonly detectedError?: string | null;
  readonly autoRepairActive?: boolean;
  readonly onFixWithAi?: (errorTrace: string) => void;
  readonly onRunCommand?: (command: string) => Promise<void> | void;
  readonly onClear?: () => void;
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

export function StudioTerminalView({
  chunks,
  detectedError = null,
  autoRepairActive = false,
  onFixWithAi,
  onRunCommand,
  onClear,
}: StudioTerminalViewProps) {
  const [command, setCommand] = useState("");
  const [running, setRunning] = useState(false);
  const [copiedCount, setCopiedCount] = useState<number | null>(null);
  const [history, setHistory] = useState<readonly string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);

  const handleCopy = () => {
    const text = chunks.map((chunk) => chunk.data).join("");
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => undefined);
    }
    setCopiedCount(chunks.length);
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

  const isCopied = copiedCount !== null && copiedCount === chunks.length;
  const keyedChunks = buildKeyedChunks(chunks);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <TerminalIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <span>Vivari Runtime Terminal</span>
          <Badge variant="outline">{chunks.length} lines</Badge>
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={chunks.length === 0}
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
          {onClear && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={chunks.length === 0}
              onClick={() => {
                setCopiedCount(null);
                onClear();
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

      <div
        data-scroll="console"
        role="log"
        aria-label="Workspace console output"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-background p-3 font-mono text-xs leading-relaxed"
      >
        {chunks.length === 0 ? (
          <p className="text-muted-foreground">
            Vivari terminal ready. Commands run in the in-browser workspace.
          </p>
        ) : (
          <div className="flex flex-col gap-0.5">
            {keyedChunks.map(({ key, chunk }) => (
              <span
                key={key}
                className={`whitespace-pre-wrap break-words ${chunkStreamClass(chunk.stream)}`}
              >
                {chunk.data}
              </span>
            ))}
          </div>
        )}
      </div>

      {onRunCommand && (
        <form
          className="flex shrink-0 items-center gap-2 border-t border-border bg-muted/20 px-3 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            void handleRunCommand();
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
            disabled={running}
            onChange={(event) => {
              setCommand(event.target.value);
              setHistoryIndex(-1);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowUp" && history.length > 0) {
                event.preventDefault();
                const nextIndex = Math.min(history.length - 1, historyIndex + 1);
                setHistoryIndex(nextIndex);
                setCommand(history[nextIndex] ?? "");
              } else if (event.key === "ArrowDown" && historyIndex >= 0) {
                event.preventDefault();
                const nextIndex = historyIndex - 1;
                setHistoryIndex(nextIndex);
                setCommand(nextIndex >= 0 ? (history[nextIndex] ?? "") : "");
              }
            }}
            className="h-8 flex-1 border-none bg-transparent px-1 font-mono text-xs shadow-none focus-visible:ring-0"
          />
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
        </form>
      )}
    </div>
  );
}
