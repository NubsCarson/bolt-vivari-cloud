import { useState } from "react";
import {
  Copy,
  CreditCard,
  Crosshair,
  FolderGit2,
  FolderInput,
  GitBranch,
  KeyRound,
  Moon,
  PanelLeft,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  Upload,
} from "lucide-react";
import { Input, Kbd, NativeDialog } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";
import { QUICK_BUILD_STARTERS } from "../state/starters.ts";
import { isPersonalContextAvailable, isSending } from "../state/types.ts";

export interface CommandPaletteProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

interface PaletteItem {
  readonly id: string;
  readonly group: "Workspaces" | "Starters" | "Actions";
  readonly label: string;
  readonly hint?: string;
  readonly icon:
    | "workspace"
    | "new"
    | "import"
    | "sidebar"
    | "duplicate"
    | "starter"
    | "publish"
    | "github"
    | "inspector"
    | "env"
    | "billing"
    | "privacy"
    | "theme";
  readonly run: () => void;
}

function PaletteIcon({ kind }: { readonly kind: PaletteItem["icon"] }) {
  if (kind === "workspace") return <FolderGit2 className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "new") return <Plus className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "import") return <FolderInput className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "sidebar") return <PanelLeft className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "duplicate") return <Copy className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "starter") return <Sparkles className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "publish") return <Upload className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "github") return <GitBranch className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "inspector") return <Crosshair className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "env") return <KeyRound className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "billing") return <CreditCard className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "privacy") return <ShieldCheck className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  return <Sun className="size-3.5 text-muted-foreground" aria-hidden="true" />;
}

function whenHome(store: PlatformStore): Promise<void> {
  return new Promise((resolve) => {
    const isHome = () => store.getSnapshot().route.kind === "home";
    if (isHome()) {
      resolve();
      return;
    }
    const stop = store.subscribe(() => {
      if (!isHome()) return;
      stop();
      resolve();
    });
  });
}

async function buildStarter(store: PlatformStore, prompt: string): Promise<void> {
  await store.startNewProject();
  await whenHome(store);
  await store.sendPrompt(prompt, true);
}

