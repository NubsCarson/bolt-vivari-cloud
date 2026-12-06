import { useState } from "react";
import {
  ArrowRight,
  Check,
  Copy,
  FolderGit2,
  Pencil,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { Button, Input, Spinner } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";
import { QUICK_BUILD_STARTERS } from "../state/starters.ts";
import {
  getFreeStarterStatus,
  hasOpenRouterKey,
  isFreeOpenRouterAccount,
  isHybridFreeModeAvailable,
  isRealFreeTierAccount,
  isUsingFreeStarterLane,
} from "../state/types.ts";
import { ChatMarkdown } from "./ChatMarkdown.tsx";
import { FreeAiContinueCard } from "./FreeAiContinueCard.tsx";
import { PortfolioPulseSection } from "./PortfolioPulseSection.tsx";
import { PromptComposer } from "./PromptComposer.tsx";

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

function RecentProjectsSection({
  workspaces,
  onOpenWorkspace,
  onRenameWorkspace,
  onDuplicateWorkspace,
  onDeleteWorkspace,
}: {
  readonly workspaces: PlatformSnapshot["workspaces"];
  readonly onOpenWorkspace: (id: string) => void;
  readonly onRenameWorkspace: (id: string, title: string) => void;
  readonly onDuplicateWorkspace: (id: string) => void;
  readonly onDeleteWorkspace: (id: string) => void;
}) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const recentProjects = workspaces.slice(0, 6);
  if (recentProjects.length === 0) return null;

  return (
    <section aria-labelledby="recent-projects-heading" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 id="recent-projects-heading" className="text-xs font-medium text-foreground">
          Recent projects
        </h2>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {workspaces.length}
        </span>
      </div>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {recentProjects.map((ws) => {
          const isRenaming = renamingId === ws.id;
          const isConfirmingDelete = confirmDeleteId === ws.id;
          return (
            <div
              key={ws.id}
              className="group flex flex-col justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-3 transition-colors hover:border-foreground/30 hover:bg-accent/40"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <FolderGit2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="font-mono text-xs text-muted-foreground">
                    {formatProjectUpdatedAt(ws.updatedAt)}
                  </span>
                </div>
                {isConfirmingDelete ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeleteId(null);
                        onDeleteWorkspace(ws.id);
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
                  <div className="flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                    <button
                      type="button"
                      aria-label={`Rename ${ws.title}`}
                      title="Rename"
                      onClick={() => {
                        setConfirmDeleteId(null);
                        setRenamingId(ws.id);
                        setRenameDraft(ws.title);
                      }}
                      className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground"
                    >
                      <Pencil className="size-3" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Duplicate ${ws.title}`}
                      title="Duplicate"
                      onClick={() => onDuplicateWorkspace(ws.id)}
                      className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground"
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
                      className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-destructive"
                    >
                      <Trash2 className="size-3" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>

              {isRenaming ? (
                <form
                  className="flex items-center gap-1"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const trimmed = renameDraft.trim();
                    if (!trimmed) return;
                    onRenameWorkspace(ws.id, trimmed);
                    setRenamingId(null);
                    setRenameDraft("");
                  }}
                >
                  <Input
                    id={`home-rename-ws-${ws.id}`}
                    name="workspaceTitle"
                    aria-label={`Rename ${ws.title}`}
                    value={renameDraft}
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
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenWorkspace(ws.id)}
                  className="flex items-center justify-between gap-2 text-left"
                >
                  <span className="truncate text-sm font-medium text-foreground">{ws.title}</span>
                  <ArrowRight
                    className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
                    aria-hidden="true"
                  />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function HomeConversation({ snapshot }: Pick<ChatHomeProps, "snapshot">) {
  if (snapshot.activeWorkspace?.mode !== "chat") return null;
  const turns = snapshot.messages.filter((message) =>
    message.content.text && (message.role === "user" || message.role === "assistant")
  );
  const draft = snapshot.streamingDraft?.text;
  if (turns.length === 0 && !draft) return null;

  return (
    <section aria-label="Current conversation" className="flex flex-col gap-3">
      {turns.map((message) => (
        <div key={message.id} className={message.role === "user" ? "self-end rounded-xl bg-muted px-3 py-2 text-sm" : "min-w-0 text-sm"}>
          {message.role === "user"
            ? <p className="whitespace-pre-wrap">{message.content.text}</p>
            : <ChatMarkdown content={message.content.text ?? ""} />}
        </div>
      ))}
      {draft && <ChatMarkdown content={draft} />}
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
  const { auth, context, busyContext, busyChat } = snapshot;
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

export function ChatHome({ snapshot, store }: ChatHomeProps) {
  const {
    auth,
    context,
    workspaces,
    busyContext,
    busyAuth,
    busyChat,
    busyEnhance,
    selectedLane,
    health,
  } = snapshot;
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
    <div className="flex flex-1 flex-col">
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-10 px-4 py-12 sm:px-6 sm:py-16">
        <section className="flex flex-col items-center gap-3 text-center">
          <h1
            id="home-heading"
            tabIndex={-1}
            className="text-3xl font-semibold tracking-tight text-foreground outline-none sm:text-4xl"
          >
            {firstName ? `What should we build, ${firstName}?` : "What would you like to build?"}
          </h1>
          <p className="max-w-lg text-sm text-muted-foreground">
            {freeByok && !hybridFree
              ? "Build and preview an app in your browser using your own OpenRouter key."
              : "Describe an app in plain English, drop in a screenshot, or run a /goal to publish and grow live."}
          </p>
        </section>

        <section className="mx-auto flex w-full max-w-2xl flex-col gap-3.5">
          <HomeConversation snapshot={snapshot} />
          <PromptComposer
            lane={selectedLane}
            tier={tier}
            busy={busyChat}
            busyEnhance={busyEnhance}
            freeStarter={freeStarter}
            puter={snapshot.puter}
            hybridFreeEnabled={hybridFree}
            usingFreeStarter={usingFreeStarter}
            onConnectPuter={() => store.openPuterAuthBridge()}
            placeholder="Describe an app to build, attach a screenshot, or run '/goal ...'..."
            onLaneChange={(lane) => store.setLane(lane)}
            onSubmit={(prompt, attachments) => void store.sendPrompt(prompt, false, attachments)}
            onEnhance={auth.authenticated ? (prompt) => store.enhancePrompt(prompt) : undefined}
            onStop={() => store.stopStreaming()}
          />

          <FreeAiContinueCard snapshot={snapshot} store={store} />

          {realFreeUser && snapshot.puter.signedIn && (
            <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-muted-foreground">
              <span className="font-mono text-foreground">
                Puter Free (@{snapshot.puter.username ?? "connected"})
              </span>
              <span>· $0 client-side AI active</span>
              <button
                type="button"
                onClick={() => void store.disconnectPuter()}
                className="underline decoration-border underline-offset-4 transition-colors hover:text-foreground hover:decoration-foreground"
              >
                Disconnect
              </button>
            </div>
          )}

          <div
            aria-label="Quick start templates"
            className="flex flex-wrap items-center justify-center gap-2"
          >
            {QUICK_BUILD_STARTERS.map((starter) => (
              <button
                key={starter.id}
                type="button"
                disabled={busyChat}
                onClick={() => void store.sendPrompt(starter.prompt, true)}
                className="inline-flex h-8 items-center rounded-full border border-border bg-card px-3.5 text-xs text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground disabled:opacity-50"
              >
                {starter.label}
              </button>
            ))}
          </div>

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
          <RecentProjectsSection
            workspaces={workspaces}
            onOpenWorkspace={(id) => void store.openWorkspace(id)}
            onRenameWorkspace={(id, title) => void store.renameWorkspace(id, title)}
            onDuplicateWorkspace={(id) => void store.duplicateWorkspace(id)}
            onDeleteWorkspace={(id) => void store.deleteWorkspace(id)}
          />
        )}

        {auth.authenticated && !freeByok && !context.connected && (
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

      <footer className="mx-auto flex w-full max-w-4xl items-center justify-center gap-2 px-4 py-6 text-xs text-muted-foreground">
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
