import {
  ArrowRight,
  Calendar,
  Layers,
  LayoutDashboard,
  Mail,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { Badge, Button, Card, CardFooter, CardTitle, Spinner } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";
import { PortfolioPulseSection } from "./PortfolioPulseSection.tsx";
import { PromptComposer } from "./PromptComposer.tsx";

export interface ChatHomeProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

const QUICK_BUILD_STARTERS: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
  readonly icon: "layers" | "dashboard" | "sparkles";
}> = [
  {
    id: "nextjs-fullstack",
    label: "Next.js App Router Full-Stack",
    prompt:
      "Build a full-stack Next.js App Router workspace app with API route handlers (POST/PATCH JSON), live status filters, and clean responsive design.",
    icon: "layers",
  },
  {
    id: "saas-dashboard",
    label: "Interactive SaaS Dashboard",
    prompt:
      "Build an interactive SaaS revenue and customer health dashboard with KPI cards, filterable table, and CSV export.",
    icon: "dashboard",
  },
  {
    id: "waitlist-pricing",
    label: "Launch Pricing & Waitlist",
    prompt:
      "Build a crisp SaaS landing page with interactive monthly/annual pricing tiers and a validated early-access waitlist form.",
    icon: "sparkles",
  },
];

export function ChatHome({ snapshot, store }: ChatHomeProps) {
  const { auth, context, busyContext, busyAuth, busyChat, selectedLane } = snapshot;
  const tier = auth.billing?.tier ?? "free";
  const activeSuggestions = context.suggestions.filter((item) => item.status === "active").slice(0, 5);
  const firstName = auth.user?.name.split(" ")[0] ?? null;

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col justify-center gap-8 px-4 py-10 sm:px-6 sm:py-16">
      <section className="flex flex-col items-center gap-3 text-center">
        <Badge variant="outline" className="gap-1.5 px-3 py-1 text-xs">
          <Sparkles className="size-3 text-primary" aria-hidden="true" />
          <span>Frontier cloud AI · Powered by VibeCloud</span>
        </Badge>
        <h1
          id="home-heading"
          tabIndex={-1}
          className="text-3xl font-semibold tracking-tight text-foreground outline-none sm:text-4xl"
        >
          {firstName ? `What should we build next, ${firstName}?` : "What would you like to build?"}
        </h1>
        <p className="max-w-xl text-sm text-muted-foreground">
          From your inbox to a live paid app in one tab — powered by VibeCloud. Start with plain
          English, or optionally connect read-only Gmail &amp; Calendar for tailored build ideas.
        </p>
      </section>

      <section className="mx-auto flex w-full max-w-2xl flex-col gap-3">
        <PromptComposer
          lane={selectedLane}
          tier={tier}
          busy={busyChat}
          placeholder="Ask anything, describe an app to build, or run '/goal Get 500 users & prep YC'..."
          onLaneChange={(lane) => store.setLane(lane)}
          onSubmit={(prompt) => void store.sendPrompt(prompt, false)}
          onStop={() => store.stopStreaming()}
        />
        <div
          aria-label="Quick start templates"
          className="flex flex-wrap items-center justify-center gap-2"
        >
          {QUICK_BUILD_STARTERS.map((starter) => (
            <Button
              key={starter.id}
              variant="outline"
              size="sm"
              disabled={busyChat}
              onClick={() => void store.sendPrompt(starter.prompt, true)}
              className="h-7 rounded-full border-border bg-card px-3 text-xs font-normal text-muted-foreground hover:text-foreground"
            >
              {starter.icon === "layers" ? (
                <Layers className="size-3 text-primary" aria-hidden="true" />
              ) : starter.icon === "dashboard" ? (
                <LayoutDashboard className="size-3 text-primary" aria-hidden="true" />
              ) : (
                <Sparkles className="size-3 text-primary" aria-hidden="true" />
              )}
              <span>{starter.label}</span>
            </Button>
          ))}
        </div>
      </section>

      {!auth.authenticated && (
        <section className="mx-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 shadow-sm">
          <div className="flex flex-col gap-0.5">
            <p className="text-sm font-medium text-foreground">Try it immediately with zero setup</p>
            <p className="text-xs text-muted-foreground">
              Launch the interactive founder sandbox (Maya Lin) or sign in with Google SSO.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              loading={busyAuth}
              onClick={() => void store.startDemoMode()}
            >
              Try Interactive Demo
            </Button>
            <Button
              variant="outline"
              size="sm"
              data-auth-url="/api/auth/google/start?mode=signin"
              onClick={() => void store.startGoogleAuth("signin")}
            >
              Sign in with Google
            </Button>
          </div>
        </section>
      )}

      {auth.authenticated && !context.connected && (
        <section className="mx-auto w-full max-w-2xl">
          <Card className="gap-3 p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <Mail className="size-4 text-primary" aria-hidden="true" />
                  <Calendar className="size-4 text-primary" aria-hidden="true" />
                  <CardTitle>Personalize build ideas with Gmail &amp; Calendar</CardTitle>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Optional read-only access (<span className="font-mono">gmail.readonly</span>,{" "}
                  <span className="font-mono">calendar.readonly</span>). We extract recurring workflows
                  in memory, never persist raw email bodies, and let you revoke &amp; purge in one click.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {auth.isDemo ? (
                  <Button
                    variant="primary"
                    size="sm"
                    loading={busyContext}
                    onClick={() => void store.syncContext()}
                  >
                    Sync Demo Context
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    size="sm"
                    data-auth-url="/api/auth/google/start?mode=connect_context"
                    onClick={() => void store.startGoogleAuth("connect_context")}
                  >
                    Connect Gmail &amp; Calendar
                  </Button>
                )}
              </div>
            </div>
          </Card>
        </section>
      )}

      {auth.authenticated && busyContext && (
        <section className="mx-auto flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner size="sm" aria-hidden />
          <span>Analyzing recent patterns to craft tailored app ideas...</span>
        </section>
      )}

      {auth.authenticated && context.connected && context.profile && (
        <section aria-labelledby="suggestions-heading" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="suggestions-heading" className="text-sm font-semibold text-foreground">
                Best things to build for you
              </h2>
              <Badge variant="secondary">
                {context.profile.profile.role} · {context.profile.sourceStats.emailsAnalyzed} emails ·{" "}
                {context.profile.sourceStats.calendarEventsAnalyzed} events
              </Badge>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => store.openModal("privacy")}
              >
                <ShieldCheck className="size-3.5" aria-hidden="true" />
                <span>Inspect &amp; Privacy</span>
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Refresh personal context suggestions"
                loading={busyContext}
                onClick={() => void store.syncContext()}
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>

          {activeSuggestions.length > 0 ? (
            <div data-grid="suggestions">
              {activeSuggestions.map((suggestion) => (
                <Card key={suggestion.id} data-card="suggestion" className="p-4 transition-shadow hover:shadow-md">
                  <div className="flex min-w-0 items-start justify-between gap-2">
                    <Badge variant="info" className="min-w-0 max-w-full truncate">
                      {suggestion.signalLabel}
                    </Badge>
                    <button
                      type="button"
                      aria-label={`Dismiss suggestion ${suggestion.title}`}
                      onClick={() => void store.dismissSuggestion(suggestion.id)}
                      className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </button>
                  </div>
                  <CardTitle className="min-w-0 text-sm leading-snug">{suggestion.title}</CardTitle>
                  <p className="min-w-0 text-xs leading-relaxed text-muted-foreground">{suggestion.summary}</p>
                  <CardFooter className="min-w-0 flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="max-w-full truncate">
                        {suggestion.stackBadge}
                      </Badge>
                      <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                        ~{suggestion.estimatedCredits} cr
                      </span>
                    </div>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busyChat}
                      onClick={() => void store.launchSuggestion(suggestion)}
                      className="shrink-0"
                    >
                      <span>Build &amp; Open</span>
                      <ArrowRight className="size-3.5" aria-hidden="true" />
                    </Button>
                  </CardFooter>
                </Card>
              ))}
            </div>
          ) : (
            <Card className="p-4">
              <p className="text-xs text-muted-foreground">
                All current suggestions were dismissed. Type anything above or refresh your context to
                generate fresh ideas.
              </p>
            </Card>
          )}
        </section>
      )}

      <PortfolioPulseSection snapshot={snapshot} store={store} />
    </main>
  );
}
