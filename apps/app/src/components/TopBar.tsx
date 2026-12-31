import { useState } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  CreditCard,
  Download,
  KeyRound,
  LogOut,
  Monitor,
  Moon,
  PanelLeft,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Sun,
  Trash2,
  Upload,
  User,
  X,
} from "lucide-react";
import { Button, focusField, Input, Kbd, Popover, Separator } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore, ThemePreference } from "../state/platform-store.ts";
import { isPersonalContextAvailable, isRealFreeTierAccount } from "../state/types.ts";
import { findShownProject } from "./app-phase.ts";
import { VersionHistoryPopover } from "./VersionHistoryPopover.tsx";

export interface TopBarProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

function nextTheme(current: ThemePreference): ThemePreference {
  if (current === "dark") return "light";
  if (current === "light") return "system";
  return "dark";
}

function themeLabel(current: ThemePreference): string {
  if (current === "light") return "Light theme (switch to system)";
  if (current === "dark") return "Dark theme (switch to light)";
  return "System theme (switch to dark)";
}

function Wordmark({
  onClick,
  compactOnMobile = false,
}: {
  readonly onClick: () => void;
  readonly compactOnMobile?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="vibecel home"
      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-1.5 py-1 font-mono text-xs font-semibold whitespace-nowrap tracking-tight text-foreground transition-colors hover:bg-accent sm:text-sm"
    >
      <svg viewBox="0 0 64 64" className="size-4 shrink-0 text-foreground sm:size-4.5" aria-hidden="true">
        <polygon points="4,8 60,8 32,58" fill="currentColor" />
        <rect x="11" y="19" width="42" height="5" fill="var(--background)" />
        <rect x="13" y="24" width="16" height="6" fill="var(--background)" />
        <rect x="16" y="30" width="10" height="4" fill="var(--background)" />
        <rect x="35" y="24" width="16" height="6" fill="var(--background)" />
        <rect x="38" y="30" width="10" height="4" fill="var(--background)" />
        <rect x="16" y="25" width="3" height="3" fill="currentColor" />
        <rect x="20" y="28" width="3" height="3" fill="currentColor" />
        <rect x="38" y="25" width="3" height="3" fill="currentColor" />
        <rect x="42" y="28" width="3" height="3" fill="currentColor" />
      </svg>
      <span className={compactOnMobile ? "hidden md:inline" : undefined}>
        <span className="text-muted-foreground">&lt;</span>
        <span>vibecel</span>
        <span className="text-muted-foreground">/&gt;</span>
      </span>
    </button>
  );
}

function ThemeToggleButton({
  theme,
  onToggle,
}: {
  readonly theme: ThemePreference;
  readonly onToggle: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={themeLabel(theme)}
      onClick={onToggle}
      className="size-8 text-muted-foreground hover:text-foreground"
    >
      {theme === "light" ? (
        <Sun className="size-4" aria-hidden="true" />
      ) : theme === "dark" ? (
        <Moon className="size-4" aria-hidden="true" />
      ) : (
        <Monitor className="size-4" aria-hidden="true" />
      )}
    </Button>
  );
}

function formatUsdCents(cents: number): string {
  return `$${(Math.max(0, cents) / 100).toFixed(2)}`;
}