function CommandPaletteContent({ snapshot, store }: CommandPaletteProps) {
  const [query, setQuery] = useState("");

  const closeAnd = (fn: () => void) => {
    store.openModal(null);
    fn();
  };

  const nextTheme = snapshot.resolvedTheme === "dark" ? "light" : "dark";
  const activeWs = snapshot.activeWorkspace;
  const isAuthenticated = snapshot.auth.authenticated;
  const healthFlags = snapshot.health;

  const normalized = query.trim().toLowerCase();
  const matchingWorkspaces = isAuthenticated
    ? (normalized
        ? snapshot.workspaces.filter((ws) => ws.title.toLowerCase().includes(normalized))
        : snapshot.workspaces
      ).slice(0, normalized ? 24 : 12)
    : [];

  const items: PaletteItem[] = [
    {
      id: "action-new",
      group: "Workspaces",
      label: "New chat or app",
      hint: "Home",
      icon: "new",
      run: () => closeAnd(() => void store.startNewProject()),
    },
    ...(isAuthenticated
      ? [
          {
            id: "action-import",
            group: "Workspaces" as const,
            label: "Import project",
            hint: "GitHub, folder, or ZIP",
            icon: "import" as const,
            run: () => closeAnd(() => store.openModal("import")),
          },
          {
            id: "action-sidebar",
            group: "Workspaces" as const,
            label: snapshot.sidebarOpen ? "Hide projects sidebar" : "Show projects sidebar",
            hint: "⌘\\",
            icon: "sidebar" as const,
            run: () => closeAnd(() => store.toggleSidebar()),
          },
        ]
      : []),
    ...(isAuthenticated && activeWs
      ? [
          {
            id: "action-duplicate",
            group: "Workspaces" as const,
            label: "Duplicate current workspace",
            hint: activeWs.title,
            icon: "duplicate" as const,
            run: () => closeAnd(() => void store.duplicateWorkspace(activeWs.id)),
          },
          ...(healthFlags?.userOwnedDeployEnabled !== false || healthFlags?.managedProvisioningEnabled !== false
            ? [
                {
                  id: "action-github",
                  group: "Actions" as const,
                  label: "Push to GitHub",
                  hint: "GitHub repo",
                  icon: "github" as const,
                  run: () => closeAnd(() => store.openModal("publish", "github")),
                },
              ]
            : []),
          {
            id: "action-publish",
            group: "Actions" as const,
            label: "Publish app",
            hint: "ZIP, GitHub, Vercel & Supabase",
            icon: "publish" as const,
            run: () => closeAnd(() => store.openModal("publish")),
          },
          {
            id: "action-env",
            group: "Actions" as const,
            label: "Environment variables",
            hint: ".env.local",
            icon: "env" as const,
            run: () => closeAnd(() => store.openModal("env")),
          },
        ]
      : []),
    ...matchingWorkspaces.map((ws): PaletteItem => ({
      id: `ws-${ws.id}`,
      group: "Workspaces",
      label: ws.title,
      hint: ws.pinned ? "Pinned" : "Open",
      icon: "workspace",
      run: () => closeAnd(() => void store.openWorkspace(ws.id)),
    })),
    ...(isSending(snapshot) ? [] : QUICK_BUILD_STARTERS).map((starter): PaletteItem => ({
      id: `starter-${starter.id}`,
      group: "Starters",
      label: starter.label,
      hint: starter.description,
      icon: "starter",
      run: () => closeAnd(() => void buildStarter(store, starter.prompt)),
    })),
    ...(isAuthenticated && snapshot.route.kind === "studio"
      ? [
          {
            id: "action-inspector",
            group: "Actions" as const,
            label: "Toggle element inspector",
            hint: snapshot.inspectorEnabled ? "Active" : "Preview target",
            icon: "inspector" as const,
            run: () => closeAnd(() => store.toggleInspectorMode()),
          },
        ]
      : []),
    ...(isAuthenticated
      ? [
          {
            id: "action-billing",
            group: "Actions" as const,
            label: "Plans & Billing",
            hint: "Plans & API key",
            icon: "billing" as const,
            run: () => closeAnd(() => store.openModal("billing")),
          },
          ...(isPersonalContextAvailable(snapshot)
            ? [
                {
                  id: "action-privacy",
                  group: "Actions" as const,
                  label: "Context & Privacy",
                  hint: "Inspect or purge",
                  icon: "privacy" as const,
                  run: () => closeAnd(() => store.openModal("privacy")),
                },
              ]
            : []),
        ]
      : []),
    {
      id: "action-theme",
      group: "Actions",
      label: `Switch to ${nextTheme} theme`,
      hint: "Appearance",
      icon: "theme",
      run: () => closeAnd(() => store.setTheme(nextTheme)),
    },
  ];

  const filtered = normalized
    ? items.filter(
        (item) =>
          item.label.toLowerCase().includes(normalized) ||
          (item.hint?.toLowerCase().includes(normalized) ?? false) ||
          item.group.toLowerCase().includes(normalized),
      )
    : items;

  const groups: readonly PaletteItem["group"][] = ["Workspaces", "Starters", "Actions"];

  return (
    <div className="flex flex-col gap-3">
      <div className="relative flex items-center">
        <Search
          className="pointer-events-none absolute left-3 size-3.5 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          ref={(node) => node?.setAttribute("autofocus", "")}
          id="command-palette-search"
          name="commandSearch"
          aria-label="Search commands and workspaces"
          placeholder="Search workspaces, starters, or actions..."
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && filtered[0]) {
              event.preventDefault();
              filtered[0].run();
            }
          }}
          className="h-9 bg-background/75 pl-9 text-xs shadow-inset"
        />
      </div>

      <div
        data-obsidian="scroll"
        className="flex max-h-80 flex-col gap-3 overflow-y-auto"
      >
        {filtered.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">No matching commands.</p>
        ) : (
          groups.map((groupName) => {
            const groupItems = filtered.filter((item) => item.group === groupName);
            if (groupItems.length === 0) return null;
            return (
              <div key={groupName} className="flex flex-col gap-1">
                <span className="px-2 font-mono text-[10px] font-medium uppercase tracking-widest text-muted-foreground/80">
                  {groupName}
                </span>
                <ul className="flex flex-col gap-0.5">
                  {groupItems.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={item.run}
                        className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-surface-elevated sm:items-center"
                      >
                        <span className="mt-0.5 shrink-0 sm:mt-0">
                          {item.icon === "theme" && snapshot.resolvedTheme === "light" ? (
                            <Moon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                          ) : (
                            <PaletteIcon kind={item.icon} />
                          )}
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                          <span className="font-medium text-foreground sm:shrink-0">
                            {item.label}
                          </span>
                          {item.hint && (
                            <span className="truncate text-muted-foreground">{item.hint}</span>
                          )}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })
        )}
      </div>

      <div className="flex items-center justify-between border-t border-border pt-2.5 text-xs text-muted-foreground">
        <span>
          {isSending(snapshot) ? "Starters come back when the build is done." : "Press Enter to run first match"}
        </span>
        <span className="inline-flex items-center gap-1">
          <Kbd>Esc</Kbd>
          <span>to close</span>
        </span>
      </div>
    </div>
  );
}

export function CommandPalette({ snapshot, store }: CommandPaletteProps) {
  return (
    <NativeDialog
      open={snapshot.openModal === "command"}
      onOpenChange={(next) => store.openModal(next ? "command" : null)}
      title="Command palette"
      description="Jump to a workspace, launch a starter, or run an action."
      className="w-[min(92vw,34rem)] p-4"
    >
      <CommandPaletteContent snapshot={snapshot} store={store} />
    </NativeDialog>
  );
}
