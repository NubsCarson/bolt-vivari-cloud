import { useState } from "react";
import {
  Check,
  Copy,
  FolderInput,
  Pencil,
  Plus,
  Search,
  Star,
  Trash2,
  X,
} from "lucide-react";
import type { Workspace } from "@repo/contracts";
import { Button, focusField, Input } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";
import { findShownProject } from "./app-phase.ts";

export interface WorkspaceSidebarProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

interface WorkspaceGroup {
  readonly key: string;
  readonly label: string;
  readonly items: readonly Workspace[];
}

function classifyDateBucket(timestamp: number, now: number): "today" | "yesterday" | "week" | "older" {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();
  if (timestamp >= todayMs) return "today";
  if (timestamp >= todayMs - 86_400_000) return "yesterday";
  if (timestamp >= todayMs - 7 * 86_400_000) return "week";
  return "older";
}

function groupWorkspacesForSidebar(workspaces: readonly Workspace[]): readonly WorkspaceGroup[] {
  const now = Date.now();
  const pinned: Workspace[] = [];
  const today: Workspace[] = [];
  const yesterday: Workspace[] = [];
  const week: Workspace[] = [];
  const older: Workspace[] = [];

  for (const ws of workspaces) {
    if (ws.pinned) {
      pinned.push(ws);
      continue;
    }
    const bucket = classifyDateBucket(ws.updatedAt, now);
    if (bucket === "today") today.push(ws);
    else if (bucket === "yesterday") yesterday.push(ws);
    else if (bucket === "week") week.push(ws);
    else older.push(ws);
  }

  const groups: WorkspaceGroup[] = [];
  if (pinned.length > 0) groups.push({ key: "pinned", label: "Pinned", items: pinned });
  if (today.length > 0) groups.push({ key: "today", label: "Today", items: today });
  if (yesterday.length > 0) groups.push({ key: "yesterday", label: "Yesterday", items: yesterday });
  if (week.length > 0) groups.push({ key: "week", label: "Past 7 days", items: week });
  if (older.length > 0) groups.push({ key: "older", label: "Older", items: older });
  return groups;
}

function SidebarWorkspaceRow({
  workspace,
  isActive,
  isRenaming,
  renameDraft,
  isConfirmingDelete,
  onOpen,
  onPin,
  onStartRename,
  onRenameDraftChange,
  onCommitRename,
  onCancelRename,
  onDuplicate,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  readonly workspace: Workspace;
  readonly isActive: boolean;
  readonly isRenaming: boolean;
  readonly renameDraft: string;
  readonly isConfirmingDelete: boolean;
  readonly onOpen: () => void;
  readonly onPin: () => void;
  readonly onStartRename: () => void;
  readonly onRenameDraftChange: (value: string) => void;
  readonly onCommitRename: () => void;
  readonly onCancelRename: () => void;
  readonly onDuplicate: () => void;
  readonly onRequestDelete: () => void;
  readonly onConfirmDelete: () => void;
  readonly onCancelDelete: () => void;
}) {
  if (isRenaming) {
    return (
      <li className="px-1 py-0.5">
        <form
          className="flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            onCommitRename();
          }}
        >
          <Input
            ref={focusField}
            id={`sidebar-rename-${workspace.id}`}
            name="sidebarWorkspaceTitle"
            aria-label={`Rename ${workspace.title}`}
            value={renameDraft}
            maxLength={120}
            onChange={(event) => onRenameDraftChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") onCancelRename();
            }}
            className="h-7 flex-1 text-xs"
          />
          <Button
            type="submit"
            variant="primary"
            size="icon"
            aria-label="Save project name"
            disabled={renameDraft.trim().length === 0}
            className="size-7 shrink-0"
          >
            <Check className="size-3" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Cancel rename"
            onClick={onCancelRename}
            className="size-7 shrink-0"
          >
            <X className="size-3" aria-hidden="true" />
          </Button>
        </form>
      </li>
    );
  }

  return (
    <li
      className={`group flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs transition-[background-color,color,box-shadow] ${
        isActive
          ? "bg-surface-elevated text-foreground shadow-control"
          : "text-muted-foreground hover:bg-surface-elevated/60 hover:text-foreground"
      }`}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-2 text-left font-medium"
      >
        {isActive && <span className="size-1.5 shrink-0 rounded-full bg-ok" aria-hidden="true" />}
        <span className="truncate">{workspace.title}</span>
      </button>

      {isConfirmingDelete ? (
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onConfirmDelete}
            className="rounded px-1.5 py-0.5 text-xs font-medium text-destructive hover:bg-destructive/15"
          >
            Delete?
          </button>
          <button
            type="button"
            aria-label="Cancel delete"
            onClick={onCancelDelete}
            className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:text-foreground"
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            aria-label={workspace.pinned ? `Unpin ${workspace.title}` : `Pin ${workspace.title}`}
            title={workspace.pinned ? "Unpin" : "Pin"}
            onClick={onPin}
            className={`inline-flex size-5 items-center justify-center rounded transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 ${
              workspace.pinned
                ? "text-foreground opacity-100"
                : "text-muted-foreground opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
            }`}
          >
            <Star
              className={`size-3 ${workspace.pinned ? "fill-current" : ""}`}
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            aria-label={`Rename ${workspace.title}`}
            title="Rename"
            onClick={onStartRename}
            className="inline-flex size-5 items-center justify-center rounded text-muted-foreground opacity-100 transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
          >
            <Pencil className="size-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={`Duplicate ${workspace.title}`}
            title="Duplicate"
            onClick={onDuplicate}
            className="inline-flex size-5 items-center justify-center rounded text-muted-foreground opacity-100 transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
          >
            <Copy className="size-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={`Delete ${workspace.title}`}
            title="Delete"
            onClick={onRequestDelete}
            className="inline-flex size-5 items-center justify-center rounded text-muted-foreground opacity-100 transition-opacity hover:bg-background hover:text-destructive focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
          >
            <Trash2 className="size-3" aria-hidden="true" />
          </button>
        </div>
      )}
    </li>
  );
}

