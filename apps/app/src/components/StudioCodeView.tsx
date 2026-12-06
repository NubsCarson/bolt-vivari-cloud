import { useState } from "react";
import { Check, Copy, FileCode2, FilePlus2, Folder, Search, Trash2, X } from "lucide-react";
import type { VivariFileNode } from "@repo/contracts";
import { Badge, Button, Input, Textarea } from "@repo/ui";
import { type MountedCodeEditor, loadVivariStudioModule } from "../vivari/bridge.ts";

export interface StudioCodeViewProps {
  readonly fileTree: readonly VivariFileNode[];
  readonly files: Readonly<Record<string, string>>;
  readonly selectedFilePath: string | null;
  readonly theme: "light" | "dark";
  readonly onSelectFile: (path: string) => void;
  readonly onChangeContent: (path: string, content: string) => void;
  readonly onCreateFile?: (path: string, content?: string) => void;
  readonly onDeleteFile?: (path: string) => void;
}

function filterTreeNodes(
  nodes: readonly VivariFileNode[],
  query: string,
): readonly VivariFileNode[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return nodes;
  const filtered: VivariFileNode[] = [];
  for (const node of nodes) {
    if (node.kind === "directory") {
      const children = filterTreeNodes(node.children ?? [], normalized);
      if (children.length > 0 || node.path.toLowerCase().includes(normalized)) {
        filtered.push({ ...node, children });
      }
    } else if (
      node.name.toLowerCase().includes(normalized) ||
      node.path.toLowerCase().includes(normalized)
    ) {
      filtered.push(node);
    }
  }
  return filtered;
}

