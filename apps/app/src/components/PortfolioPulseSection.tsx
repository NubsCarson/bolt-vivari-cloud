import { Bot, Flame, RefreshCw, Rocket, Sparkles, TrendingUp } from "lucide-react";
import type { BreakoutStatus, PortfolioAppMetrics } from "@repo/contracts";
import { Badge, Button, Card, CardFooter, CardTitle, Progress } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";

export interface PortfolioPulseSectionProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

function formatMrrUsd(mrrCents: number): string {
  const dollars = Math.round(mrrCents / 100);
  return `$${dollars.toLocaleString()}/mo`;
}

function statusBadgeVariant(status: BreakoutStatus): "ok" | "info" | "secondary" {
  if (status === "breakout") return "ok";
  if (status === "traction") return "info";
  return "secondary";
}

function statusLabel(status: BreakoutStatus): string {
  if (status === "breakout") return "Breakout";
  if (status === "traction") return "Traction";
  return "Seed";
}

function PortfolioAppCard({
  app,
  busy,
  onOpenStudio,
  onOpenLaunch,
  onOpenCeo,
}: {
  readonly app: PortfolioAppMetrics;
  readonly busy: boolean;
  readonly onOpenStudio: () => void;
  readonly onOpenLaunch: () => void;
  readonly onOpenCeo: () => void;
}) {
  const isBreakout = app.breakoutStatus === "breakout";
  const wowText = app.wowMultiplier != null ? `${app.wowMultiplier.toFixed(1)}x WoW` : "Baseline";

  return (
    <Card
      className={
        isBreakout
          ? "flex flex-col justify-between gap-3 border-ok/40 p-4 shadow-sm"
          : "flex flex-col justify-between gap-3 p-4"
      }
    >
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle className="min-w-0 text-sm leading-snug">{app.title}</CardTitle>
          <div className="flex flex-wrap items-center gap-1">
            <Badge variant={statusBadgeVariant(app.breakoutStatus)}>
              {isBreakout && <Flame className="size-3" aria-hidden="true" />}
              <span>{statusLabel(app.breakoutStatus)}</span>
            </Badge>
            {app.raiseReady && <Badge variant="ok">Raise-Ready</Badge>}
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-muted/40 p-2.5 text-xs">
          <div className="flex flex-col gap-0.5">
            <dt className="text-muted-foreground">Weekly Active</dt>
            <dd className="font-semibold text-foreground tabular-nums">
              {app.latestActiveUsers.toLocaleString()} WAU
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-muted-foreground">Growth Rate</dt>
            <dd className="font-semibold text-foreground tabular-nums">{wowText}</dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-muted-foreground">Monthly Revenue</dt>
            <dd className="font-semibold text-foreground tabular-nums">
              {formatMrrUsd(app.latestMrrCents)}
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-muted-foreground">Referral Clicks</dt>
            <dd className="font-semibold text-foreground tabular-nums">
              {app.totalReferralClicks.toLocaleString()}
            </dd>
          </div>
        </dl>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">6-Week Doubling Radar</span>
            <span className="font-medium text-foreground tabular-nums">
              {app.doublingStreakWeeks}/{app.doublingTargetWeeks} wks
            </span>
          </div>
          <Progress
            value={app.doublingStreakWeeks}
            max={app.doublingTargetWeeks}
            aria-label={`${app.title} doubling streak progress`}
          />
        </div>
      </div>

      <CardFooter className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border pt-3">
        <Button variant="outline" size="sm" disabled={busy} onClick={onOpenStudio}>
          <span>Studio</span>
        </Button>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="outline" size="sm" disabled={busy} onClick={onOpenLaunch}>
            <Rocket className="size-3" aria-hidden="true" />
            <span>Launch GTM</span>
          </Button>
          <Button
            variant={isBreakout ? "primary" : "secondary"}
            size="sm"
            disabled={busy}
            onClick={onOpenCeo}
          >
            <Bot className="size-3" aria-hidden="true" />
            <span>Eliza CEO</span>
          </Button>
        </div>
      </CardFooter>
    </Card>
  );
}

export function PortfolioPulseSection({ snapshot, store }: PortfolioPulseSectionProps) {
  const { auth, growth, busyChat } = snapshot;
  const portfolio = growth.portfolio;

  const hasNumbers = portfolio
    ? portfolio.totalActiveUsers + portfolio.totalMrrCents + portfolio.totalReferralClicks > 0
    : false;
  if (!auth.authenticated || !portfolio || !hasNumbers) {
    return null;
  }

  return (
    <section aria-labelledby="portfolio-pulse-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <TrendingUp className="size-4 text-primary" aria-hidden="true" />
          <h2 id="portfolio-pulse-heading" className="text-sm font-semibold text-foreground">
            Your App Portfolio · 6-Week Doubling Radar
          </h2>
          <Badge variant="secondary" className="tabular-nums">
            {portfolio.totalActiveUsers.toLocaleString()} WAU · {formatMrrUsd(portfolio.totalMrrCents)}
          </Badge>
          {portfolio.raiseReadyCount > 0 && (
            <Badge variant="ok" className="tabular-nums">
              <Sparkles className="size-3" aria-hidden="true" />
              <span>{portfolio.raiseReadyCount} Raise-Ready</span>
            </Badge>
          )}
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Refresh portfolio traction radar"
          onClick={() => void store.refreshPortfolio()}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {portfolio.apps.map((app) => (
          <PortfolioAppCard
            key={app.workspaceId}
            app={app}
            busy={busyChat}
            onOpenStudio={() => void store.openWorkspaceTab(app.workspaceId, "preview")}
            onOpenLaunch={() => void store.openWorkspaceTab(app.workspaceId, "launch")}
            onOpenCeo={() => void store.openWorkspaceTab(app.workspaceId, "eliza_ceo")}
          />
        ))}
      </div>
    </section>
  );
}
