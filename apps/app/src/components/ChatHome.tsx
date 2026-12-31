import { useState } from "react";
import {
  Activity,
  ArrowRight,
  BarChart3,
  Briefcase,
  Calendar,
  Check,
  Copy,
  Download,
  FileArchive,
  FolderGit2,
  FolderUp,
  GitBranch,
  Layout,
  MessageSquare,
  Pencil,
  Receipt,
  RefreshCw,
  Search,
  ShieldCheck,
  ShoppingBag,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { Button, focusField, Input, Spinner } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";
import { QUICK_BUILD_STARTERS } from "../state/starters.ts";
import {
  findUnsentPrompt,
  getFreeStarterStatus,
  hasOpenRouterKey,
  isFreeOpenRouterAccount,
  isHybridFreeModeAvailable,
  isPersonalContextAvailable,
  isRealFreeTierAccount,
  isSending,
  isUsingFreeStarterLane,
} from "../state/types.ts";
import { ChatMarkdown } from "./ChatMarkdown.tsx";
import { FreeAiContinueCard } from "./FreeAiContinueCard.tsx";
import { PortfolioPulseSection } from "./PortfolioPulseSection.tsx";
import { PromptComposer } from "./PromptComposer.tsx";
import { CutOffNote } from "./CutOffNote.tsx";
import { StoppedNote } from "./StoppedNote.tsx";

export interface ChatHomeProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

const DEFAULT_VIBECLOUD_SITE_URL = "https://github.com/lalalune/vibecloud";

function formatProjectUpdatedAt(timestamp: number): string {
  const diffMs = Math.max(0, Date.now() - timestamp);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${String(minutes)}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${String(days)}d ago`;
  return new Date(timestamp).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function TemplateIcon({ starterId }: { readonly starterId: string }) {
  if (starterId === "invoice-tracker") return <Receipt className="size-4 text-foreground" aria-hidden="true" />;
  if (starterId === "landing-page") return <Layout className="size-4 text-foreground" aria-hidden="true" />;
  if (starterId === "habit-dashboard") return <Activity className="size-4 text-foreground" aria-hidden="true" />;
  if (starterId === "booking-portal") return <Calendar className="size-4 text-foreground" aria-hidden="true" />;
  if (starterId === "saas-dashboard") return <BarChart3 className="size-4 text-foreground" aria-hidden="true" />;
  if (starterId === "ecommerce-store") return <ShoppingBag className="size-4 text-foreground" aria-hidden="true" />;
  if (starterId === "ai-chat-app") return <MessageSquare className="size-4 text-foreground" aria-hidden="true" />;
  return <Briefcase className="size-4 text-foreground" aria-hidden="true" />;
}

function TemplatesStripSection({
  busyChat,
  onLaunchStarter,
}: {
  readonly busyChat: boolean;
  readonly onLaunchStarter: (prompt: string) => void;
}) {
  return (
    <section aria-labelledby="templates-heading" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2
            id="templates-heading"
            className="font-mono text-[11px] font-medium uppercase tracking-widest text-muted-foreground"
          >
            Templates
          </h2>
          <span className="rounded-md border border-border bg-surface-elevated px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular-nums">
            {QUICK_BUILD_STARTERS.length}
          </span>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {QUICK_BUILD_STARTERS.map((starter) => (
          <button
            key={starter.id}
            type="button"
            disabled={busyChat}
            onClick={() => onLaunchStarter(starter.prompt)}
            className="group flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3.5 text-left shadow-panel transition-[background-color,border-color,box-shadow] hover:border-input hover:bg-surface-elevated hover:shadow-elevated disabled:opacity-50"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex size-8 items-center justify-center rounded-lg border border-border bg-surface-elevated shadow-control transition-colors group-hover:bg-accent">
                <TemplateIcon starterId={starter.id} />
              </span>
              <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                {starter.category}
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs font-semibold tracking-tight text-foreground">
                {starter.label}
              </span>
              <span className="line-clamp-3 text-xs leading-relaxed text-muted-foreground sm:line-clamp-2">
                {starter.description}
              </span>
            </div>
          </button>
        ))}
      </div>
    </section>
  );
}

function DashboardProjectCard({
  workspace,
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
  onDownloadZip,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  readonly workspace: PlatformSnapshot["workspaces"][number];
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
  readonly onDownloadZip: () => void;
  readonly onRequestDelete: () => void;
  readonly onConfirmDelete: () => void;
  readonly onCancelDelete: () => void;
}) {
  return (
    <div className="group flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-panel transition-[background-color,border-color,box-shadow] hover:border-input hover:bg-surface-elevated hover:shadow-elevated">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-surface-elevated shadow-control">
            <FolderGit2 className="size-3 text-muted-foreground" aria-hidden="true" />
          </span>
          <span className="rounded-md border border-border bg-background/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            {workspace.mode === "studio" ? "App" : "Chat"}
          </span>
          <span className="truncate font-mono text-[11px] text-muted-foreground tabular-nums">
            {formatProjectUpdatedAt(workspace.updatedAt)}
          </span>
        </div>
        {isConfirmingDelete ? (
          <div className="ml-auto flex shrink-0 items-center gap-1">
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
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              aria-label={`Rename ${workspace.title}`}
              title="Rename"
              onClick={onStartRename}
              className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-100 transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
            >
              <Pencil className="size-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={`Duplicate ${workspace.title}`}
              title="Duplicate"
              onClick={onDuplicate}
              className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-100 transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
            >
              <Copy className="size-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={`Download ${workspace.title} ZIP`}
              title="Download ZIP"
              onClick={onDownloadZip}
              className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-100 transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
            >
              <Download className="size-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={`Delete ${workspace.title}`}
              title="Delete"
              onClick={onRequestDelete}
              className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-100 transition-opacity hover:bg-background hover:text-destructive focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
            >
              <Trash2 className="size-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={workspace.pinned ? `Unpin ${workspace.title}` : `Pin ${workspace.title}`}
              title={workspace.pinned ? "Unpin" : "Pin"}
              onClick={onPin}
              className={`inline-flex size-6 items-center justify-center rounded-md transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 ${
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
          </div>
        )}
      </div>

      {isRenaming ? (
        <form
          className="flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            onCommitRename();
          }}
        >
          <Input
            ref={focusField}
            id={`home-rename-ws-${workspace.id}`}
            name="workspaceTitle"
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
            aria-label="Save workspace name"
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
      ) : (
        <button
          type="button"
          onClick={onOpen}
          className="flex items-center justify-between gap-2 text-left"
        >
          <span className="truncate text-sm font-medium text-foreground">{workspace.title}</span>
          <ArrowRight
            className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
            aria-hidden="true"
          />
        </button>
      )}
    </div>
  );
}

