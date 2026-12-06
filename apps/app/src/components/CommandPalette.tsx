import { useState } from "react";
import {
  CreditCard,
  FolderGit2,
  KeyRound,
  Moon,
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

export interface CommandPaletteProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

interface PaletteItem {
  readonly id: string;
  readonly group: "Workspaces" | "Starters" | "Actions";
  readonly label: string;
  readonly hint?: string;
  readonly icon: "workspace" | "new" | "starter" | "publish" | "env" | "billing" | "privacy" | "theme";
  readonly run: () => void;
}

function PaletteIcon({ kind }: { readonly kind: PaletteItem["icon"] }) {
  if (kind === "workspace") return <FolderGit2 className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "new") return <Plus className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "starter") return <Sparkles className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "publish") return <Upload className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "env") return <KeyRound className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "billing") return <CreditCard className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  if (kind === "privacy") return <ShieldCheck className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  return <Sun className="size-3.5 text-muted-foreground" aria-hidden="true" />;
}

export function CommandPalette({ snapshot, store }: CommandPaletteProps) {
  const open = snapshot.openModal === "command";
  const [query, setQuery] = useState("");

  const closeAnd = (fn: () => void) => {
    setQuery("");
    store.openModal(null);
    fn();
  };

  const nextTheme = snapshot.resolvedTheme === "dark" ? "light" : "dark";

  const items: PaletteItem[] = [
    {
      id: "action-new",
      group: "Workspaces",
      label: "New chat or app",
      hint: "Home",
      icon: "new",
      run: () => closeAnd(() => store.returnHome()),
    },
    ...snapshot.workspaces.slice(0, 8).map((ws): PaletteItem => ({
      id: `ws-${ws.id}`,
      group: "Workspaces",
      label: ws.title,
      hint: "Open",
      icon: "workspace",
      run: () => closeAnd(() => void store.openWorkspace(ws.id)),
    })),
    ...QUICK_BUILD_STARTERS.map((starter): PaletteItem => ({
      id: `starter-${starter.id}`,
      group: "Starters",
      label: starter.label,
      hint: starter.description,
      icon: "starter",
      run: () => closeAnd(() => void store.sendPrompt(starter.prompt, true)),
    })),
    {
      id: "action-publish",
      group: "Actions",
      label: "Publish app",
      hint: "VibeCloud & Integrations",
      icon: "publish",
      run: () => closeAnd(() => store.openModal("publish")),
    },
    {
      id: "action-env",
      group: "Actions",
      label: "Environment variables",
      hint: ".env.local",
      icon: "env",
      run: () => closeAnd(() => store.openModal("env")),
    },
    {
      id: "action-billing",
      group: "Actions",
      label: "Plans & Billing",
      hint: "Dollars-only & BYOK",
      icon: "billing",
      run: () => closeAnd(() => store.openModal("billing")),
    },
    {
      id: "action-privacy",
      group: "Actions",
      label: "Context & Privacy",
      hint: "Inspect or purge",
      icon: "privacy",
      run: () => closeAnd(() => store.openModal("privacy")),
    },
    {
      id: "action-theme",
      group: "Actions",
      label: `Switch to ${nextTheme} theme`,
      hint: "Appearance",
      icon: "theme",
      run: () => closeAnd(() => store.setTheme(nextTheme)),
    },
  ];

  const normalized = query.trim().toLowerCase();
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
    <NativeDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setQuery("");
        store.openModal(next ? "command" : null);
      }}
      title="Command palette"
      description="Jump to a workspace, launch a starter, or run an action."
      className="w-[min(92vw,34rem)] p-4"
    >
      <div className="flex flex-col gap-3">
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-3 size-3.5 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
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
            className="h-9 pl-9 text-xs"
          />
        </div>

        <div className="flex max-h-80 flex-col gap-3 overflow-y-auto">
          {filtered.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">No matching commands.</p>
          ) : (
            groups.map((groupName) => {
              const groupItems = filtered.filter((item) => item.group === groupName);
              if (groupItems.length === 0) return null;
              return (
                <div key={groupName} className="flex flex-col gap-1">
                  <span className="px-2 font-mono text-xs text-muted-foreground">{groupName}</span>
                  <ul className="flex flex-col gap-0.5">
                    {groupItems.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={item.run}
                          className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-accent"
                        >
                          <span className="inline-flex min-w-0 items-center gap-2">
                            {item.icon === "theme" && snapshot.resolvedTheme === "light" ? (
                              <Moon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                            ) : (
                              <PaletteIcon kind={item.icon} />
                            )}
                            <span className="truncate font-medium">{item.label}</span>
                          </span>
                          {item.hint && (
                            <span className="shrink-0 truncate text-muted-foreground">{item.hint}</span>
                          )}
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
          <span>Press Enter to run first match</span>
          <span className="inline-flex items-center gap-1">
            <Kbd>Esc</Kbd>
            <span>to close</span>
          </span>
        </div>
      </div>
    </NativeDialog>
  );
}
