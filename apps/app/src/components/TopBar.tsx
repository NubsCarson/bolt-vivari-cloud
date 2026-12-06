import {
  ChevronDown,
  CreditCard,
  Download,
  KeyRound,
  LogOut,
  Monitor,
  Moon,
  Plus,
  Search,
  ShieldCheck,
  Sun,
  Upload,
  User,
} from "lucide-react";
import { Button, Kbd, Popover, Separator } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore, ThemePreference } from "../state/platform-store.ts";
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

function Wordmark({ onClick }: { readonly onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 font-mono text-sm font-semibold tracking-tight text-foreground transition-colors hover:bg-accent"
    >
      <svg viewBox="0 0 64 64" className="size-4.5 shrink-0 text-foreground" aria-hidden="true">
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
      <span>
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
  const balanceLabel = formatUsdCents(availableCents);

  return (
    <Popover
      triggerLabel="Account menu"
      triggerClassName="h-8 rounded-lg border-border/80 bg-transparent px-2 text-xs text-foreground"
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
              {tierLabel} · {balanceLabel}
            </span>
          </button>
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
          <button
            type="button"
            onClick={() => {
              close();
              store.openModal("publish");
            }}
            className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-accent"
          >
            <Upload className="size-3.5 text-muted-foreground" aria-hidden="true" />
            <span>Publish &amp; Cloud</span>
          </button>
          <Separator className="my-1" />
          {showDemoBadge && (
            <button
              type="button"
              data-auth-url="/api/auth/google/start?mode=signin"
              onClick={() => {
                close();
                void store.startGoogleAuth("signin");
              }}
              className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-foreground hover:bg-accent"
            >
              <User className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span>Sign in with Google</span>
            </button>
          )}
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

export function TopBar({ snapshot, store }: TopBarProps) {
  const { auth, workspaces, activeWorkspace, theme, route, envVars, health } = snapshot;
  const showDemoBadge = auth.authenticated && auth.isDemo && health?.allowDemoMode !== false;
  const availableCredits = auth.billing?.availableBalanceCents ?? auth.billing?.availableCredits ?? null;
  const showLowCredits = auth.authenticated && availableCredits !== null && availableCredits < 20;
  const envCount = Object.keys(envVars).length;

  if (route.kind === "studio") {
    return (
      <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-background/90 px-3 backdrop-blur-xl">
        <div className="flex min-w-0 items-center gap-1.5">
          <Wordmark onClick={() => store.returnHome()} />
          <span className="text-muted-foreground/60" aria-hidden="true">
            /
          </span>
          <Popover
            triggerLabel="Switch workspace"
            triggerClassName="h-8 max-w-52 rounded-lg border-transparent bg-transparent px-2 text-xs font-medium text-foreground hover:border-border hover:bg-accent"
            trigger={
              <>
                <span className="truncate">{activeWorkspace?.title ?? "Untitled"}</span>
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
                    store.returnHome();
                  }}
                  className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-foreground hover:bg-accent"
                >
                  <Plus className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  <span>New app</span>
                </button>
                <Separator className="my-1" />
                {workspaces.length === 0 ? (
                  <p className="px-2.5 py-2 text-xs text-muted-foreground">No saved workspaces yet.</p>
                ) : (
                  <ul className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
                    {workspaces.slice(0, 12).map((ws) => (
                      <li key={ws.id}>
                        <button
                          type="button"
                          onClick={() => {
                            close();
                            void store.openWorkspace(ws.id);
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-accent"
                        >
                          <span className="truncate">{ws.title}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </Popover>
        </div>

        <nav aria-label="Studio toolbar" className="flex items-center gap-1.5">
          <VersionHistoryPopover snapshot={snapshot} store={store} />

          <Button
            variant="ghost"
            size="sm"
            onClick={() => store.openModal("env")}
            aria-label="Environment variables"
            className="h-8 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground"
          >
            <KeyRound className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Env</span>
            {envCount > 0 && (
              <span className="font-mono text-xs text-foreground tabular-nums">{envCount}</span>
            )}
          </Button>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => void store.exportWorkspaceZip()}
            aria-label="Export workspace as ZIP"
            className="h-8 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground"
          >
            <Download className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Export</span>
          </Button>

          <Button
            variant="primary"
            size="sm"
            onClick={() => store.openModal("publish")}
            className="h-8 rounded-lg px-3 text-xs font-medium"
          >
            Publish
          </Button>

          <ThemeToggleButton theme={theme} onToggle={() => store.setTheme(nextTheme(theme))} />

          {showDemoBadge && (
            <span className="hidden h-6 items-center rounded-md border border-border bg-card px-2 font-mono text-xs text-muted-foreground md:inline-flex">
              Sandbox Demo
            </span>
          )}

          {auth.authenticated && <AccountMenu snapshot={snapshot} store={store} />}
        </nav>
      </header>
    );
  }

  return (
    <header className="sticky top-0 z-30 w-full px-4 pt-4">
      <div className="mx-auto flex h-12 w-full max-w-4xl items-center justify-between gap-3 rounded-xl border border-border/70 bg-background/80 px-3 backdrop-blur-xl">
        <div className="flex min-w-0 items-center gap-2">
          <Wordmark onClick={() => store.returnHome()} />
          {auth.authenticated && workspaces.length > 0 && (
            <Popover
              triggerLabel="Workspaces"
              triggerClassName="hidden h-7 rounded-lg border-transparent bg-transparent px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground sm:inline-flex"
              trigger={
                <>
                  <span>Projects</span>
                  <ChevronDown className="size-3" aria-hidden="true" />
                </>
              }
            >
              {(close) => (
                <ul className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
                  {workspaces.slice(0, 12).map((ws) => (
                    <li key={ws.id}>
                      <button
                        type="button"
                        onClick={() => {
                          close();
                          void store.openWorkspace(ws.id);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-accent"
                      >
                        <span className="truncate">{ws.title}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Popover>
          )}
        </div>

        <nav aria-label="Workspace controls" className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => store.openModal("command")}
            aria-label="Open command palette"
            className="inline-flex h-8 items-center gap-2 rounded-lg border border-border/80 bg-card/70 px-2.5 text-xs text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
          >
            <Search className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Search...</span>
            <Kbd>⌘K</Kbd>
          </button>

          {showLowCredits && availableCredits !== null && (
            <button
              type="button"
              onClick={() => store.openModal("billing")}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-warn/40 bg-warn/10 px-2.5 font-mono text-xs text-warn tabular-nums transition-colors hover:bg-warn/15"
            >
              {formatUsdCents(availableCredits)} left
            </button>
          )}

          <ThemeToggleButton theme={theme} onToggle={() => store.setTheme(nextTheme(theme))} />

          {showDemoBadge && (
            <span className="hidden h-6 items-center rounded-md border border-border bg-card px-2 font-mono text-xs text-muted-foreground md:inline-flex">
              Sandbox Demo
            </span>
          )}

          {auth.authenticated ? (
            <AccountMenu snapshot={snapshot} store={store} />
          ) : (
            <Button
              variant="ghost"
              size="sm"
              data-auth-url="/api/auth/google/start?mode=signin"
              onClick={() => void store.startGoogleAuth("signin")}
              className="h-8 px-2.5 text-xs text-muted-foreground hover:text-foreground"
            >
              Sign in
            </Button>
          )}
        </nav>
      </div>
    </header>
  );
}