function ProjectsDashboardSection({
  workspaces,
  onOpenWorkspace,
  onPinWorkspace,
  onRenameWorkspace,
  onDuplicateWorkspace,
  onDownloadZip,
  onDeleteWorkspace,
}: {
  readonly workspaces: PlatformSnapshot["workspaces"];
  readonly onOpenWorkspace: (id: string) => void;
  readonly onPinWorkspace: (id: string, pinned: boolean) => void;
  readonly onRenameWorkspace: (id: string, title: string) => void;
  readonly onDuplicateWorkspace: (id: string) => void;
  readonly onDownloadZip: (id: string, title: string) => void;
  readonly onDeleteWorkspace: (id: string) => void;
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<"all" | "pinned">("all");
  const [sortMode, setSortMode] = useState<"recent" | "alpha">("recent");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  if (workspaces.length === 0) return null;

  const normalized = searchQuery.trim().toLowerCase();
  const visibleProjects = workspaces
    .filter((ws) => (filterMode === "pinned" ? Boolean(ws.pinned) : true))
    .filter((ws) => (normalized ? ws.title.toLowerCase().includes(normalized) : true))
    .sort((a, b) => {
      if (sortMode === "alpha") return a.title.localeCompare(b.title);
      const aPin = a.pinned ? 1 : 0;
      const bPin = b.pinned ? 1 : 0;
      if (aPin !== bPin) return bPin - aPin;
      return b.updatedAt - a.updatedAt;
    });

  return (
    <section aria-labelledby="projects-dashboard-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2
            id="projects-dashboard-heading"
            className="font-mono text-[11px] font-medium uppercase tracking-widest text-muted-foreground"
          >
            Your projects
          </h2>
          <span className="rounded-md border border-border bg-surface-elevated px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular-nums">
            {visibleProjects.length}
          </span>
        </div>

        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <div className="relative flex flex-1 items-center sm:flex-initial">
            <Search
              className="pointer-events-none absolute left-2.5 size-3 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              id="dashboard-project-search"
              name="dashboardProjectSearch"
              aria-label="Filter projects"
              placeholder="Search projects..."
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              className="h-7 w-full bg-surface-chrome/80 pl-7 text-xs shadow-inset sm:w-44"
            />
          </div>

          <div
            data-obsidian="segmented"
            className="inline-flex items-center rounded-lg p-0.5 text-xs"
          >
            <button
              type="button"
              aria-pressed={filterMode === "all"}
              data-obsidian={filterMode === "all" ? "segmented-active" : undefined}
              onClick={() => setFilterMode("all")}
              className={`rounded-md px-2.5 py-0.5 font-medium transition-[background-color,color,box-shadow] ${
                filterMode === "all"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              All
            </button>
            <button
              type="button"
              aria-pressed={filterMode === "pinned"}
              data-obsidian={filterMode === "pinned" ? "segmented-active" : undefined}
              onClick={() => setFilterMode("pinned")}
              className={`rounded-md px-2.5 py-0.5 font-medium transition-[background-color,color,box-shadow] ${
                filterMode === "pinned"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Pinned
            </button>
          </div>

          <div
            data-obsidian="segmented"
            className="inline-flex items-center rounded-lg p-0.5 text-xs"
          >
            <button
              type="button"
              aria-pressed={sortMode === "recent"}
              data-obsidian={sortMode === "recent" ? "segmented-active" : undefined}
              onClick={() => setSortMode("recent")}
              className={`rounded-md px-2.5 py-0.5 font-medium transition-[background-color,color,box-shadow] ${
                sortMode === "recent"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Recent
            </button>
            <button
              type="button"
              aria-pressed={sortMode === "alpha"}
              data-obsidian={sortMode === "alpha" ? "segmented-active" : undefined}
              onClick={() => setSortMode("alpha")}
              className={`rounded-md px-2.5 py-0.5 font-medium transition-[background-color,color,box-shadow] ${
                sortMode === "alpha"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              A–Z
            </button>
          </div>
        </div>
      </div>

      {visibleProjects.length === 0 ? (
        <p className="rounded-xl border border-border bg-card px-4 py-8 text-center text-xs text-muted-foreground shadow-panel">
          No matching projects.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visibleProjects.map((ws) => (
            <DashboardProjectCard
              key={ws.id}
              workspace={ws}
              isRenaming={renamingId === ws.id}
              renameDraft={renameDraft}
              isConfirmingDelete={confirmDeleteId === ws.id}
              onOpen={() => onOpenWorkspace(ws.id)}
              onPin={() => onPinWorkspace(ws.id, !ws.pinned)}
              onStartRename={() => {
                setConfirmDeleteId(null);
                setRenamingId(ws.id);
                setRenameDraft(ws.title);
              }}
              onRenameDraftChange={setRenameDraft}
              onCommitRename={() => {
                const trimmed = renameDraft.trim();
                if (trimmed) onRenameWorkspace(ws.id, trimmed);
                setRenamingId(null);
                setRenameDraft("");
              }}
              onCancelRename={() => {
                setRenamingId(null);
                setRenameDraft("");
              }}
              onDuplicate={() => onDuplicateWorkspace(ws.id)}
              onDownloadZip={() => onDownloadZip(ws.id, ws.title)}
              onRequestDelete={() => {
                setRenamingId(null);
                setConfirmDeleteId(ws.id);
              }}
              onConfirmDelete={() => {
                setConfirmDeleteId(null);
                onDeleteWorkspace(ws.id);
              }}
              onCancelDelete={() => setConfirmDeleteId(null)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function HomeConversation({ snapshot, store }: ChatHomeProps) {
  const { activeWorkspace, busyChat, messages, startingPrompt, streamingDraft } = snapshot;
  const isChat = activeWorkspace?.mode === "chat";
  const isWorking = startingPrompt !== null || (isChat && busyChat);
  const turns = isChat ? messages.filter(({ content, role }) => content.text && (role === "user" || role === "assistant")) : [];
  const draft = isChat && busyChat ? streamingDraft?.text : null;
  if (turns.length === 0 && !isWorking) return null;

  return (
    <section aria-label="Current conversation" className="flex flex-col gap-3">
      {turns.map((message) => (
        <div key={message.id} className={message.role === "user" ? "self-end rounded-xl bg-muted px-3 py-2 text-sm" : "min-w-0 text-sm"}>
          {message.role === "user"
            ? <p className="whitespace-pre-wrap">{message.content.text}</p>
            : <ChatMarkdown content={message.content.text ?? ""} />}
          <CutOffNote message={message} snapshot={snapshot} store={store} />
        </div>
      ))}
      {startingPrompt !== null && (
        <p className="self-end rounded-xl bg-muted px-3 py-2 text-sm whitespace-pre-wrap">{startingPrompt}</p>
      )}
      {isWorking && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner size="sm" aria-hidden />
          <span>Working on it...</span>
        </div>
      )}
      {draft && <ChatMarkdown content={draft} />}
      <StoppedNote snapshot={snapshot} />
    </section>
  );
}

function PersonalizedSuggestionsSection({
  snapshot,
  store,
}: {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}) {
  const { auth, context, busyContext } = snapshot;
  const busyChat = isSending(snapshot);
  if (!auth.authenticated || !context.connected || !context.profile) return null;
  const activeSuggestions = context.suggestions
    .filter((item) => item.status === "active")
    .slice(0, 4);

  return (
    <section aria-labelledby="suggestions-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 id="suggestions-heading" className="text-xs font-medium text-foreground">
            Best things to build for you
          </h2>
          <span className="text-xs text-muted-foreground">{context.profile.profile.role}</span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => store.openModal("privacy")}
            className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            <ShieldCheck className="size-3.5" aria-hidden="true" />
            <span>Privacy</span>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Refresh personal context suggestions"
            loading={busyContext}
            onClick={() => void store.syncContext()}
            className="size-7 text-muted-foreground hover:text-foreground"
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {activeSuggestions.length > 0 ? (
        <div data-grid="suggestions">
          {activeSuggestions.map((suggestion) => (
            <div
              key={suggestion.id}
              data-card="suggestion"
              className="group relative flex flex-col justify-between gap-2 rounded-xl border border-border bg-card p-4 transition-colors hover:border-foreground/30 hover:bg-accent/40"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {suggestion.signalLabel}
                </span>
                <button
                  type="button"
                  aria-label={`Dismiss suggestion ${suggestion.title}`}
                  onClick={() => void store.dismissSuggestion(suggestion.id)}
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </div>
              <button
                type="button"
                disabled={busyChat}
                onClick={() => void store.launchSuggestion(suggestion)}
                className="flex flex-1 flex-col gap-1.5 text-left outline-none disabled:opacity-50"
              >
                <span className="text-sm font-medium leading-snug text-foreground">
                  {suggestion.title}
                </span>
                <span className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                  {suggestion.summary}
                </span>
                <span className="mt-auto inline-flex items-center gap-1 pt-2 text-xs font-medium text-muted-foreground transition-colors group-hover:text-foreground">
                  <span>Build</span>
                  <ArrowRight className="size-3 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                </span>
              </button>
            </div>
          ))}
        </div>
      ) : (
        <p className="rounded-xl border border-border bg-card px-4 py-3 text-xs text-muted-foreground">
          All suggestions dismissed. Type anything above or refresh to generate new ideas.
        </p>
      )}
    </section>
  );
}

function HomeQuickActions({
  authenticated,
  busyChat,
  onOpenImport,
  onLaunchStarter,
}: {
  readonly authenticated: boolean;
  readonly busyChat: boolean;
  readonly onOpenImport: (tab: "github" | "folder" | "zip") => void;
  readonly onLaunchStarter: (prompt: string) => void;
}) {
  if (authenticated) {
    return (
      <div
        aria-label="Import existing project"
        className="flex flex-wrap items-center justify-center gap-2"
      >
        <button
          type="button"
          onClick={() => onOpenImport("github")}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-surface-elevated px-3.5 text-xs font-medium text-muted-foreground shadow-control transition-colors hover:border-input hover:bg-accent hover:text-foreground"
        >
          <GitBranch className="size-3.5" aria-hidden="true" />
          <span>Import GitHub</span>
        </button>
        <button
          type="button"
          onClick={() => onOpenImport("folder")}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-surface-elevated px-3.5 text-xs font-medium text-muted-foreground shadow-control transition-colors hover:border-input hover:bg-accent hover:text-foreground"
        >
          <FolderUp className="size-3.5" aria-hidden="true" />
          <span>Upload Folder</span>
        </button>
        <button
          type="button"
          onClick={() => onOpenImport("zip")}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-surface-elevated px-3.5 text-xs font-medium text-muted-foreground shadow-control transition-colors hover:border-input hover:bg-accent hover:text-foreground"
        >
          <FileArchive className="size-3.5" aria-hidden="true" />
          <span>Import ZIP</span>
        </button>
      </div>
    );
  }
  return (
    <div
      aria-label="Quick start templates"
      className="flex flex-wrap items-center justify-center gap-2"
    >
      {QUICK_BUILD_STARTERS.slice(0, 4).map((starter) => (
        <button
          key={starter.id}
          type="button"
          disabled={busyChat}
          onClick={() => onLaunchStarter(starter.prompt)}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-surface-elevated px-3.5 text-xs font-medium text-muted-foreground shadow-control transition-colors hover:border-input hover:bg-accent hover:text-foreground disabled:opacity-50"
        >
          <span>{starter.label}</span>
        </button>
      ))}
    </div>
  );
}

export function ChatHome({ snapshot, store }: ChatHomeProps) {
  const {
    auth,
    context,
    workspaces,
    busyContext,
    busyAuth,
    busyEnhance,
    selectedLane,
    health,
  } = snapshot;
  const busyChat = isSending(snapshot);
  const chatId = snapshot.activeWorkspace?.mode === "chat" ? snapshot.activeWorkspace.id : null;
  const userId = auth.user?.id ?? null;
  const [composer, setComposer] = useState({ chatId, userId, box: 0 });
  if (composer.chatId !== chatId || composer.userId !== userId) {
    const hasLeftChat = composer.chatId !== null && composer.chatId !== chatId;
    const hasSignedOut = composer.userId !== null && composer.userId !== userId;
    setComposer({ chatId, userId, box: hasLeftChat || hasSignedOut ? composer.box + 1 : composer.box });
  }
  const allowDemoMode = health?.allowDemoMode !== false;
  const freeByok = isFreeOpenRouterAccount(snapshot);
  const freeStarter = getFreeStarterStatus(snapshot);
  const hybridFree = isHybridFreeModeAvailable(snapshot);
  const usingFreeStarter = isUsingFreeStarterLane(snapshot);
  const realFreeUser = isRealFreeTierAccount(snapshot);
  const tier = auth.billing?.tier ?? "free";
  const firstName = auth.user?.name.split(" ")[0] ?? null;
  const probedApiUrl = snapshot.cloud.vibecloud.status?.apiUrl;
  const vibeCloudSiteUrl =
    typeof probedApiUrl === "string" && probedApiUrl.startsWith("https://")
      ? probedApiUrl
      : DEFAULT_VIBECLOUD_SITE_URL;

  return (
    <div
      data-obsidian="hero-glow"
      className="relative flex flex-1 flex-col overflow-x-clip"
    >
      <div
        aria-hidden="true"
        data-obsidian="wordmark-bg"
        className="pointer-events-none absolute inset-x-0 top-10 flex justify-center overflow-hidden font-mono text-7xl font-bold tracking-tighter select-none sm:text-9xl"
      >
        &lt;vibecel/&gt;
      </div>
      <main
        className={`relative z-10 mx-auto flex w-full flex-1 flex-col gap-9 px-4 sm:px-6 ${
          auth.authenticated ? "max-w-5xl py-8 sm:py-10" : "max-w-3xl justify-center py-14 sm:py-20"
        }`}
      >
        <section className="flex flex-col items-center gap-3 text-center">
          <h1
            id="home-heading"
            tabIndex={-1}
            className="text-3xl font-semibold tracking-tighter text-foreground outline-none sm:text-5xl"
          >
            {firstName ? `What should we build, ${firstName}?` : "What would you like to build?"}
          </h1>
          <p className="max-w-lg text-sm leading-relaxed text-muted-foreground">
            {freeByok && !hybridFree
              ? "Build and preview an app in your browser using your own OpenRouter key."
              : "Describe an app in plain English or drop in a screenshot. It runs right here in your browser."}
          </p>
        </section>

        <section className="mx-auto flex w-full max-w-2xl flex-col gap-4">
          <HomeConversation snapshot={snapshot} store={store} />
          <PromptComposer
            key={composer.box}
            lane={selectedLane}
            tier={tier}
            busy={busyChat}
            disabled={snapshot.homeTextWaits}
            busyEnhance={busyEnhance}
            hero={!auth.authenticated}
            freeStarter={freeStarter}
            puter={snapshot.puter}
            hybridFreeEnabled={hybridFree}
            usingFreeStarter={usingFreeStarter}
            onConnectPuter={() => store.openPuterAuthBridge()}
            placeholder={
              snapshot.homeTextWaits
                ? "Your text comes back in a moment..."
                : "Describe an app to build, or attach a screenshot..."
            }
            unsentPrompt={findUnsentPrompt(snapshot)}
            onLaneChange={(lane) => store.setLane(lane)}
            onSubmit={(prompt, attachments) => void store.sendPrompt(prompt, false, attachments)}
            onDraftChange={(draft) => store.keepDraft(draft)}
            onEnhance={auth.authenticated ? (prompt) => store.enhancePrompt(prompt) : undefined}
            onStop={snapshot.busyChat ? () => store.stopStreaming() : undefined}
          />

          <FreeAiContinueCard snapshot={snapshot} store={store} />

          {realFreeUser && snapshot.puter.signedIn && (
            <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-muted-foreground">
              <span className="font-mono text-foreground">
                Puter (@{snapshot.puter.username ?? "connected"})
              </span>
              <span>· Unlimited free builds</span>
              <button
                type="button"
                onClick={() => void store.disconnectPuter()}
                className="underline decoration-border underline-offset-4 transition-colors hover:text-foreground hover:decoration-foreground"
              >
                Disconnect
              </button>
            </div>
          )}

          <HomeQuickActions
            authenticated={auth.authenticated}
            busyChat={busyChat}
            onOpenImport={(tab) => store.openModal("import", tab)}
            onLaunchStarter={(prompt) => void store.sendPrompt(prompt, true)}
          />

          {freeByok && !hybridFree && (
            <Button
              variant="ghost"
              size="sm"
              className="self-center"
              onClick={() => store.openModal("billing", "models")}
            >
              {hasOpenRouterKey(snapshot)
                ? "Manage your OpenRouter key"
                : "Connect an OpenRouter key for free AI"}
            </Button>
          )}

          {auth.isDemo && snapshot.health?.localElizaAvailable && (
            <Button
              variant="outline"
              size="sm"
              className="self-center"
              onClick={() => void store.createElizaWorkspace()}
            >
              New Eliza workspace
            </Button>
          )}

          {!auth.authenticated && allowDemoMode && (
            <button
              type="button"
              disabled={busyAuth}
              onClick={() => void store.startDemoMode()}
              className="self-center pt-1 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
            >
              {busyAuth ? "Starting sandbox..." : "Try sandbox demo"}
            </button>
          )}
        </section>

        {auth.authenticated && (
          <TemplatesStripSection
            busyChat={busyChat}
            onLaunchStarter={(prompt) => void store.sendPrompt(prompt, true)}
          />
        )}

        {auth.authenticated && (
          <ProjectsDashboardSection
            workspaces={workspaces}
            onOpenWorkspace={(id) => void store.openWorkspace(id)}
            onPinWorkspace={(id, pinned) => void store.pinWorkspace(id, pinned)}
            onRenameWorkspace={(id, title) => void store.renameWorkspace(id, title)}
            onDuplicateWorkspace={(id) => void store.duplicateWorkspace(id)}
            onDownloadZip={(id, title) => void store.exportProjectZipById(id, title)}
            onDeleteWorkspace={(id) => void store.deleteWorkspace(id)}
          />
        )}

        {auth.authenticated && !freeByok && !context.connected && isPersonalContextAvailable(snapshot) && (
          <section className="mx-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-3 border-t border-border/70 pt-4 text-xs text-muted-foreground">
            <span>
              Connect read-only Gmail &amp; Calendar for tailored ideas — raw emails are never stored.
            </span>
            {auth.isDemo && allowDemoMode ? (
              <Button
                variant="outline"
                size="sm"
                loading={busyContext}
                onClick={() => void store.syncContext()}
                className="h-7 px-3 text-xs"
              >
                Sync Demo Context
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                data-auth-url="/api/auth/google/start?mode=connect_context"
                onClick={() => void store.startGoogleAuth("connect_context")}
                className="h-7 px-3 text-xs"
              >
                Connect Gmail &amp; Calendar
              </Button>
            )}
          </section>
        )}

        {auth.authenticated && busyContext && (
          <section className="mx-auto flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner size="sm" aria-hidden />
            <span>Finding ideas from your recent workflow patterns...</span>
          </section>
        )}

        <PersonalizedSuggestionsSection snapshot={snapshot} store={store} />

        <PortfolioPulseSection snapshot={snapshot} store={store} />
      </main>

      <footer className="mx-auto flex w-full max-w-4xl flex-wrap items-center justify-center gap-2 px-4 py-6 text-xs text-muted-foreground">
        <span className="font-mono">vibecel</span>
        <span aria-hidden="true">·</span>
        <a
          href={vibeCloudSiteUrl}
          target="_blank"
          rel="noreferrer"
          className="transition-colors hover:text-foreground"
        >
          Powered by VibeCloud
        </a>
        <span aria-hidden="true">·</span>
        <a
          href="https://slop.tech/"
          target="_blank"
          rel="noreferrer"
          className="transition-colors hover:text-foreground"
        >
          slop.tech
        </a>
        <span aria-hidden="true">·</span>
        <a href="/privacy" className="transition-colors hover:text-foreground">
          Privacy
        </a>
        <span aria-hidden="true">·</span>
        <a href="/terms" className="transition-colors hover:text-foreground">
          Terms
        </a>
      </footer>
    </div>
  );
}