function AccountMenu({ snapshot, store }: TopBarProps) {
  const { auth, health } = snapshot;
  const showDemoBadge = auth.isDemo && health?.allowDemoMode !== false;
  const billing = auth.billing;
  const tierLabel = billing ? billing.tier.charAt(0).toUpperCase() + billing.tier.slice(1) : "Free";
  const availableCents = billing ? (billing.availableBalanceCents ?? billing.availableCredits) : 150;
  const showBalance = !(isRealFreeTierAccount(snapshot) && availableCents <= 0);
  const balanceLabel = showBalance ? `${tierLabel} · ${formatUsdCents(availableCents)}` : tierLabel;

  return (
    <Popover
      triggerLabel="Account menu"
      triggerClassName="h-8 rounded-lg border border-border bg-surface-elevated/90 px-2.5 text-xs text-foreground shadow-control transition-colors hover:bg-accent"
      trigger={
        <>
          {auth.user?.avatarUrl ? (
            <img
              src="/api/auth/avatar"
              alt=""
              width={18}
              height={18}
              className="size-4.5 rounded-full object-cover"
            />
          ) : (
            <User className="size-3.5 text-muted-foreground" aria-hidden="true" />
          )}
          <span className="hidden max-w-24 truncate sm:inline">{auth.user?.name ?? "Account"}</span>
        </>
      }
    >
      {(close) => (
        <div className="flex flex-col gap-1">
          <div className="px-2.5 py-1.5">
            <p className="truncate text-xs font-semibold text-foreground">{auth.user?.name}</p>
            <p className="truncate text-xs text-muted-foreground">{auth.user?.email}</p>
            {showDemoBadge && (
              <p className="mt-0.5 font-mono text-xs text-muted-foreground">
                Sandbox Demo · Canned preview
              </p>
            )}
          </div>
          <Separator className="my-1" />
          <button
            type="button"
            onClick={() => {
              close();
              store.openModal("billing");
            }}
            className="flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-accent"
          >
            <span className="inline-flex items-center gap-2">
              <CreditCard className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span>Plans &amp; Billing</span>
            </span>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {balanceLabel}
            </span>
          </button>
          {isPersonalContextAvailable(snapshot) && (
            <button
              type="button"
              onClick={() => {
                close();
                store.openModal("privacy");
              }}
              className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-accent"
            >
              <ShieldCheck className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span>Context &amp; Privacy</span>
            </button>
          )}
          {snapshot.activeWorkspace && (
            <button
              type="button"
              onClick={() => {
                close();
                store.openModal("publish");
              }}
              className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-accent"
            >
              <Upload className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span>Publish</span>
            </button>
          )}
          {snapshot.activeWorkspace && (
            <button
              type="button"
              onClick={() => {
                close();
                store.openModal("env");
              }}
              className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-accent"
            >
              <KeyRound className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span>Environment variables</span>
            </button>
          )}
          <Separator className="my-1" />
          <button
            type="button"
            onClick={() => {
              close();
              void store.logout();
            }}
            className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-destructive hover:bg-accent"
          >
            <LogOut className="size-3.5" aria-hidden="true" />
            <span>Sign out</span>
          </button>
        </div>
      )}
    </Popover>
  );
}

