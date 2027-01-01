import { useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Download,
  FileCode2,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  GitCompareArrows,
  Lock,
  Pencil,
  Search,
  Trash2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import { readTextFile, type VivariFileNode } from "@repo/contracts";
import { Badge, Button, focusField, Input, Textarea } from "@repo/ui";
import { listFileNames } from "../lib/project-import.ts";
import { createEditorBinding, type EditorBinding } from "../vivari/editor-binding.ts";

export interface StudioCodeViewProps {
  readonly fileTree: readonly VivariFileNode[];
  readonly files: Readonly<Record<string, string>>;
  readonly baselineFiles?: Readonly<Record<string, string>>;
  readonly lockedFiles?: readonly string[];
  readonly selectedFilePath: string | null;
  readonly fileTakenByAi?: string | null;
  readonly theme: "light" | "dark";
  readonly visible?: boolean;
  readonly openEditor?: (filePath: string, theme: "light" | "dark") => EditorBinding;
  readonly onSelectFile: (path: string) => void;
  readonly onChangeContent: (path: string, content: string) => Promise<void> | void;
  readonly onCreateFile?: (path: string, content?: string) => void;
  readonly onRenameFile?: (oldPath: string, newPath: string) => void;
  readonly onDeleteFile?: (path: string) => void;
  readonly onToggleLockFile?: (path: string) => void;
}

interface DiffLine {
  readonly key: string;
  readonly kind: "same" | "add" | "del";
  readonly text: string;
  readonly oldLine: number | null;
  readonly newLine: number | null;
}

interface UnifiedDiff {
  readonly lines: readonly DiffLine[];
  readonly added: number;
  readonly removed: number;
}

interface ContentSearchMatch {
  readonly key: string;
  readonly path: string;
  readonly lineNumber: number;
  readonly preview: string;
}

interface UploadReport {
  readonly skipped: readonly string[];
  readonly folders: readonly string[];
  readonly existing: readonly { readonly path: string; readonly text: string }[];
}

const MAX_UPLOAD_BYTES = 512 * 1024;
const MAX_SEARCH_MATCHES = 80;
const MAX_COMPARED_LINE_PAIRS = 1_000_000;

function cleanFilePath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.?\/)+/, "")
    .replace(/\/$/, "");
}

function describeNameClash(files: Readonly<Record<string, string>>, path: string): string | null {
  const paths = Object.keys(files);
  if (paths.some((existing) => existing === path || existing.startsWith(`${path}/`))) {
    return `${path} already exists. Choose another name.`;
  }
  const parent = paths.find((existing) => path.startsWith(`${existing}/`));
  return parent === undefined ? null : `${parent} is a file, not a folder. Choose another name.`;
}

function focusFileName(node: HTMLInputElement | null): void {
  if (!node) return;
  const start = node.value.lastIndexOf("/") + 1;
  const dot = node.value.lastIndexOf(".");
  node.focus();
  node.setSelectionRange(start, dot > start ? dot : node.value.length);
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

function searchAcrossFiles(
  files: Readonly<Record<string, string>>,
  rawQuery: string,
): readonly ContentSearchMatch[] {
  const needle = rawQuery.trim().toLowerCase();
  if (!needle) return [];
  const matches: ContentSearchMatch[] = [];
  const paths = Object.keys(files).sort();
  for (const filePath of paths) {
    const content = files[filePath];
    if (typeof content !== "string") continue;
    const lines = content.split("\n");
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx] ?? "";
      if (line.toLowerCase().includes(needle)) {
        matches.push({
          key: `${filePath}:${String(idx + 1)}`,
          path: filePath,
          lineNumber: idx + 1,
          preview: line.trim().slice(0, 120),
        });
        if (matches.length >= MAX_SEARCH_MATCHES) {
          return matches;
        }
      }
    }
  }
  return matches;
}

