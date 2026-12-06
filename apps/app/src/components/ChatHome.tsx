import { ArrowRight, RefreshCw, ShieldCheck, X } from "lucide-react";
import { Button, Spinner } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";
import { QUICK_BUILD_STARTERS } from "../state/starters.ts";
import { PortfolioPulseSection } from "./PortfolioPulseSection.tsx";
import { PromptComposer } from "./PromptComposer.tsx";

export interface ChatHomeProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

const DEFAULT_VIBECLOUD_SITE_URL = "https://github.com/lalalune/vibecloud";

export function ChatHome({ snapshot, store }: ChatHomeProps) {
  const { auth, context, busyContext, busyAuth, busyChat, busyEnhance, selectedLane, health } = snapshot;
  const allowDemoMode = health?.allowDemoMode !== false;
  const tier = auth.billing?.tier ?? "free";
  const activeSuggestions = context.suggestions.filter((item) => item.status === "active").slice(0, 4);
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
            Describe an app in plain English, drop in a screenshot, or run a /goal to publish and grow live.
          </p>
        </section>

        <section className="mx-auto flex w-full max-w-2xl flex-col gap-3.5">
          <PromptComposer
            lane={selectedLane}
            tier={tier}
            busy={busyChat}
            busyEnhance={busyEnhance}
            placeholder="Describe an app to build, attach a screenshot, or run '/goal ...'..."
            onLaneChange={(lane) => store.setLane(lane)}
            onSubmit={(prompt, attachments) => void store.sendPrompt(prompt, false, attachments)}
            onEnhance={(prompt) => store.enhancePrompt(prompt)}
            onStop={() => store.stopStreaming()}
          />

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

          {!auth.authenticated && (
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1 text-xs text-muted-foreground">
              <button
                type="button"
                data-auth-url="/api/auth/google/start?mode=signin"
                onClick={() => void store.startGoogleAuth("signin")}
                className="font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground"
              >
                Sign in with Google
              </button>
              {allowDemoMode && (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    disabled={busyAuth}
                    onClick={() => void store.startDemoMode()}
                    className="transition-colors hover:text-foreground disabled:opacity-50"
                  >
                    {busyAuth ? "Starting sandbox..." : "Try sandbox demo"}
                  </button>
                </>
              )}
            </div>
          )}
        </section>

        {auth.authenticated && !context.connected && (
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

        {auth.authenticated && context.connected && context.profile && (
          <section aria-labelledby="suggestions-heading" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-baseline gap-2">
                <h2 id="suggestions-heading" className="text-xs font-medium text-foreground">
                  Best things to build for you
                </h2>
                <span className="text-xs text-muted-foreground">
                  {context.profile.profile.role}
                </span>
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
        )}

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
