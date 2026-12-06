import {
  Cloud,
  CreditCard,
  FolderGit2,
  LogOut,
  Monitor,
  Moon,
  Plus,
  ShieldCheck,
  Sparkles,
  Sun,
  User,
} from "lucide-react";
import { Badge, Button, Popover, Separator } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore, ThemePreference } from "../state/platform-store.ts";

export interface TopBarProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

function nextTheme(current: ThemePreference): ThemePreference {
  if (current === "system") return "light";
  if (current === "light") return "dark";
  return "system";
}

function themeLabel(current: ThemePreference): string {
  if (current === "light") return "Light theme (switch to dark)";
  if (current === "dark") return "Dark theme (switch to system)";
  return "System theme (switch to light)";
}

export function TopBar({ snapshot, store }: TopBarProps) {
  const { auth, workspaces, activeWorkspace, theme } = snapshot;
  const billing = auth.billing;
  const tierLabel = billing ? billing.tier.charAt(0).toUpperCase() + billing.tier.slice(1) : "Free";
  const creditsLabel = billing ? `${billing.availableCredits.toLocaleString()} cr` : "150 cr";

  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-background/85 px-4 backdrop-blur-md">
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          type="button"
          onClick={() => store.returnHome()}
          className="inline-flex items-center gap-2 rounded-md px-1.5 py-1 text-sm font-semibold tracking-tight text-foreground transition-colors hover:bg-accent"
        >
          <span className="inline-flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground shadow-sm">
            <Sparkles className="size-3.5" aria-hidden="true" />
          </span>
          <span>vibecel</span>
        </button>

        <Badge variant="outline" className="hidden font-normal text-muted-foreground md:inline-flex">
          powered by VibeCloud
        </Badge>

        {auth.authenticated && (
          <Popover
            triggerLabel="Switch workspace"
            trigger={
              <>
                <FolderGit2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
                <span className="max-w-36 truncate">
                  {activeWorkspace ? activeWorkspace.title : "Workspaces"}
                </span>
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
                  className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-primary hover:bg-accent"
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>New chat or app</span>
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
                          <Badge variant="outline" className="text-xs">
                            {ws.mode}
                          </Badge>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </Popover>
        )}
      </div>

      <nav aria-label="Workspace controls" className="flex items-center gap-2">
        {auth.authenticated && (
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => store.openModal("billing")}
              aria-label={`Billing and credits: ${tierLabel}, ${creditsLabel} available`}
            >
              <CreditCard className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span>{tierLabel}</span>
              <span className="text-muted-foreground">·</span>
              <span className="tabular-nums">{creditsLabel}</span>
            </Button>

            <Button
              variant="ghost"
              size="sm"
              onClick={() => store.openModal("cloud")}
              aria-label="Cloud integrations and deployment"
            >
              <Cloud className="size-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Cloud</span>
            </Button>
          </>
        )}

        <Button
          variant="ghost"
          size="icon"
          aria-label={themeLabel(theme)}
          onClick={() => store.setTheme(nextTheme(theme))}
        >
          {theme === "light" ? (
            <Sun className="size-4" aria-hidden="true" />
          ) : theme === "dark" ? (
            <Moon className="size-4" aria-hidden="true" />
          ) : (
            <Monitor className="size-4" aria-hidden="true" />
          )}
        </Button>

        {!auth.authenticated ? (
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              loading={snapshot.busyAuth}
              onClick={() => void store.startDemoMode()}
            >
              Try Interactive Demo
            </Button>
            <Button
              variant="primary"
              size="sm"
              data-auth-url="/api/auth/google/start?mode=signin"
              onClick={() => void store.startGoogleAuth("signin")}
            >
              Sign in with Google
            </Button>
          </div>
        ) : (
          <Popover
            triggerLabel="Account menu"
            trigger={
              <>
                {auth.user?.avatarUrl ? (
                  <img
                    src="/api/auth/avatar"
                    alt=""
                    width={20}
                    height={20}
                    className="size-5 rounded-full object-cover"
                  />
                ) : (
                  <User className="size-3.5 text-muted-foreground" aria-hidden="true" />
                )}
                <span className="hidden max-w-28 truncate sm:inline">
                  {auth.user?.name ?? "Account"}
                </span>
                {auth.isDemo && <Badge variant="info">Demo</Badge>}
              </>
            }
          >
            {(close) => (
              <div className="flex flex-col gap-1">
                <div className="px-2.5 py-1.5">
                  <p className="truncate text-xs font-semibold text-foreground">{auth.user?.name}</p>
                  <p className="truncate text-xs text-muted-foreground">{auth.user?.email}</p>
                </div>
                <Separator className="my-1" />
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
                    store.openModal("billing");
                  }}
                  className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-accent"
                >
                  <CreditCard className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  <span>Plans &amp; Credits</span>
                </button>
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
        )}
      </nav>
    </header>
  );
}
