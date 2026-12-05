import { FileCode2, Folder } from "lucide-react";
import type { VivariFileNode } from "@repo/contracts";
import { Badge, ScrollArea, Textarea } from "@repo/ui";
import { type MountedCodeEditor, loadVivariStudioModule } from "../vivari/bridge.ts";

export interface StudioCodeViewProps {
  readonly fileTree: readonly VivariFileNode[];
  readonly files: Readonly<Record<string, string>>;
  readonly selectedFilePath: string | null;
  readonly theme: "light" | "dark";
  readonly onSelectFile: (path: string) => void;
  readonly onChangeContent: (path: string, content: string) => void;
}

function FileTreeBranch({
  nodes,
  selectedFilePath,
  depth,
  onSelectFile,
}: {
  readonly nodes: readonly VivariFileNode[];
  readonly selectedFilePath: string | null;
  readonly depth: number;
  readonly onSelectFile: (path: string) => void;
}) {
  return (
    <ul className="flex flex-col gap-0.5">
      {nodes.map((node) => {
        const isSelected = node.path === selectedFilePath;
        return (
          <li key={node.path}>
            {node.kind === "directory" ? (
              <div className="flex flex-col">
                <div
                  className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground"
                  style={{ paddingInlineStart: `${depth * 12 + 8}px` }}
                >
                  <Folder className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{node.name}</span>
                </div>
                {node.children && node.children.length > 0 && (
                  <FileTreeBranch
                    nodes={node.children}
                    selectedFilePath={selectedFilePath}
                    depth={depth + 1}
                    onSelectFile={onSelectFile}
                  />
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => onSelectFile(node.path)}
                style={{ paddingInlineStart: `${depth * 12 + 8}px` }}
                className={
                  isSelected
                    ? "flex w-full items-center gap-1.5 rounded-md bg-accent px-2 py-1 text-left text-xs font-medium text-accent-foreground"
                    : "flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs text-foreground hover:bg-muted"
                }
              >
                <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="truncate">{node.name}</span>
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function CodeMirrorHost({
  filePath,
  content,
  theme,
  onChange,
}: {
  readonly filePath: string;
  readonly content: string;
  readonly theme: "light" | "dark";
  readonly onChange: (nextValue: string) => void;
}) {
  const canMountCodeMirror =
    typeof document !== "undefined" && typeof Range !== "undefined" && typeof Range.prototype.getClientRects === "function";

  if (!canMountCodeMirror) {
    return (
      <Textarea
        aria-label={`Code editor for ${filePath}`}
        value={content}
        onChange={(event) => onChange(event.target.value)}
        className="h-full min-h-72 flex-1 rounded-none border-none font-mono text-xs"
      />
    );
  }

  const attachEditor = (container: HTMLDivElement | null) => {
    if (!container) return;
    let disposed = false;
    let mounted: MountedCodeEditor | null = null;
    void loadVivariStudioModule()
      .then((mod) => {
        if (disposed) return;
        mounted = mod.mountCodeEditor(container, {
          filePath,
          content,
          theme,
          onChange,
        });
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      mounted?.dispose();
    };
  };

  return <div ref={attachEditor} className="min-h-0 flex-1 overflow-auto bg-background font-mono text-xs" />;
}

export function StudioCodeView({
  fileTree,
  files,
  selectedFilePath,
  theme,
  onSelectFile,
  onChangeContent,
}: StudioCodeViewProps) {
  const activePath = selectedFilePath ?? Object.keys(files)[0] ?? null;
  const activeContent = activePath ? (files[activePath] ?? "") : "";

  return (
    <div className="grid h-full min-h-0 grid-cols-1 overflow-hidden rounded-lg border border-border bg-card sm:grid-cols-[220px_1fr]">
      <aside aria-label="Workspace files" className="flex min-h-0 flex-col border-b border-border sm:border-r sm:border-b-0">
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <span className="text-xs font-semibold text-foreground">Files</span>
          <Badge variant="outline">{Object.keys(files).length}</Badge>
        </div>
        <ScrollArea className="min-h-0 flex-1 p-1.5">
          {fileTree.length === 0 ? (
            <p className="px-2 py-4 text-xs text-muted-foreground">No files generated yet.</p>
          ) : (
            <FileTreeBranch
              nodes={fileTree}
              selectedFilePath={activePath}
              depth={0}
              onSelectFile={onSelectFile}
            />
          )}
        </ScrollArea>
      </aside>

      <div className="flex min-h-0 flex-col">
        <div className="flex items-center justify-between border-b border-border bg-muted/40 px-3 py-2">
          <span className="truncate font-mono text-xs text-foreground">
            {activePath ?? "Select a file"}
          </span>
          <Badge variant="secondary">Live HMR</Badge>
        </div>
        {activePath ? (
          <CodeMirrorHost
            key={`${activePath}:${theme}`}
            filePath={activePath}
            content={activeContent}
            theme={theme}
            onChange={(nextValue) => onChangeContent(activePath, nextValue)}
          />
        ) : (
          <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
            Send a build prompt to generate project files in Vivari.
          </div>
        )}
      </div>
    </div>
  );
}