function FileTreeBranch({
  nodes,
  selectedFilePath,
  depth,
  onSelectFile,
  onDeleteFile,
}: {
  readonly nodes: readonly VivariFileNode[];
  readonly selectedFilePath: string | null;
  readonly depth: number;
  readonly onSelectFile: (path: string) => void;
  readonly onDeleteFile?: (path: string) => void;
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
                    onDeleteFile={onDeleteFile}
                  />
                )}
              </div>
            ) : (
              <div
                className={
                  isSelected
                    ? "group flex w-full items-center gap-1 rounded-md bg-accent pr-1 text-accent-foreground"
                    : "group flex w-full items-center gap-1 rounded-md pr-1 text-foreground hover:bg-muted"
                }
              >
                <button
                  type="button"
                  onClick={() => onSelectFile(node.path)}
                  style={{ paddingInlineStart: `${depth * 12 + 8}px` }}
                  className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pr-1 text-left text-xs font-medium"
                >
                  <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="truncate">{node.name}</span>
                </button>
                {onDeleteFile && (
                  <button
                    type="button"
                    aria-label={`Delete ${node.path}`}
                    title={`Delete ${node.path}`}
                    onClick={() => onDeleteFile(node.path)}
                    className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-background/80 hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100"
                  >
                    <Trash2 className="size-3" aria-hidden="true" />
                  </button>
                )}
              </div>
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
    typeof document !== "undefined" &&
    typeof Range !== "undefined" &&
    typeof Range.prototype.getClientRects === "function";

  if (!canMountCodeMirror) {
    return (
      <Textarea
        aria-label={`Code editor for ${filePath}`}
        value={content}
        onChange={(event) => onChange(event.target.value)}
        className="h-full min-h-0 flex-1 resize-none overflow-y-auto overscroll-contain rounded-none border-none font-mono text-xs"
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

  return (
    <div
      data-scroll="editor"
      ref={attachEditor}
      className="min-h-0 flex-1 overflow-auto overscroll-contain bg-background font-mono text-xs"
    />
  );
}

export function StudioCodeView({
  fileTree,
  files,
  selectedFilePath,
  theme,
  onSelectFile,
  onChangeContent,
  onCreateFile,
  onDeleteFile,
}: StudioCodeViewProps) {
  const [filterQuery, setFilterQuery] = useState("");
  const [creatingFile, setCreatingFile] = useState(false);
  const [newFilePath, setNewFilePath] = useState("");
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const activePath = selectedFilePath ?? Object.keys(files)[0] ?? null;
  const activeContent = activePath ? (files[activePath] ?? "") : "";
  const visibleTree = filterTreeNodes(fileTree, filterQuery);
  const fileCount = Object.keys(files).length;

  const submitNewFile = () => {
    const clean = newFilePath.trim().replace(/^\/+/, "");
    if (!clean || !onCreateFile) return;
    onCreateFile(clean, "");
    setNewFilePath("");
    setCreatingFile(false);
  };

  const copyActiveFile = () => {
    if (!activePath) return;
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(activeContent).catch(() => undefined);
    }
    setCopiedPath(activePath);
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-1 overflow-hidden rounded-xl border border-border bg-card sm:grid-cols-[240px_1fr]">
      <aside
        aria-label="Workspace files"
        className="flex min-h-0 flex-col overflow-hidden border-b border-border sm:border-r sm:border-b-0"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold text-foreground">Files</span>
            <Badge variant="outline">{fileCount}</Badge>
          </div>
          {onCreateFile && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={creatingFile ? "Cancel new file" : "New file"}
              title="New file"
              onClick={() => {
                setCreatingFile((prev) => !prev);
                setNewFilePath("");
              }}
              className="size-6 rounded-md text-muted-foreground hover:text-foreground"
            >
              {creatingFile ? (
                <X className="size-3.5" aria-hidden="true" />
              ) : (
                <FilePlus2 className="size-3.5" aria-hidden="true" />
              )}
            </Button>
          )}
        </div>

        <div className="flex shrink-0 flex-col gap-1.5 border-b border-border/70 p-2">
          <div className="relative flex items-center">
            <Search
              className="pointer-events-none absolute left-2 size-3 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              aria-label="Filter files"
              placeholder="Filter files..."
              value={filterQuery}
              onChange={(event) => setFilterQuery(event.target.value)}
              className="h-7 pl-7 text-xs"
            />
          </div>

          {creatingFile && onCreateFile && (
            <form
              className="flex items-center gap-1"
              onSubmit={(event) => {
                event.preventDefault();
                submitNewFile();
              }}
            >
              <Input
                aria-label="New file path"
                placeholder="src/components/New.tsx"
                value={newFilePath}
                onChange={(event) => setNewFilePath(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setCreatingFile(false);
                    setNewFilePath("");
                  }
                }}
                className="h-7 font-mono text-xs"
              />
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={newFilePath.trim().length === 0}
                className="h-7 shrink-0 px-2 text-xs"
              >
                Add
              </Button>
            </form>
          )}
        </div>

        <div
          data-scroll="files"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5"
        >
          {visibleTree.length === 0 ? (
            <p className="px-2 py-4 text-xs text-muted-foreground">
              {fileCount === 0 ? "No files generated yet." : "No matching files."}
            </p>
          ) : (
            <FileTreeBranch
              nodes={visibleTree}
              selectedFilePath={activePath}
              depth={0}
              onSelectFile={(path) => {
                setCopiedPath(null);
                onSelectFile(path);
              }}
              onDeleteFile={onDeleteFile}
            />
          )}
        </div>
      </aside>

      <div className="flex min-h-0 flex-col overflow-hidden">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
          <span className="truncate font-mono text-xs text-foreground">
            {activePath ?? "Select a file"}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            {activePath && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Copy ${activePath}`}
                onClick={copyActiveFile}
                className="h-6 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
              >
                {copiedPath === activePath ? (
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
            )}
            <Badge variant="secondary">Live HMR</Badge>
          </div>
        </div>
        {activePath ? (
          <CodeMirrorHost
            key={`${activePath}:${theme}`}
            filePath={activePath}
            content={activeContent}
            theme={theme}
            onChange={(nextValue) => {
              if (copiedPath === activePath) setCopiedPath(null);
              onChangeContent(activePath, nextValue);
            }}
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