function compareChangedLines(before: readonly string[], after: readonly string[]): UnifiedDiff {
  const m = before.length;
  const n = after.length;

  if (m * n > MAX_COMPARED_LINE_PAIRS) {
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

function computeUnifiedDiff(beforeText: string, afterText: string): UnifiedDiff {
  const before = beforeText.length === 0 ? [] : beforeText.split("\n");
  const after = afterText.length === 0 ? [] : afterText.split("\n");
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start += 1;
  let sameEnd = 0;
  while (sameEnd < shorter - start && before.at(-1 - sameEnd) === after.at(-1 - sameEnd)) sameEnd += 1;
  const oldEnd = before.length - sameEnd;
  const newEnd = after.length - sameEnd;

  const sameLine = (text: string, oldLine: number, newLine: number): DiffLine => ({
    key: `line:${String(oldLine)}`,
    kind: "same",
    text,
    oldLine,
    newLine,
  });
  const changed = compareChangedLines(before.slice(start, oldEnd), after.slice(start, newEnd));
  return {
    ...changed,
    lines: [
      ...before.slice(0, start).map((text, idx) => sameLine(text, idx + 1, idx + 1)),
      ...changed.lines.map((line) => ({
        ...line,
        oldLine: line.oldLine === null ? null : line.oldLine + start,
        newLine: line.newLine === null ? null : line.newLine + start,
      })),
      ...before.slice(oldEnd).map((text, idx) => sameLine(text, oldEnd + idx + 1, newEnd + idx + 1)),
    ],
  };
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

function FileRow({
  node,
  depth,
  isSelected,
  isLocked,
  onSelectFile,
  onToggleLock,
  onStartRename,
  onDeleteFile,
}: {
  readonly node: VivariFileNode;
  readonly depth: number;
  readonly isSelected: boolean;
  readonly isLocked: boolean;
  readonly onSelectFile: (path: string) => void;
  readonly onToggleLock: (path: string) => void;
  readonly onStartRename?: (path: string) => void;
  readonly onDeleteFile?: (path: string) => void;
}) {
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  return (
    <li>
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
          title={isLocked ? "Unlock file" : "Lock file against AI & edits"}
          onClick={() => onToggleLock(node.path)}
          className={`inline-flex size-5 shrink-0 items-center justify-center rounded transition-opacity hover:bg-background/80 hover:text-foreground focus-visible:opacity-100 pointer-coarse:size-7 ${
            isLocked
              ? "text-foreground opacity-100"
              : "text-muted-foreground opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
          }`}
        >
          {isLocked ? (
            <Lock className="size-3" aria-hidden="true" />
          ) : (
            <Unlock className="size-3" aria-hidden="true" />
          )}
        </button>
        {onStartRename && !confirmingDelete && (
          <button
            type="button"
            disabled={isLocked}
            aria-label={`Rename ${node.path}`}
            title={isLocked ? "Unlock file before renaming" : `Rename ${node.path}`}
            onClick={() => onStartRename(node.path)}
            className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-100 transition-opacity hover:bg-background/80 hover:text-foreground focus-visible:opacity-100 disabled:pointer-events-none disabled:opacity-30 pointer-coarse:size-7 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
          >
            <Pencil className="size-3" aria-hidden="true" />
          </button>
        )}
        {onDeleteFile && confirmingDelete && (
          <>
            <button
              type="button"
              onClick={() => {
                setConfirmingDelete(false);
                onDeleteFile(node.path);
              }}
              className="shrink-0 rounded px-1.5 py-0.5 text-xs font-medium text-destructive hover:bg-destructive/15"
            >
              Delete?
            </button>
            <button
              type="button"
              aria-label="Cancel delete"
              onClick={() => setConfirmingDelete(false)}
              className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground pointer-coarse:size-7"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </>
        )}
        {onDeleteFile && !confirmingDelete && (
          <button
            type="button"
            disabled={isLocked}
            aria-label={`Delete ${node.path}`}
            title={isLocked ? "Unlock file before deleting" : `Delete ${node.path}`}
            onClick={() => setConfirmingDelete(true)}
            className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-100 transition-opacity hover:bg-background/80 hover:text-destructive focus-visible:opacity-100 disabled:pointer-events-none disabled:opacity-30 pointer-coarse:size-7 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
          >
            <Trash2 className="size-3" aria-hidden="true" />
          </button>
        )}
      </div>
    </li>
  );
}

function FileTreeBranch({
  nodes,
  selectedFilePath,
  lockedSet,
  collapsedFolders,
  forceExpanded,
  renamingPath,
  renameDraft,
  renameError,
  depth,
  onToggleFolder,
  onSelectFile,
  onToggleLock,
  onStartRename,
  onRenameDraftChange,
  onCommitRename,
  onCancelRename,
  onDeleteFile,
}: {
  readonly nodes: readonly VivariFileNode[];
  readonly selectedFilePath: string | null;
  readonly lockedSet: ReadonlySet<string>;
  readonly collapsedFolders: Readonly<Record<string, boolean>>;
  readonly forceExpanded: boolean;
  readonly renamingPath: string | null;
  readonly renameDraft: string;
  readonly renameError: string | null;
  readonly depth: number;
  readonly onToggleFolder: (path: string) => void;
  readonly onSelectFile: (path: string) => void;
  readonly onToggleLock: (path: string) => void;
  readonly onStartRename?: (path: string) => void;
  readonly onRenameDraftChange: (value: string) => void;
  readonly onCommitRename: (oldPath: string) => void;
  readonly onCancelRename: () => void;
  readonly onDeleteFile?: (path: string) => void;
}) {
  return (
    <ul className="flex flex-col gap-0.5">
      {nodes.map((node) => {
        const isSelected = node.path === selectedFilePath;
        const isLocked = lockedSet.has(node.path);
        const isCollapsed = !forceExpanded && Boolean(collapsedFolders[node.path]);
        const isRenaming = renamingPath === node.path;

        if (node.kind === "directory") {
          return (
            <li key={node.path}>
              <div className="flex flex-col">
                <button
                  type="button"
                  aria-expanded={!isCollapsed}
                  onClick={() => onToggleFolder(node.path)}
                  className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  style={{ paddingInlineStart: `${depth * 12 + 6}px` }}
                >
                  {isCollapsed ? (
                    <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
                  )}
                  {isCollapsed ? (
                    <Folder className="size-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <FolderOpen className="size-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate">{node.name}</span>
                </button>
                {!isCollapsed && node.children && node.children.length > 0 && (
                  <FileTreeBranch
                    nodes={node.children}
                    selectedFilePath={selectedFilePath}
                    lockedSet={lockedSet}
                    collapsedFolders={collapsedFolders}
                    forceExpanded={forceExpanded}
                    renamingPath={renamingPath}
                    renameDraft={renameDraft}
                    renameError={renameError}
                    depth={depth + 1}
                    onToggleFolder={onToggleFolder}
                    onSelectFile={onSelectFile}
                    onToggleLock={onToggleLock}
                    onStartRename={onStartRename}
                    onRenameDraftChange={onRenameDraftChange}
                    onCommitRename={onCommitRename}
                    onCancelRename={onCancelRename}
                    onDeleteFile={onDeleteFile}
                  />
                )}
              </div>
            </li>
          );
        }

        if (isRenaming) {
          return (
            <li key={node.path} className="px-1 py-0.5">
              <form
                className="flex items-center gap-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  onCommitRename(node.path);
                }}
              >
                <Input
                  ref={focusFileName}
                  invalid={renameError !== null}
                  id={`studio-rename-file-${node.path.replace(/[^a-zA-Z0-9_-]/g, "_")}`}
                  name="renameFilePath"
                  aria-label={`Rename ${node.path}`}
                  value={renameDraft}
                  onChange={(event) => onRenameDraftChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") onCancelRename();
                  }}
                  className="h-6 flex-1 font-mono text-xs"
                />
                <Button
                  type="submit"
                  variant="primary"
                  size="icon"
                  aria-label="Save renamed file"
                  className="size-6 shrink-0"
                >
                  <Check className="size-3" aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Cancel file rename"
                  onClick={onCancelRename}
                  className="size-6 shrink-0"
                >
                  <X className="size-3" aria-hidden="true" />
                </Button>
              </form>
              {renameError && (
                <p role="alert" className="px-1 pt-1 text-xs break-words text-destructive">
                  {renameError}
                </p>
              )}
            </li>
          );
        }

        return (
          <FileRow
            key={node.path}
            node={node}
            depth={depth}
            isSelected={isSelected}
            isLocked={isLocked}
            onSelectFile={onSelectFile}
            onToggleLock={onToggleLock}
            onStartRename={onStartRename}
            onDeleteFile={onDeleteFile}
          />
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
  isTakenByAi,
  openEditor,
  takeWantedLine,
  onChange,
}: {
  readonly filePath: string;
  readonly content: string;
  readonly theme: "light" | "dark";
  readonly readOnly: boolean;
  readonly isTakenByAi: boolean;
  readonly openEditor: NonNullable<StudioCodeViewProps["openEditor"]>;
  readonly takeWantedLine: (path: string) => number | null;
  readonly onChange: (nextValue: string) => Promise<void> | void;
}) {
  const [editor] = useState(() => openEditor(filePath, theme));
  if (readOnly) {
    return (
      <div
        data-scroll="editor"
        className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background font-mono text-xs"
      >
        <div className="flex shrink-0 items-center gap-1.5 border-b border-border/70 bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
          <Lock className="size-3" aria-hidden="true" />
          <span>File is locked. Unlock to edit or allow AI changes.</span>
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
        readOnly={isTakenByAi}
        onChange={(event) => void onChange(event.target.value)}
        className="h-full min-h-0 flex-1 resize-none overflow-y-auto overscroll-contain rounded-none border-none font-mono text-xs"
      />
    );
  }

  return (
    <div
      ref={(node) => {
        if (!node) return;
        editor.show(content, onChange, isTakenByAi);
        const line = takeWantedLine(filePath);
        if (line !== null) editor.showLine(line);
      }}
      className="contents"
    >
      <div
        data-scroll="editor"
        ref={editor.attach}
        className="min-h-0 flex-1 overflow-auto overscroll-contain bg-background font-mono text-xs"
      />
    </div>
  );
}

function OpenFileTabsBar({
  tabs,
  activePath,
  lockedSet,
  onSelectTab,
  onCloseTab,
}: {
  readonly tabs: readonly string[];
  readonly activePath: string | null;
  readonly lockedSet: ReadonlySet<string>;
  readonly onSelectTab: (path: string) => void;
  readonly onCloseTab: (path: string) => void;
}) {
  if (tabs.length === 0) return null;

  return (
    <div
      role="tablist"
      aria-label="Open files"
      data-obsidian="scroll"
      className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-surface-chrome/70 px-2 py-1.5"
    >
      {tabs.map((tabPath) => {
        const isActive = tabPath === activePath;
        const label = tabPath.split("/").pop() || tabPath;
        const isLocked = lockedSet.has(tabPath);
        return (
          <div
            key={tabPath}
            className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-xs transition-[background-color,color,box-shadow] ${
              isActive
                ? "border-border bg-surface-elevated text-foreground shadow-control"
                : "border-transparent bg-transparent text-muted-foreground hover:bg-surface-elevated/50 hover:text-foreground"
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

function CodeSearchResultsList({
  contentQuery,
  matches,
  onSelectFile,
}: {
  readonly contentQuery: string;
  readonly matches: readonly ContentSearchMatch[];
  readonly onSelectFile: (path: string, line: number) => void;
}) {
  if (contentQuery.trim().length === 0) {
    return (
      <p className="px-2 py-4 text-xs text-muted-foreground">
        Type to search across all project files.
      </p>
    );
  }
  if (matches.length === 0) {
    return <p className="px-2 py-4 text-xs text-muted-foreground">No matches found.</p>;
  }
  return (
    <ul className="flex flex-col gap-1">
      {matches.map((match) => (
        <li key={match.key}>
          <button
            type="button"
            onClick={() => onSelectFile(match.path, match.lineNumber)}
            className="flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
          >
            <span className="truncate font-mono font-medium text-foreground">
              {match.path}:{match.lineNumber}
            </span>
            <span className="truncate font-mono text-[11px] text-muted-foreground">
              {match.preview}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function SidebarCreateToolbar({
  createKind,
  uploadInputRef,
  onImportFiles,
  onSetCreateKind,
}: {
  readonly createKind: "file" | "folder" | null;
  readonly uploadInputRef: React.RefObject<HTMLInputElement | null>;
  readonly onImportFiles: (fileList: FileList) => void;
  readonly onSetCreateKind: (kind: "file" | "folder" | null) => void;
}) {
  return (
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
        aria-label={createKind === "folder" ? "Cancel new folder" : "New folder"}
        title="New folder"
        onClick={() => onSetCreateKind(createKind === "folder" ? null : "folder")}
        className="size-6 rounded-md text-muted-foreground hover:text-foreground"
      >
        <FolderPlus className="size-3.5" aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={createKind === "file" ? "Cancel new file" : "New file"}
        title="New file"
        onClick={() => onSetCreateKind(createKind === "file" ? null : "file")}
        className="size-6 rounded-md text-muted-foreground hover:text-foreground"
      >
        {createKind === "file" ? (
          <X className="size-3.5" aria-hidden="true" />
        ) : (
          <FilePlus2 className="size-3.5" aria-hidden="true" />
        )}
      </Button>
    </div>
  );
}

function UploadReportNotice({
  report,
  onReplace,
  onClose,
}: {
  readonly report: UploadReport;
  readonly onReplace: () => void;
  readonly onClose: () => void;
}) {
  const { skipped, folders, existing } = report;
  const asks = existing.length > 0;
  return (
    <div role="alert" className="flex flex-col gap-1.5 text-xs break-words text-foreground">
      {skipped.length > 0 && (
        <p>
          {listFileNames(skipped)} {skipped.length === 1 ? "was" : "were"} not added. Only text files up to 512 KB,
          saved as UTF-8, can be added here.
        </p>
      )}
      {folders.length > 0 && (
        <p>
          {listFileNames(folders)} {folders.length === 1 ? "is already a folder" : "are already folders"} in this
          project. Rename the {folders.length === 1 ? "file, then add it" : "files, then add them"} again.
        </p>
      )}
      {asks && (
        <p>
          {listFileNames(existing.map((file) => file.path))} {existing.length === 1 ? "is" : "are"} already in this
          project. Replace {existing.length === 1 ? "it" : "them"}?
        </p>
      )}
      <div className="flex gap-1.5">
        {asks && (
          <Button type="button" variant="outline" size="sm" onClick={onReplace} className="h-6 px-2 text-xs">
            Replace
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={onClose} className="h-6 px-2 text-xs">
          {asks ? "Keep old" : "OK"}
        </Button>
      </div>
    </div>
  );
}

function CodeFilesSidebar({
  visibleTree,
  files,
  fileCount,
  activePath,
  lockedSet,
  sidebarMode,
  filterQuery,
  contentQuery,
  createKind,
  newItemPath,
  newItemError,
  uploadReport,
  collapsedFolders,
  renamingPath,
  renameDraft,
  renameError,
  uploadInputRef,
  onSidebarModeChange,
  onFilterChange,
  onContentQueryChange,
  onSetCreateKind,
  onNewItemPathChange,
  onSubmitNewItem,
  onImportFiles,
  onReplaceExisting,
  onCloseUploadReport,
  onToggleFolder,
  onSelectFile,
  onToggleLock,
  onStartRename,
  onRenameDraftChange,
  onCommitRename,
  onCancelRename,
  onDeleteFile,
  canCreate,
}: {
  readonly visibleTree: readonly VivariFileNode[];
  readonly files: Readonly<Record<string, string>>;
  readonly fileCount: number;
  readonly activePath: string | null;
  readonly lockedSet: ReadonlySet<string>;
  readonly sidebarMode: "files" | "search";
  readonly filterQuery: string;
  readonly contentQuery: string;
  readonly createKind: "file" | "folder" | null;
  readonly newItemPath: string;
  readonly newItemError: string | null;
  readonly uploadReport: UploadReport | null;
  readonly collapsedFolders: Readonly<Record<string, boolean>>;
  readonly renamingPath: string | null;
  readonly renameDraft: string;
  readonly renameError: string | null;
  readonly uploadInputRef: React.RefObject<HTMLInputElement | null>;
  readonly onSidebarModeChange: (mode: "files" | "search") => void;
  readonly onFilterChange: (value: string) => void;
  readonly onContentQueryChange: (value: string) => void;
  readonly onSetCreateKind: (kind: "file" | "folder" | null) => void;
  readonly onNewItemPathChange: (value: string) => void;
  readonly onSubmitNewItem: () => void;
  readonly onImportFiles: (fileList: FileList) => void;
  readonly onReplaceExisting: () => void;
  readonly onCloseUploadReport: () => void;
  readonly onToggleFolder: (path: string) => void;
  readonly onSelectFile: (path: string, line?: number) => void;
  readonly onToggleLock: (path: string) => void;
  readonly onStartRename?: (path: string) => void;
  readonly onRenameDraftChange: (value: string) => void;
  readonly onCommitRename: (oldPath: string) => void;
  readonly onCancelRename: () => void;
  readonly onDeleteFile?: (path: string) => void;
  readonly canCreate: boolean;
}) {
  const contentMatches = sidebarMode === "search" ? searchAcrossFiles(files, contentQuery) : [];

  return (
    <aside
      aria-label="Workspace files"
      className="flex max-h-48 min-h-0 flex-col overflow-hidden border-b border-border bg-surface-chrome sm:max-h-none sm:border-r sm:border-b-0"
    >
      <div className="flex shrink-0 items-center justify-between gap-1 border-b border-border px-2 py-1.5">
        <div
          data-obsidian="segmented"
          className="inline-flex items-center rounded-lg p-0.5 text-xs"
        >
          <button
            type="button"
            aria-pressed={sidebarMode === "files"}
            data-obsidian={sidebarMode === "files" ? "segmented-active" : undefined}
            onClick={() => onSidebarModeChange("files")}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-[background-color,color,box-shadow] ${
              sidebarMode === "files"
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <span>Files</span>
            <span className="font-mono text-[10px] opacity-75">{fileCount}</span>
          </button>
          <button
            type="button"
            aria-pressed={sidebarMode === "search"}
            data-obsidian={sidebarMode === "search" ? "segmented-active" : undefined}
            onClick={() => onSidebarModeChange("search")}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-[background-color,color,box-shadow] ${
              sidebarMode === "search"
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Search className="size-3" aria-hidden="true" />
            <span>Search</span>
          </button>
        </div>

        {canCreate && sidebarMode === "files" && (
          <SidebarCreateToolbar
            createKind={createKind}
            uploadInputRef={uploadInputRef}
            onImportFiles={onImportFiles}
            onSetCreateKind={onSetCreateKind}
          />
        )}
      </div>

      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border/70 p-2">
        {sidebarMode === "files" ? (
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
              className="h-7 bg-background/75 pl-7 text-xs shadow-inset"
            />
          </div>
        ) : (
          <div className="relative flex items-center">
            <Search
              className="pointer-events-none absolute left-2 size-3 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              id="studio-code-content-search"
              name="codeContentSearch"
              aria-label="Search across file contents"
              placeholder="Search in files..."
              value={contentQuery}
              onChange={(event) => onContentQueryChange(event.target.value)}
              className="h-7 bg-background/75 pl-7 text-xs shadow-inset"
            />
          </div>
        )}

        {sidebarMode === "files" && createKind && canCreate && (
          <form
            key={createKind}
            className="flex items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              onSubmitNewItem();
            }}
          >
            <Input
              ref={focusField}
              invalid={newItemError !== null}
              id="studio-new-file-path"
              name="newFilePath"
              aria-label={createKind === "folder" ? "New folder path" : "New file path"}
              placeholder={createKind === "folder" ? "src/components" : "src/components/New.tsx"}
              value={newItemPath}
              onChange={(event) => onNewItemPathChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") onSetCreateKind(null);
              }}
              className="h-7 font-mono text-xs"
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={newItemPath.trim().length === 0}
              className="h-7 shrink-0 px-2 text-xs"
            >
              Add
            </Button>
          </form>
        )}
        {newItemError && (
          <p role="alert" className="text-xs break-words text-destructive">
            {newItemError}
          </p>
        )}
        {uploadReport && (
          <UploadReportNotice
            report={uploadReport}
            onReplace={onReplaceExisting}
            onClose={onCloseUploadReport}
          />
        )}
      </div>

      <div
        data-scroll="files"
        data-obsidian="scroll"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5"
      >
        {sidebarMode === "search" ? (
          <CodeSearchResultsList
            contentQuery={contentQuery}
            matches={contentMatches}
            onSelectFile={onSelectFile}
          />
        ) : visibleTree.length === 0 ? (
          <p className="px-2 py-4 text-xs text-muted-foreground">
            {fileCount === 0 ? "No files generated yet." : "No matching files."}
          </p>
        ) : (
          <FileTreeBranch
            nodes={visibleTree}
            selectedFilePath={activePath}
            lockedSet={lockedSet}
            collapsedFolders={collapsedFolders}
            forceExpanded={filterQuery.trim().length > 0}
            renamingPath={renamingPath}
            renameDraft={renameDraft}
            renameError={renameError}
            depth={0}
            onToggleFolder={onToggleFolder}
            onSelectFile={onSelectFile}
            onToggleLock={onToggleLock}
            onStartRename={onStartRename}
            onRenameDraftChange={onRenameDraftChange}
            onCommitRename={onCommitRename}
            onCancelRename={onCancelRename}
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
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-chrome/60 px-3 py-1.5">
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
            <div
              data-obsidian="segmented"
              className="inline-flex items-center rounded-lg p-0.5"
            >
              <button
                type="button"
                aria-pressed={viewMode === "code"}
                data-obsidian={viewMode === "code" ? "segmented-active" : undefined}
                onClick={() => onViewModeChange("code")}
                className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium transition-[background-color,color,box-shadow] ${
                  viewMode === "code"
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Code2 className="size-3" aria-hidden="true" />
                <span>Code</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "diff"}
                data-obsidian={viewMode === "diff" ? "segmented-active" : undefined}
                onClick={() => onViewModeChange("diff")}
                className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium transition-[background-color,color,box-shadow] ${
                  viewMode === "diff"
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <GitCompareArrows className="size-3" aria-hidden="true" />
                <span>Diff</span>
              </button>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={isActiveLocked ? `Unlock ${activePath}` : `Lock ${activePath}`}
              title={isActiveLocked ? "Unlock file" : "Lock file"}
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

function useUploads(
  files: Readonly<Record<string, string>>,
  addFile: (path: string, text: string) => void,
) {
  const [report, setReport] = useState<UploadReport | null>(null);

  const importFiles = async (fileList: FileList) => {
    const skipped: string[] = [];
    const folders: string[] = [];
    const existing: { readonly path: string; readonly text: string }[] = [];
    for (const file of Array.from(fileList)) {
      const path = cleanFilePath(file.name);
      const bytes = file.size <= MAX_UPLOAD_BYTES ? await file.arrayBuffer().catch(() => null) : null;
      const text = bytes && readTextFile(path, new Uint8Array(bytes));
      if (!path || text === null || text.includes("\0")) skipped.push(file.name);
      else if (Object.hasOwn(files, path)) existing.push({ path, text });
      else if (describeNameClash(files, path)) folders.push(path);
      else addFile(path, text);
    }
    setReport(skipped.length + folders.length + existing.length > 0 ? { skipped, folders, existing } : null);
  };

  const replaceExisting = () => {
    for (const { path, text } of report?.existing ?? []) addFile(path, text);
    setReport(null);
  };

  return { report, importFiles, replaceExisting, close: () => setReport(null) };
}

function useEditorId(files: Readonly<Record<string, string>>, path: string | null, editing: boolean): number {
  const [last, setLast] = useState({ editing, files, id: 0 });
  if (last.editing !== editing) {
    const changedUnseen = editing && path !== null && last.files[path] !== files[path];
    setLast({ editing, files, id: last.id + (changedUnseen ? 1 : 0) });
  }
  return last.id;
}

export function StudioCodeView({
  fileTree,
  files,
  baselineFiles,
  lockedFiles: controlledLockedFiles,
  selectedFilePath,
  fileTakenByAi = null,
  theme,
  visible = true,
  openEditor = createEditorBinding,
  onSelectFile,
  onChangeContent,
  onCreateFile,
  onRenameFile,
  onDeleteFile,
  onToggleLockFile,
}: StudioCodeViewProps) {
  const [sidebarMode, setSidebarMode] = useState<"files" | "search">("files");
  const [filterQuery, setFilterQuery] = useState("");
  const [contentQuery, setContentQuery] = useState("");
  const [createKind, setCreateKind] = useState<"file" | "folder" | null>(null);
  const [newItemPath, setNewItemPath] = useState("");
  const [newItemError, setNewItemError] = useState<string | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Readonly<Record<string, boolean>>>({});
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [openTabs, setOpenTabs] = useState<readonly string[]>(() =>
    selectedFilePath ? [selectedFilePath] : [],
  );
  const [viewMode, setViewMode] = useState<"code" | "diff">("code");
  const [localLockedFiles, setLocalLockedFiles] = useState<readonly string[]>([]);
  const [capturedBaselines, setCapturedBaselines] = useState<Readonly<Record<string, string>>>({});
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const wantedLineRef = useRef<{ readonly path: string; readonly line: number } | null>(null);

  const lockedList = controlledLockedFiles ?? localLockedFiles;
  const lockedSet = new Set(lockedList);
  const activePath = selectedFilePath ?? Object.keys(files)[0] ?? null;
  const activeContent = activePath ? (files[activePath] ?? "") : "";
  const isActiveLocked = activePath ? lockedSet.has(activePath) : false;

  const existingTabs = openTabs.filter((tabPath) => files[tabPath] !== undefined);
  const visibleTabs =
    activePath && files[activePath] !== undefined && !existingTabs.includes(activePath)
      ? [...existingTabs, activePath]
      : existingTabs;

  const editorId = useEditorId(files, activePath, visible && viewMode === "code");

  const baselineText = activePath
    ? (baselineFiles?.[activePath] ?? capturedBaselines[activePath] ?? activeContent)
    : "";

  const openTab = (path: string) =>
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));

  const uploads = useUploads(files, (path, text) => {
    onCreateFile?.(path, text);
    openTab(path);
  });

  const selectAndOpenFile = (path: string, line?: number) => {
    setCopiedPath(null);
    openTab(path);
    if (line !== undefined) {
      wantedLineRef.current = { path, line };
      setViewMode("code");
    }
    onSelectFile(path);
  };

  const takeWantedLine = (path: string): number | null => {
    if (wantedLineRef.current?.path !== path) return null;
    const { line } = wantedLineRef.current;
    wantedLineRef.current = null;
    return line;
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
    if (onToggleLockFile) {
      onToggleLockFile(path);
      return;
    }
    setLocalLockedFiles((prev) =>
      prev.includes(path) ? prev.filter((item) => item !== path) : [...prev, path],
    );
  };

  const handleEditorChange = (path: string, nextValue: string) => {
    if (lockedSet.has(path)) return undefined;
    if (copiedPath === path) setCopiedPath(null);
    setCapturedBaselines((prev) =>
      prev[path] !== undefined ? prev : { ...prev, [path]: files[path] ?? "" },
    );
    return onChangeContent(path, nextValue);
  };

  const submitNewItem = () => {
    const clean = cleanFilePath(newItemPath);
    if (!clean || !onCreateFile) return;
    const clash = describeNameClash(files, clean);
    if (clash) {
      setNewItemError(clash);
      return;
    }
    const targetPath = createKind === "folder" ? `${clean}/index.ts` : clean;
    onCreateFile(targetPath, "");
    openTab(targetPath);
    setNewItemPath("");
    setCreateKind(null);
  };

  const closeRename = () => {
    setRenamingPath(null);
    setRenameDraft("");
    setRenameError(null);
  };

  const commitRename = (oldPath: string) => {
    const clean = cleanFilePath(renameDraft);
    const clash = clean && clean !== oldPath ? describeNameClash(files, clean) : null;
    if (clash) {
      setRenameError(clash);
      return;
    }
    closeRename();
    if (!clean || clean === oldPath || !onRenameFile) return;
    onRenameFile(oldPath, clean);
    setOpenTabs((prev) => prev.map((tab) => (tab === oldPath ? clean : tab)));
  };

  const copyActiveFile = () => {
    if (!activePath) return;
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(activeContent).catch(() => undefined);
    }
    setCopiedPath(activePath);
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-xl border border-border bg-card sm:grid-cols-[240px_1fr] sm:grid-rows-[minmax(0,1fr)]">
      <CodeFilesSidebar
        visibleTree={filterTreeNodes(fileTree, filterQuery)}
        files={files}
        fileCount={Object.keys(files).length}
        activePath={activePath}
        lockedSet={lockedSet}
        sidebarMode={sidebarMode}
        filterQuery={filterQuery}
        contentQuery={contentQuery}
        createKind={createKind}
        newItemPath={newItemPath}
        newItemError={newItemError}
        uploadReport={uploads.report}
        collapsedFolders={collapsedFolders}
        renamingPath={renamingPath}
        renameDraft={renameDraft}
        renameError={renameError}
        uploadInputRef={uploadInputRef}
        onSidebarModeChange={setSidebarMode}
        onFilterChange={setFilterQuery}
        onContentQueryChange={setContentQuery}
        onSetCreateKind={(kind) => {
          setCreateKind(kind);
          setNewItemPath("");
          setNewItemError(null);
        }}
        onNewItemPathChange={(value) => {
          setNewItemPath(value);
          setNewItemError(null);
        }}
        onSubmitNewItem={submitNewItem}
        onImportFiles={(list) => void uploads.importFiles(list)}
        onReplaceExisting={uploads.replaceExisting}
        onCloseUploadReport={uploads.close}
        onToggleFolder={(path) =>
          setCollapsedFolders((prev) => ({ ...prev, [path]: !prev[path] }))
        }
        onSelectFile={selectAndOpenFile}
        onToggleLock={toggleLock}
        onStartRename={
          onRenameFile
            ? (path) => {
                setRenamingPath(path);
                setRenameDraft(path);
                setRenameError(null);
              }
            : undefined
        }
        onRenameDraftChange={(value) => {
          setRenameDraft(value);
          setRenameError(null);
        }}
        onCommitRename={commitRename}
        onCancelRename={closeRename}
        onDeleteFile={
          onDeleteFile
            ? (path) => {
                if (lockedSet.has(path)) return;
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
          lockedSet={lockedSet}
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

        {activePath && visible && viewMode === "diff" && (
          <CodeDiffView beforeText={baselineText} afterText={activeContent} />
        )}
        {activePath ? (
          <div className={viewMode === "diff" ? "hidden" : "contents"}>
            <CodeMirrorHost
              key={`${activePath}:${theme}:${isActiveLocked ? "locked" : "editable"}:${String(editorId)}`}
              filePath={activePath}
              content={activeContent}
              theme={theme}
              readOnly={isActiveLocked}
              isTakenByAi={fileTakenByAi === activePath}
              openEditor={openEditor}
              takeWantedLine={takeWantedLine}
              onChange={(nextValue) => handleEditorChange(activePath, nextValue)}
            />
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
            Send a prompt to generate project files.
          </div>
        )}
      </div>
    </div>
  );
}
