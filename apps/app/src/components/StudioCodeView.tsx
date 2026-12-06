import { useRef, useState } from "react";
import {
  Check,
  Code2,
  Copy,
  Download,
  FileCode2,
  FilePlus2,
  Folder,
  GitCompareArrows,
  Lock,
  Search,
  Trash2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import type { VivariFileNode } from "@repo/contracts";
import { Badge, Button, Input, Textarea } from "@repo/ui";
import { type MountedCodeEditor, loadVivariStudioModule } from "../vivari/bridge.ts";

export interface StudioCodeViewProps {
  readonly fileTree: readonly VivariFileNode[];
  readonly files: Readonly<Record<string, string>>;
  readonly baselineFiles?: Readonly<Record<string, string>>;
  readonly selectedFilePath: string | null;
  readonly theme: "light" | "dark";
  readonly onSelectFile: (path: string) => void;
  readonly onChangeContent: (path: string, content: string) => void;
  readonly onCreateFile?: (path: string, content?: string) => void;
  readonly onDeleteFile?: (path: string) => void;
}

interface DiffLine {
  readonly key: string;
  readonly kind: "same" | "add" | "del";
  readonly text: string;
  readonly oldLine: number | null;
  readonly newLine: number | null;
}

const MAX_UPLOAD_BYTES = 512 * 1024;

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

function computeUnifiedDiff(beforeText: string, afterText: string): {
  readonly lines: readonly DiffLine[];
  readonly added: number;
  readonly removed: number;
} {
  const before = beforeText.length === 0 ? [] : beforeText.split("\n");
  const after = afterText.length === 0 ? [] : afterText.split("\n");
  const m = before.length;
  const n = after.length;

  if (m * n > 40_000) {
    const lines: DiffLine[] = [
      ...before.map((text, idx) => ({
        key: `del:${String(idx)}`,
        kind: "del" as const,
        text,
        oldLine: idx + 1,
        newLine: null,
      })),
      ...after.map((text, idx) => ({
        key: `add:${String(idx)}`,
        kind: "add" as const,
        text,
        oldLine: null,
        newLine: idx + 1,
      })),
    ];
    return { lines, added: after.length, removed: before.length };
  }

  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    if (!row || !nextRow) continue;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (before[i] === after[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        row[j] = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
      }
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  let seq = 0;

  while (i < m && j < n) {
    if (before[i] === after[j]) {
      lines.push({
        key: `same:${String(seq)}`,
        kind: "same",
        text: before[i] ?? "",
        oldLine: i + 1,
        newLine: j + 1,
      });
      i += 1;
      j += 1;
      seq += 1;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      lines.push({
        key: `del:${String(seq)}`,
        kind: "del",
        text: before[i] ?? "",
        oldLine: i + 1,
        newLine: null,
      });
      removed += 1;
      i += 1;
      seq += 1;
    } else {
      lines.push({
        key: `add:${String(seq)}`,
        kind: "add",
        text: after[j] ?? "",
        oldLine: null,
        newLine: j + 1,
      });
      added += 1;
      j += 1;
      seq += 1;
    }
  }

  while (i < m) {
    lines.push({
      key: `del:${String(seq)}`,
      kind: "del",
      text: before[i] ?? "",
      oldLine: i + 1,
      newLine: null,
    });
    removed += 1;
    i += 1;
    seq += 1;
  }

  while (j < n) {
    lines.push({
      key: `add:${String(seq)}`,
      kind: "add",
      text: after[j] ?? "",
      oldLine: null,
      newLine: j + 1,
    });
    added += 1;
    j += 1;
    seq += 1;
  }

  return { lines, added, removed };
}

function downloadSingleFile(filePath: string, content: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filePath.split("/").pop() || "file.txt";
  anchor.click();
  URL.revokeObjectURL(url);
}

function FileTreeBranch({
  nodes,
  selectedFilePath,
  lockedFiles,
  depth,
  onSelectFile,
  onToggleLock,
  onDeleteFile,
}: {
  readonly nodes: readonly VivariFileNode[];
  readonly selectedFilePath: string | null;
  readonly lockedFiles: Readonly<Record<string, boolean>>;
  readonly depth: number;
  readonly onSelectFile: (path: string) => void;
  readonly onToggleLock: (path: string) => void;
  readonly onDeleteFile?: (path: string) => void;
}) {
  return (
    <ul className="flex flex-col gap-0.5">
      {nodes.map((node) => {
        const isSelected = node.path === selectedFilePath;
        const isLocked = Boolean(lockedFiles[node.path]);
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
                    lockedFiles={lockedFiles}
                    depth={depth + 1}
                    onSelectFile={onSelectFile}
                    onToggleLock={onToggleLock}
                    onDeleteFile={onDeleteFile}
                  />
                )}
              </div>
            ) : (
              <div
                className={
                  isSelected
                    ? "group flex w-full items-center gap-0.5 rounded-md bg-accent pr-1 text-accent-foreground"
                    : "group flex w-full items-center gap-0.5 rounded-md pr-1 text-foreground hover:bg-muted"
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
                <button
                  type="button"
                  aria-label={isLocked ? `Unlock ${node.path}` : `Lock ${node.path}`}
                  title={isLocked ? "Unlock file" : "Lock file read-only"}
                  onClick={() => onToggleLock(node.path)}
                  className={`inline-flex size-5 shrink-0 items-center justify-center rounded transition-opacity hover:bg-background/80 hover:text-foreground focus-visible:opacity-100 ${
                    isLocked
                      ? "text-foreground opacity-100"
                      : "text-muted-foreground opacity-0 group-hover:opacity-100"
                  }`}
                >
                  {isLocked ? (
                    <Lock className="size-3" aria-hidden="true" />
                  ) : (
                    <Unlock className="size-3" aria-hidden="true" />
                  )}
                </button>
                {onDeleteFile && (
                  <button
                    type="button"
                    disabled={isLocked}
                    aria-label={`Delete ${node.path}`}
                    title={isLocked ? "Unlock file before deleting" : `Delete ${node.path}`}
                    onClick={() => onDeleteFile(node.path)}
                    className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-background/80 hover:text-destructive focus-visible:opacity-100 disabled:pointer-events-none disabled:opacity-30 group-hover:opacity-100"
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

function CodeDiffView({
  beforeText,
  afterText,
}: {
  readonly beforeText: string;
  readonly afterText: string;
}) {
  const diff = computeUnifiedDiff(beforeText, afterText);
  const unchanged = diff.added === 0 && diff.removed === 0;

  return (
    <div
      data-scroll="editor"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background font-mono text-xs"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-border/70 bg-muted/20 px-3 py-1.5 text-xs text-muted-foreground">
        <span>{unchanged ? "No changes from baseline" : "Unified diff"}</span>
        <span className="tabular-nums">
          <span className="text-ok">+{diff.added}</span>{" "}
          <span className="text-destructive">-{diff.removed}</span>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto overscroll-contain p-2">
        {diff.lines.length === 0 ? (
          <p className="p-2 text-muted-foreground">Empty file.</p>
        ) : (
          <div className="flex flex-col">
            {diff.lines.map((line) => (
              <div
                key={line.key}
                className={`grid grid-cols-[2.5rem_2.5rem_1rem_1fr] gap-1 px-1.5 py-0.5 whitespace-pre ${
                  line.kind === "add"
                    ? "bg-ok/10 text-ok"
                    : line.kind === "del"
                      ? "bg-destructive/10 text-destructive"
                      : "text-muted-foreground"
                }`}
              >
                <span className="text-right opacity-60 tabular-nums select-none">
                  {line.oldLine ?? ""}
                </span>
                <span className="text-right opacity-60 tabular-nums select-none">
                  {line.newLine ?? ""}
                </span>
                <span className="select-none">
                  {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
                </span>
                <span className="break-all whitespace-pre-wrap">{line.text}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function CodeMirrorHost({
  filePath,
  content,
  theme,
  readOnly,
  onChange,
}: {
  readonly filePath: string;
  readonly content: string;
  readonly theme: "light" | "dark";
  readonly readOnly: boolean;
  readonly onChange: (nextValue: string) => void;
}) {
  if (readOnly) {
    return (
      <div
        data-scroll="editor"
        className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background font-mono text-xs"
      >
        <div className="flex shrink-0 items-center gap-1.5 border-b border-border/70 bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
          <Lock className="size-3" aria-hidden="true" />
          <span>File is locked read-only. Unlock to edit.</span>
        </div>
        <pre className="min-h-0 flex-1 overflow-auto overscroll-contain p-3 leading-relaxed text-foreground">
          {content}
        </pre>
      </div>
    );
  }

  const canMountCodeMirror =
    typeof document !== "undefined" &&
    typeof Range !== "undefined" &&
    typeof Range.prototype.getClientRects === "function";

  if (!canMountCodeMirror) {
    return (
      <Textarea
        id="studio-code-editor"
        name="codeEditor"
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

function OpenFileTabsBar({
  tabs,
  activePath,
  lockedFiles,
  onSelectTab,
  onCloseTab,
}: {
  readonly tabs: readonly string[];
  readonly activePath: string | null;
  readonly lockedFiles: Readonly<Record<string, boolean>>;
  readonly onSelectTab: (path: string) => void;
  readonly onCloseTab: (path: string) => void;
}) {
  if (tabs.length === 0) return null;

  return (
    <div
      role="tablist"
      aria-label="Open files"
      className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-muted/20 px-2 py-1"
    >
      {tabs.map((tabPath) => {
        const isActive = tabPath === activePath;
        const label = tabPath.split("/").pop() || tabPath;
        const isLocked = Boolean(lockedFiles[tabPath]);
        return (
          <div
            key={tabPath}
            className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors ${
              isActive
                ? "border-border bg-background text-foreground"
                : "border-transparent bg-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground"
            }`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={isActive}
              title={tabPath}
              onClick={() => onSelectTab(tabPath)}
              className="inline-flex max-w-36 items-center gap-1.5 font-mono text-xs"
            >
              {isLocked && <Lock className="size-2.5 shrink-0" aria-hidden="true" />}
              <span className="truncate">{label}</span>
            </button>
            <button
              type="button"
              aria-label={`Close tab ${label}`}
              onClick={() => onCloseTab(tabPath)}
              className="inline-flex size-4 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="size-2.5" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

function CodeFilesSidebar({
  visibleTree,
  fileCount,
  activePath,
  lockedFiles,
  filterQuery,
  creatingFile,
  newFilePath,
  uploadInputRef,
  onFilterChange,
  onToggleCreating,
  onNewFilePathChange,
  onSubmitNewFile,
  onImportFiles,
  onSelectFile,
  onToggleLock,
  onDeleteFile,
  canCreate,
}: {
  readonly visibleTree: readonly VivariFileNode[];
  readonly fileCount: number;
  readonly activePath: string | null;
  readonly lockedFiles: Readonly<Record<string, boolean>>;
  readonly filterQuery: string;
  readonly creatingFile: boolean;
  readonly newFilePath: string;
  readonly uploadInputRef: React.RefObject<HTMLInputElement | null>;
  readonly onFilterChange: (value: string) => void;
  readonly onToggleCreating: () => void;
  readonly onNewFilePathChange: (value: string) => void;
  readonly onSubmitNewFile: () => void;
  readonly onImportFiles: (fileList: FileList) => void;
  readonly onSelectFile: (path: string) => void;
  readonly onToggleLock: (path: string) => void;
  readonly onDeleteFile?: (path: string) => void;
  readonly canCreate: boolean;
}) {
  return (
    <aside
      aria-label="Workspace files"
      className="flex min-h-0 flex-col overflow-hidden border-b border-border sm:border-r sm:border-b-0"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-semibold text-foreground">Files</span>
          <Badge variant="outline">{fileCount}</Badge>
        </div>
        {canCreate && (
          <div className="flex items-center gap-0.5">
            <Input
              ref={uploadInputRef}
              id="studio-import-files"
              name="studioImportFiles"
              type="file"
              multiple
              aria-label="Upload local text files"
              className="sr-only"
              onChange={(event) => {
                if (event.target.files && event.target.files.length > 0) {
                  onImportFiles(event.target.files);
                  event.target.value = "";
                }
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Import local files"
              title="Import local files"
              onClick={() => uploadInputRef.current?.click()}
              className="size-6 rounded-md text-muted-foreground hover:text-foreground"
            >
              <Upload className="size-3.5" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={creatingFile ? "Cancel new file" : "New file"}
              title="New file"
              onClick={onToggleCreating}
              className="size-6 rounded-md text-muted-foreground hover:text-foreground"
            >
              {creatingFile ? (
                <X className="size-3.5" aria-hidden="true" />
              ) : (
                <FilePlus2 className="size-3.5" aria-hidden="true" />
              )}
            </Button>
          </div>
        )}
      </div>

      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border/70 p-2">
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-2 size-3 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            id="studio-file-filter"
            name="fileFilter"
            aria-label="Filter files"
            placeholder="Filter files..."
            value={filterQuery}
            onChange={(event) => onFilterChange(event.target.value)}
            className="h-7 pl-7 text-xs"
          />
        </div>

        {creatingFile && canCreate && (
          <form
            className="flex items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              onSubmitNewFile();
            }}
          >
            <Input
              id="studio-new-file-path"
              name="newFilePath"
              aria-label="New file path"
              placeholder="src/components/New.tsx"
              value={newFilePath}
              onChange={(event) => onNewFilePathChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") onToggleCreating();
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
            lockedFiles={lockedFiles}
            depth={0}
            onSelectFile={onSelectFile}
            onToggleLock={onToggleLock}
            onDeleteFile={onDeleteFile}
          />
        )}
      </div>
    </aside>
  );
}

function CodeEditorHeader({
  activePath,
  isActiveLocked,
  viewMode,
  isCopied,
  onViewModeChange,
  onToggleLock,
  onDownload,
  onCopy,
}: {
  readonly activePath: string | null;
  readonly isActiveLocked: boolean;
  readonly viewMode: "code" | "diff";
  readonly isCopied: boolean;
  readonly onViewModeChange: (mode: "code" | "diff") => void;
  readonly onToggleLock: () => void;
  readonly onDownload: () => void;
  readonly onCopy: () => void;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate font-mono text-xs text-foreground">
          {activePath ?? "Select a file"}
        </span>
        {isActiveLocked && (
          <Badge variant="outline" className="gap-1 text-xs">
            <Lock className="size-2.5" aria-hidden="true" />
            <span>Locked</span>
          </Badge>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {activePath && (
          <>
            <div className="inline-flex items-center rounded-md border border-border bg-background p-0.5">
              <Button
                type="button"
                variant={viewMode === "code" ? "secondary" : "ghost"}
                size="sm"
                onClick={() => onViewModeChange("code")}
                className="h-6 gap-1 rounded px-2 text-xs"
              >
                <Code2 className="size-3" aria-hidden="true" />
                <span>Code</span>
              </Button>
              <Button
                type="button"
                variant={viewMode === "diff" ? "secondary" : "ghost"}
                size="sm"
                onClick={() => onViewModeChange("diff")}
                className="h-6 gap-1 rounded px-2 text-xs"
              >
                <GitCompareArrows className="size-3" aria-hidden="true" />
                <span>Diff</span>
              </Button>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={isActiveLocked ? `Unlock ${activePath}` : `Lock ${activePath}`}
              title={isActiveLocked ? "Unlock file" : "Lock file read-only"}
              onClick={onToggleLock}
              className="size-6 rounded-md text-muted-foreground hover:text-foreground"
            >
              {isActiveLocked ? (
                <Lock className="size-3" aria-hidden="true" />
              ) : (
                <Unlock className="size-3" aria-hidden="true" />
              )}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Download ${activePath}`}
              title={`Download ${activePath}`}
              onClick={onDownload}
              className="size-6 rounded-md text-muted-foreground hover:text-foreground"
            >
              <Download className="size-3" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`Copy ${activePath}`}
              onClick={onCopy}
              className="h-6 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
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
          </>
        )}
        <Badge variant="secondary">Live HMR</Badge>
      </div>
    </div>
  );
}

export function StudioCodeView({
  fileTree,
  files,
  baselineFiles,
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
  const [openTabs, setOpenTabs] = useState<readonly string[]>(() =>
    selectedFilePath ? [selectedFilePath] : [],
  );
  const [viewMode, setViewMode] = useState<"code" | "diff">("code");
  const [lockedFiles, setLockedFiles] = useState<Readonly<Record<string, boolean>>>({});
  const [capturedBaselines, setCapturedBaselines] = useState<Readonly<Record<string, string>>>({});
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const activePath = selectedFilePath ?? Object.keys(files)[0] ?? null;
  const activeContent = activePath ? (files[activePath] ?? "") : "";
  const isActiveLocked = activePath ? Boolean(lockedFiles[activePath]) : false;
  const visibleTree = filterTreeNodes(fileTree, filterQuery);
  const fileCount = Object.keys(files).length;

  const existingTabs = openTabs.filter((tabPath) => files[tabPath] !== undefined);
  const visibleTabs =
    activePath && files[activePath] !== undefined && !existingTabs.includes(activePath)
      ? [...existingTabs, activePath]
      : existingTabs;

  const baselineText = activePath
    ? (baselineFiles?.[activePath] ?? capturedBaselines[activePath] ?? activeContent)
    : "";

  const selectAndOpenFile = (path: string) => {
    setCopiedPath(null);
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
    onSelectFile(path);
  };

  const closeTab = (path: string) => {
    const remaining = visibleTabs.filter((tabPath) => tabPath !== path);
    setOpenTabs(remaining);
    if (path === activePath && remaining.length > 0) {
      const closedIdx = visibleTabs.indexOf(path);
      const nextTab = remaining[Math.max(0, closedIdx - 1)] ?? remaining[0];
      if (nextTab) onSelectFile(nextTab);
    }
  };

  const toggleLock = (path: string) => {
    setLockedFiles((prev) => ({ ...prev, [path]: !prev[path] }));
  };

  const handleEditorChange = (path: string, nextValue: string) => {
    if (lockedFiles[path]) return;
    if (copiedPath === path) setCopiedPath(null);
    setCapturedBaselines((prev) =>
      prev[path] !== undefined ? prev : { ...prev, [path]: files[path] ?? "" },
    );
    onChangeContent(path, nextValue);
  };

  const submitNewFile = () => {
    const clean = newFilePath.trim().replace(/^\/+/, "");
    if (!clean || !onCreateFile) return;
    onCreateFile(clean, "");
    setOpenTabs((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
    setNewFilePath("");
    setCreatingFile(false);
  };

  const handleImportFiles = async (fileList: FileList) => {
    if (!onCreateFile) return;
    for (const file of Array.from(fileList)) {
      if (file.size > MAX_UPLOAD_BYTES) continue;
      try {
        const text = await file.text();
        if (text.includes("\0")) continue;
        const cleanName = file.name.trim().replace(/^\/+/, "");
        if (!cleanName) continue;
        onCreateFile(cleanName, text);
        setOpenTabs((prev) => (prev.includes(cleanName) ? prev : [...prev, cleanName]));
      } catch {
        continue;
      }
    }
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
      <CodeFilesSidebar
        visibleTree={visibleTree}
        fileCount={fileCount}
        activePath={activePath}
        lockedFiles={lockedFiles}
        filterQuery={filterQuery}
        creatingFile={creatingFile}
        newFilePath={newFilePath}
        uploadInputRef={uploadInputRef}
        onFilterChange={setFilterQuery}
        onToggleCreating={() => {
          setCreatingFile((prev) => !prev);
          setNewFilePath("");
        }}
        onNewFilePathChange={setNewFilePath}
        onSubmitNewFile={submitNewFile}
        onImportFiles={(list) => void handleImportFiles(list)}
        onSelectFile={selectAndOpenFile}
        onToggleLock={toggleLock}
        onDeleteFile={
          onDeleteFile
            ? (path) => {
                if (lockedFiles[path]) return;
                setOpenTabs((prev) => prev.filter((tabPath) => tabPath !== path));
                onDeleteFile(path);
              }
            : undefined
        }
        canCreate={Boolean(onCreateFile)}
      />

      <div className="flex min-h-0 flex-col overflow-hidden">
        <OpenFileTabsBar
          tabs={visibleTabs}
          activePath={activePath}
          lockedFiles={lockedFiles}
          onSelectTab={selectAndOpenFile}
          onCloseTab={closeTab}
        />

        <CodeEditorHeader
          activePath={activePath}
          isActiveLocked={isActiveLocked}
          viewMode={viewMode}
          isCopied={activePath !== null && copiedPath === activePath}
          onViewModeChange={setViewMode}
          onToggleLock={() => {
            if (activePath) toggleLock(activePath);
          }}
          onDownload={() => {
            if (activePath) downloadSingleFile(activePath, activeContent);
          }}
          onCopy={copyActiveFile}
        />

        {activePath ? (
          viewMode === "diff" ? (
            <CodeDiffView beforeText={baselineText} afterText={activeContent} />
          ) : (
            <CodeMirrorHost
              key={`${activePath}:${theme}:${isActiveLocked ? "locked" : "editable"}`}
              filePath={activePath}
              content={activeContent}
              theme={theme}
              readOnly={isActiveLocked}
              onChange={(nextValue) => handleEditorChange(activePath, nextValue)}
            />
          )
        ) : (
          <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
            Send a build prompt to generate project files in Vivari.
          </div>
        )}
      </div>
    </div>
  );
}