function WorkspaceSwitcherList({
  workspaces,
  activeWorkspaceId,
  idPrefix,
  onOpen,
  onRename,
  onDuplicate,
  onDelete,
}: {
  readonly workspaces: PlatformSnapshot["workspaces"];
  readonly activeWorkspaceId: string | null;
  readonly idPrefix: string;
  readonly onOpen: (id: string) => void;
  readonly onRename: (id: string, title: string) => void;
  readonly onDuplicate: (id: string) => void;
  readonly onDelete: (id: string) => void;
}) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  if (workspaces.length === 0) {
    return <p className="px-2.5 py-2 text-xs text-muted-foreground">No saved workspaces yet.</p>;
  }

  return (
    <ul className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
      {workspaces.map((ws) => {
        const isActive = ws.id === activeWorkspaceId;
        const isRenaming = renamingId === ws.id;
        const isConfirmingDelete = confirmDeleteId === ws.id;

        if (isRenaming) {
          return (
            <li key={ws.id} className="px-1 py-0.5">
              <form
                className="flex items-center gap-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  const trimmed = renameDraft.trim();
                  if (!trimmed) return;
                  onRename(ws.id, trimmed);
                  setRenamingId(null);
                  setRenameDraft("");
                }}
              >
                <Input
                  ref={focusField}
                  id={`${idPrefix}-rename-ws-${ws.id}`}
                  name="workspaceTitle"
                  aria-label={`Rename ${ws.title}`}
                  value={renameDraft}
                  maxLength={120}
                  onChange={(event) => setRenameDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setRenamingId(null);
                      setRenameDraft("");
                    }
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
                  onClick={() => {
                    setRenamingId(null);
                    setRenameDraft("");
                  }}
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
            key={ws.id}
            className={`group flex items-center gap-1 rounded-md pr-1 transition-colors ${
              isActive ? "bg-accent/70" : "hover:bg-accent"
            }`}
          >
            <button
              type="button"
              onClick={() => onOpen(ws.id)}
              className="min-w-0 flex-1 truncate px-2.5 py-1.5 text-left text-xs text-foreground"
            >
              {ws.title}
            </button>
            {isConfirmingDelete ? (
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDeleteId(null);
                    onDelete(ws.id);
                  }}
                  className="rounded px-1.5 py-0.5 text-xs font-medium text-destructive hover:bg-destructive/15"
                >
                  Delete?
                </button>
                <button
                  type="button"
                  aria-label="Cancel delete"
                  onClick={() => setConfirmDeleteId(null)}
                  className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <div className="flex shrink-0 items-center gap-0.5 transition-opacity focus-within:opacity-100 group-hover:opacity-100 pointer-fine:opacity-0">
                <button
                  type="button"
                  aria-label={`Rename ${ws.title}`}
                  title="Rename"
                  onClick={() => {
                    setConfirmDeleteId(null);
                    setRenamingId(ws.id);
                    setRenameDraft(ws.title);
                  }}
                  className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-foreground"
                >
                  <Pencil className="size-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={`Duplicate ${ws.title}`}
                  title="Duplicate"
                  onClick={() => onDuplicate(ws.id)}
                  className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-foreground"
                >
                  <Copy className="size-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${ws.title}`}
                  title="Delete"
                  onClick={() => {
                    setRenamingId(null);
                    setConfirmDeleteId(ws.id);
                  }}
                  className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-destructive"
                >
                  <Trash2 className="size-3" aria-hidden="true" />
                </button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function TopBar({ snapshot, store }: TopBarProps) {
  const { auth, workspaces, theme, route, envVars, health } = snapshot;
  const shownProject = findShownProject(snapshot);
  const showDemoBadge = auth.authenticated && auth.isDemo && health?.allowDemoMode !== false;
  const availableCredits = auth.billing?.availableBalanceCents ?? auth.billing?.availableCredits ?? null;
  const showLowCredits =
    auth.authenticated &&
    !isRealFreeTierAccount(snapshot) &&
    availableCredits !== null &&
    availableCredits < 20;
  const envCount = Object.keys(envVars).length;

  if (route.kind === "studio") {
    return (
      <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-chrome/90 px-3 backdrop-blur-xl">
        <div className="flex min-w-0 items-center gap-1.5">
          {auth.authenticated && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={snapshot.sidebarOpen ? "Hide projects sidebar" : "Show projects sidebar"}
              title="Projects sidebar (⌘\)"
              onClick={() => store.toggleSidebar()}
              className="size-8 shrink-0 rounded-lg text-muted-foreground hover:bg-surface-elevated hover:text-foreground"
            >
              <PanelLeft className="size-4" aria-hidden="true" />
            </Button>
          )}
          <Wordmark onClick={() => store.returnHome()} compactOnMobile />
          <span className="hidden text-muted-foreground/60 sm:inline" aria-hidden="true">
            /
          </span>
          <Popover
            triggerLabel="Switch workspace"
            triggerClassName="h-8 max-w-28 rounded-lg border-transparent bg-transparent px-1.5 text-xs font-medium text-foreground hover:border-border hover:bg-surface-elevated hover:shadow-control sm:max-w-52 sm:px-2"
            trigger={
              <>
                <span className="truncate">{shownProject?.title ?? "Untitled"}</span>
                <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              </>
            }
          >
            {(close) => (
              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  onClick={() => {
                    close();
                    void store.startNewProject();
                  }}
                  className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-foreground hover:bg-accent"
                >
                  <Plus className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  <span>New app</span>
                </button>
                <Separator className="my-1" />
                <WorkspaceSwitcherList
                  workspaces={workspaces}
                  activeWorkspaceId={shownProject?.id ?? null}
                  idPrefix="studio-topbar"
                  onOpen={(id) => {
                    close();
                    void store.openWorkspace(id);
                  }}
                  onRename={(id, title) => void store.renameWorkspace(id, title)}
                  onDuplicate={(id) => {
                    close();
                    void store.duplicateWorkspace(id);
                  }}
                  onDelete={(id) => void store.deleteWorkspace(id)}
                />
              </div>
            )}
          </Popover>
        </div>

        <nav aria-label="Studio toolbar" className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          <VersionHistoryPopover snapshot={snapshot} store={store} />

          <Button
            variant="ghost"
            size="sm"
            onClick={() => store.openModal("env")}
            aria-label="Environment variables"
            className="hidden h-8 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground sm:inline-flex"
          >
            <KeyRound className="size-3.5" aria-hidden="true" />
            <span className="hidden lg:inline">Env</span>
            {envCount > 0 && (
              <span className="font-mono text-xs text-foreground tabular-nums">{envCount}</span>
            )}
          </Button>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => void store.exportWorkspaceZip()}
            aria-label="Export workspace as ZIP"
            className="hidden h-8 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground sm:inline-flex"
          >
            <Download className="size-3.5" aria-hidden="true" />
            <span className="hidden lg:inline">Export</span>
          </Button>

          <Button
            variant="primary"
            size="sm"
            onClick={() => store.openModal("publish")}
            className="h-8 rounded-lg px-2.5 text-xs font-medium whitespace-nowrap shadow-control sm:px-3.5"
          >
            Publish
          </Button>

          <ThemeToggleButton theme={theme} onToggle={() => store.setTheme(nextTheme(theme))} />

          {showDemoBadge && (
            <span className="hidden h-6 items-center rounded-md border border-border bg-surface-elevated px-2 font-mono text-xs text-muted-foreground shadow-control lg:inline-flex">
              Sandbox Demo
            </span>
          )}

          {auth.authenticated ? (
            <AccountMenu snapshot={snapshot} store={store} />
          ) : (
            <Button
              variant="ghost"
              size="sm"
              aria-label="Sign in with Google"
              data-auth-url="/api/auth/google/start?mode=signin"
              onClick={() => void store.startGoogleAuth("signin")}
              className="h-8 px-2.5 text-xs text-muted-foreground hover:text-foreground"
            >
              Sign in
            </Button>
          )}
        </nav>
      </header>
    );
  }

  return (
    <header className="sticky top-0 z-30 w-full px-2.5 pt-3 sm:px-4 sm:pt-3.5">
      <div className="mx-auto flex h-12 w-full max-w-5xl items-center justify-between gap-1.5 rounded-xl border border-border bg-surface-chrome/85 px-2 shadow-elevated backdrop-blur-xl sm:gap-3 sm:px-3">
        <div className="flex min-w-0 items-center gap-1 sm:gap-1.5">
          {auth.authenticated && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={snapshot.sidebarOpen ? "Hide projects sidebar" : "Show projects sidebar"}
              title="Projects sidebar (⌘\)"
              onClick={() => store.toggleSidebar()}
              className="size-8 shrink-0 rounded-lg text-muted-foreground hover:bg-surface-elevated hover:text-foreground"
            >
              <PanelLeft className="size-4" aria-hidden="true" />
            </Button>
          )}
          <Wordmark onClick={() => store.returnHome()} />
          {auth.authenticated && workspaces.length > 0 && (
            <Popover
              triggerLabel="Workspaces"
              triggerClassName="hidden h-7 rounded-lg border-transparent bg-transparent px-2 text-xs text-muted-foreground hover:bg-surface-elevated hover:text-foreground sm:inline-flex"
              trigger={
                <>
                  <span>Projects</span>
                  <ChevronDown className="size-3" aria-hidden="true" />
                </>
              }
            >
              {(close) => (
                <WorkspaceSwitcherList
                  workspaces={workspaces}
                  activeWorkspaceId={shownProject?.id ?? null}
                  idPrefix="home-topbar"
                  onOpen={(id) => {
                    close();
                    void store.openWorkspace(id);
                  }}
                  onRename={(id, title) => void store.renameWorkspace(id, title)}
                  onDuplicate={(id) => {
                    close();
                    void store.duplicateWorkspace(id);
                  }}
                  onDelete={(id) => void store.deleteWorkspace(id)}
                />
              )}
            </Popover>
          )}
        </div>

        <nav aria-label="Workspace controls" className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          <button
            type="button"
            onClick={() => store.openModal("command")}
            aria-label="Open command palette"
            className="inline-flex size-8 shrink-0 items-center justify-center gap-2 rounded-lg border border-border bg-background/75 text-xs text-muted-foreground shadow-inset transition-colors hover:border-input hover:text-foreground sm:w-auto sm:px-2.5"
          >
            <Search className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Search...</span>
            <Kbd className="hidden sm:inline-flex">⌘K</Kbd>
          </button>

          {showLowCredits && availableCredits !== null && (
            <button
              type="button"
              onClick={() => store.openModal("billing")}
              className="hidden h-8 items-center gap-1.5 rounded-lg border border-warn/40 bg-warn/10 px-2.5 font-mono text-xs text-warn tabular-nums transition-colors hover:bg-warn/15 sm:inline-flex"
            >
              {formatUsdCents(availableCredits)} left
            </button>
          )}

          <ThemeToggleButton theme={theme} onToggle={() => store.setTheme(nextTheme(theme))} />

          {showDemoBadge && (
            <span className="hidden h-6 items-center rounded-md border border-border bg-surface-elevated px-2 font-mono text-xs text-muted-foreground shadow-control md:inline-flex">
              Sandbox Demo
            </span>
          )}

          {auth.authenticated ? (
            <AccountMenu snapshot={snapshot} store={store} />
          ) : (
            <Button
              variant="outline"
              size="sm"
              aria-label="Sign in with Google"
              data-auth-url="/api/auth/google/start?mode=signin"
              onClick={() => void store.startGoogleAuth("signin")}
              className="h-8 shrink-0 rounded-lg px-2.5 text-xs font-medium whitespace-nowrap shadow-control sm:px-3"
            >
              Sign in
            </Button>
          )}
        </nav>
      </div>
    </header>
  );
}