export function WorkspaceSidebar({ snapshot, store }: WorkspaceSidebarProps) {
  const shownProject = findShownProject(snapshot);
  const [searchQuery, setSearchQuery] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  if (!snapshot.auth.authenticated || !snapshot.sidebarOpen) {
    return null;
  }

  const normalized = searchQuery.trim().toLowerCase();
  const visibleWorkspaces = normalized
    ? snapshot.workspaces.filter((ws) => ws.title.toLowerCase().includes(normalized))
    : snapshot.workspaces;
  const groups = groupWorkspacesForSidebar(visibleWorkspaces);

  const closeOnMobile = () => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      store.toggleSidebar(false);
    }
  };

  return (
    <>
      <div
        aria-hidden="true"
        onClick={() => store.toggleSidebar(false)}
        className="fixed inset-0 z-30 bg-background/70 backdrop-blur-xs lg:hidden"
      />
      <aside
        aria-label="Projects sidebar"
        className="fixed inset-y-0 left-0 z-40 flex h-dvh w-64 shrink-0 flex-col border-r border-border bg-surface-chrome shadow-elevated lg:static lg:z-auto lg:h-auto lg:shadow-none"
      >
        <div className="flex shrink-0 items-center gap-1.5 border-b border-border p-2.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void store.startNewProject();
              closeOnMobile();
            }}
            className="h-8 flex-1 justify-start gap-1.5 rounded-lg bg-surface-elevated px-2.5 text-xs font-medium text-foreground shadow-control hover:bg-accent"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            <span>New project</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Import project"
            title="Import project"
            onClick={() => {
              store.openModal("import");
              closeOnMobile();
            }}
            className="size-8 shrink-0 rounded-lg bg-surface-elevated text-muted-foreground shadow-control hover:bg-accent hover:text-foreground"
          >
            <FolderInput className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Close projects sidebar"
            onClick={() => store.toggleSidebar(false)}
            className="size-8 shrink-0 rounded-lg text-muted-foreground hover:text-foreground lg:hidden"
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>

        <div className="shrink-0 border-b border-border/80 p-2.5">
          <div className="relative flex items-center">
            <Search
              className="pointer-events-none absolute left-2.5 size-3 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              id="sidebar-project-search"
              name="sidebarProjectSearch"
              aria-label="Search projects"
              placeholder="Search projects..."
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              className="h-8 bg-background/75 pl-7 text-xs shadow-inset"
            />
          </div>
        </div>

        <div
          data-obsidian="scroll"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2.5"
        >
          {groups.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">
              {snapshot.workspaces.length === 0 ? "No projects yet." : "No matching projects."}
            </p>
          ) : (
            <div className="flex flex-col gap-4">
              {groups.map((group) => (
                <section key={group.key} aria-label={group.label} className="flex flex-col gap-1">
                  <h2 className="px-2 font-mono text-[10px] font-medium uppercase tracking-widest text-muted-foreground/80">
                    {group.label}
                  </h2>
                  <ul className="flex flex-col gap-0.5">
                    {group.items.map((ws) => (
                      <SidebarWorkspaceRow
                        key={ws.id}
                        workspace={ws}
                        isActive={shownProject?.id === ws.id}
                        isRenaming={renamingId === ws.id}
                        renameDraft={renameDraft}
                        isConfirmingDelete={confirmDeleteId === ws.id}
                        onOpen={() => {
                          void store.openWorkspace(ws.id);
                          closeOnMobile();
                        }}
                        onPin={() => void store.pinWorkspace(ws.id, !ws.pinned)}
                        onStartRename={() => {
                          setConfirmDeleteId(null);
                          setRenamingId(ws.id);
                          setRenameDraft(ws.title);
                        }}
                        onRenameDraftChange={setRenameDraft}
                        onCommitRename={() => {
                          const trimmed = renameDraft.trim();
                          if (trimmed) void store.renameWorkspace(ws.id, trimmed);
                          setRenamingId(null);
                          setRenameDraft("");
                        }}
                        onCancelRename={() => {
                          setRenamingId(null);
                          setRenameDraft("");
                        }}
                        onDuplicate={() => {
                          void store.duplicateWorkspace(ws.id);
                          closeOnMobile();
                        }}
                        onRequestDelete={() => {
                          setRenamingId(null);
                          setConfirmDeleteId(ws.id);
                        }}
                        onConfirmDelete={() => {
                          setConfirmDeleteId(null);
                          void store.deleteWorkspace(ws.id);
                        }}
                        onCancelDelete={() => setConfirmDeleteId(null)}
                      />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
