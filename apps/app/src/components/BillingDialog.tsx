import { Check, Cpu, CreditCard, ExternalLink, Sparkles, Zap } from "lucide-react";
import { TIER_DEFINITIONS, TOP_UP_PACKS, type SubscriptionTier } from "@repo/contracts";
import {
  Alert,
  Badge,
  Button,
  Card,
  NativeDialog,
  Progress,
  Separator,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";
import { ModelsByokPanel } from "./ModelsByokPanel.tsx";

export interface BillingDialogProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

const ORDERED_TIERS: readonly SubscriptionTier[] = ["free", "pro", "scale"];

function formatDollars(cents: number): string {
  return `$${(cents / 100).toFixed(0)}`;
}

function PlansCreditsPanel({ snapshot, store }: BillingDialogProps) {
  const billing = snapshot.billing;
  const summary = billing?.summary ?? snapshot.auth.billing;
  const quotaBlocked = snapshot.quotaBlocked;
  const currentTier = summary?.tier ?? "free";
  const monthlyAllowance = summary?.monthlyAllowance ?? 150;
  const monthlyRemaining = summary?.monthlyRemaining ?? 150;
  const topupRemaining = summary?.topupRemaining ?? 0;

  return (
    <div className="flex flex-col gap-5">
      {quotaBlocked && (
        <Alert variant="warn">
          <div className="flex flex-col gap-1">
            <p className="font-semibold">Out of Build Credits</p>
            <p className="text-xs">
              {quotaBlocked.message} (Required: {quotaBlocked.requiredCredits} cr · Available:{" "}
              {quotaBlocked.availableCredits} cr). Upgrade your plan or add a rollover credit pack below
              to continue right away.
            </p>
          </div>
        </Alert>
      )}

      {summary && (
        <Card className="gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Badge variant="default">{currentTier.toUpperCase()}</Badge>
              <Badge variant={summary.billingMode === "demo_sandbox" ? "info" : "ok"}>
                {summary.billingMode === "demo_sandbox" ? "Demo Sandbox Billing" : "Stripe Live"}
              </Badge>
            </div>
            <Button
              variant="outline"
              size="sm"
              loading={snapshot.busyBilling}
              onClick={() => void store.openBillingPortal()}
            >
              <span>Manage Billing Portal</span>
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Monthly Credits</span>
                <span className="font-medium tabular-nums">
                  {monthlyRemaining.toLocaleString()} / {monthlyAllowance.toLocaleString()} cr
                </span>
              </div>
              <Progress
                value={monthlyRemaining}
                max={Math.max(1, monthlyAllowance)}
                aria-label="Monthly credits remaining"
              />
            </div>
            <div className="flex flex-col justify-between rounded-lg border border-border bg-muted/50 px-3 py-2">
              <span className="text-xs text-muted-foreground">Non-Expiring Top-Up Rollover</span>
              <span className="text-lg font-semibold tabular-nums">
                {topupRemaining.toLocaleString()} cr
              </span>
            </div>
          </div>
        </Card>
      )}

      <section className="grid gap-3 md:grid-cols-3">
        {ORDERED_TIERS.map((tierId) => {
          const def = TIER_DEFINITIONS[tierId];
          const isCurrent = currentTier === tierId;
          return (
            <Card key={tierId} className="justify-between gap-4 p-4">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-foreground">{def.displayName}</h2>
                  {isCurrent && <Badge variant="ok">Current</Badge>}
                </div>
                <p className="text-2xl font-semibold tabular-nums">
                  {formatDollars(def.priceMonthlyUsdCents)}
                  <span className="text-xs font-normal text-muted-foreground">/mo</span>
                </p>
                <ul className="flex flex-col gap-1.5 text-xs text-muted-foreground">
                  <li className="flex items-center gap-1.5">
                    <Check className="size-3.5 text-ok" aria-hidden="true" />
                    <span>{def.monthlyCredits.toLocaleString()} monthly Build Credits</span>
                  </li>
                  <li className="flex items-center gap-1.5">
                    <Check className="size-3.5 text-ok" aria-hidden="true" />
                    <span>Up to {def.maxWorkspaces} workspaces</span>
                  </li>
                  <li className="flex items-center gap-1.5">
                    <Check className="size-3.5 text-ok" aria-hidden="true" />
                    <span>
                      {def.allowedLanes.includes("reasoning")
                        ? "Fast + Frontier Code + Reasoning lane"
                        : "Fast + Frontier Code models"}
                    </span>
                  </li>
                  <li className="flex items-center gap-1.5">
                    <Check className="size-3.5 text-ok" aria-hidden="true" />
                    <span>
                      {def.allowCloudDeploy
                        ? "1-click VibeCloud, Supabase & Vercel deploy"
                        : "In-browser vibecel live studio"}
                    </span>
                  </li>
                  {def.allowByok && (
                    <li className="flex items-center gap-1.5">
                      <Sparkles className="size-3.5 text-primary" aria-hidden="true" />
                      <span>Encrypted BYOK &amp; Team Seats</span>
                    </li>
                  )}
                </ul>
              </div>

              {tierId === "free" ? (
                <Button variant="outline" size="sm" disabled>
                  {isCurrent ? "Active Plan" : "Starter Tier"}
                </Button>
              ) : (
                <Button
                  variant={isCurrent ? "secondary" : "primary"}
                  size="sm"
                  disabled={isCurrent}
                  loading={snapshot.busyBilling}
                  onClick={() => void store.checkoutSubscription(tierId)}
                >
                  {isCurrent
                    ? "Current Plan"
                    : summary?.billingMode === "demo_sandbox"
                      ? `Instant Upgrade (${def.displayName})`
                      : `Upgrade to ${def.displayName}`}
                </Button>
              )}
            </Card>
          );
        })}
      </section>

      <Separator />

      <section className="flex flex-col gap-2.5">
        <h2 className="text-sm font-semibold text-foreground">One-Time Credit Top-Up Packs</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {TOP_UP_PACKS.map((pack) => (
            <Card key={pack.id} className="flex-row items-center justify-between gap-3 p-3.5">
              <div className="flex flex-col gap-0.5">
                <div className="flex items-center gap-1.5">
                  <Zap className="size-3.5 text-primary" aria-hidden="true" />
                  <span className="text-sm font-medium text-foreground">{pack.name}</span>
                </div>
                <span className="text-xs text-muted-foreground">
                  Non-expiring rollover · {formatDollars(pack.priceUsdCents)} one-time
                </span>
              </div>
              <Button
                variant="outline"
                size="sm"
                loading={snapshot.busyBilling}
                onClick={() => void store.checkoutTopUp(pack.id)}
              >
                Buy {formatDollars(pack.priceUsdCents)}
              </Button>
            </Card>
          ))}
        </div>
      </section>

      {billing && billing.ledger.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-foreground">Recent Credit Ledger</h2>
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-left text-xs">
              <caption className="sr-only">Recent build credit transactions</caption>
              <thead className="border-b border-border bg-muted/60 text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Event</th>
                  <th scope="col" className="px-3 py-2 font-medium">Model</th>
                  <th scope="col" className="px-3 py-2 font-medium">Bucket</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Credits</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {billing.ledger.slice(0, 8).map((entry) => (
                  <tr key={entry.id}>
                    <td className="px-3 py-2 font-medium text-foreground">{entry.entryType}</td>
                    <td className="px-3 py-2 font-mono text-muted-foreground">
                      {entry.modelId ?? "—"}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">{entry.bucket}</td>
                    <td className="px-3 py-2 text-right font-medium tabular-nums">
                      {entry.creditsDelta > 0 ? `+${entry.creditsDelta}` : entry.creditsDelta}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

export function BillingDialog({ snapshot, store }: BillingDialogProps) {
  const open = snapshot.openModal === "billing";

  return (
    <NativeDialog
      open={open}
      onOpenChange={(next) => store.openModal(next ? "billing" : null)}
      title="vibecel Plans, Credits & Cloud Models"
      description="Hosted frontier cloud models with margin-safe credit metering, VibeCloud dollars-only hosting, rollover top-ups, and optional encrypted BYOK."
      className="w-[min(94vw,54rem)]"
    >
      <Tabs defaultValue="plans" className="flex flex-col gap-4">
        <TabsList className="w-fit">
          <TabsTrigger value="plans">
            <CreditCard className="size-3.5" aria-hidden="true" />
            <span>Plans &amp; Credits</span>
          </TabsTrigger>
          <TabsTrigger value="models">
            <Cpu className="size-3.5" aria-hidden="true" />
            <span>Models &amp; BYOK</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="plans">
          <PlansCreditsPanel snapshot={snapshot} store={store} />
        </TabsContent>

        <TabsContent value="models">
          <ModelsByokPanel snapshot={snapshot} store={store} />
        </TabsContent>
      </Tabs>
    </NativeDialog>
  );
}
