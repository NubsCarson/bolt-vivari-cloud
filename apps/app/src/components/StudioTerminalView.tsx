import { Terminal as TerminalIcon } from "lucide-react";
import type { VivariTerminalChunk } from "@repo/contracts";
import { Badge } from "@repo/ui";
import { type MountedTerminal, loadVivariStudioModule } from "../vivari/bridge.ts";

export interface StudioTerminalViewProps {
  readonly chunks: readonly VivariTerminalChunk[];
  readonly theme: "light" | "dark";
}

export function StudioTerminalView({ chunks, theme }: StudioTerminalViewProps) {
  const canMountXterm =
    typeof document !== "undefined" &&
    typeof HTMLCanvasElement !== "undefined" &&
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function";

  const attachTerminal = (container: HTMLDivElement | null) => {
    if (!container || !canMountXterm) return;
    let disposed = false;
    let mounted: MountedTerminal | null = null;
    void loadVivariStudioModule()
      .then((mod) => {
        if (disposed) return;
        mounted = mod.mountTerminal(container, { theme, readOnly: true });
        for (const chunk of chunks) {
          mounted.write(chunk.data);
        }
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      mounted?.dispose();
    };
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex items-center justify-between border-b border-border bg-muted/40 px-3 py-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <TerminalIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <span>Vivari Runtime Terminal</span>
        </div>
        <Badge variant="outline">{chunks.length} lines</Badge>
      </div>

      {canMountXterm ? (
        <div
          key={`${theme}:${chunks.length}`}
          ref={attachTerminal}
          className="min-h-0 flex-1 overflow-hidden bg-background p-2"
        />
      ) : (
        <pre className="min-h-0 flex-1 overflow-auto bg-background p-3 font-mono text-xs text-foreground">
          {chunks.length > 0
            ? chunks.map((chunk) => chunk.data).join("")
            : "Vivari terminal ready. Commands run in the in-browser workspace."}
        </pre>
      )}
    </div>
  );
}
