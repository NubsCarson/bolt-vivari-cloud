import { useState } from "react";
import { Check, Cpu, CreditCard, ExternalLink, Shield, Sparkles, Wallet } from "lucide-react";
import {
  MARKUP_PERCENT,
  TIER_DEFINITIONS,
  TOP_UP_PACKS,
  type BillingReceiptLine,
  type CreditLedgerEntry,
  type SubscriptionTier,
} from "@repo/contracts";
import {
  Alert,
  Badge,
  Button,
  Card,
  Input,
  NativeDialog,
  Progress,
  Separator,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";
import {
  isFreeOpenRouterAccount,
  isHybridFreeModeAvailable,
  isRealFreeTierAccount,
} from "../state/types.ts";
import { ModelsByokPanel } from "./ModelsByokPanel.tsx";

export interface BillingDialogProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

const PAID_TIERS: readonly Exclude<SubscriptionTier, "free">[] = ["pro", "scale"];

function isPaidEntitlementActive(
  summary: PlatformSnapshot["auth"]["billing"],
): boolean {
  if (!summary) return false;
  const maybePaid = (summary as { readonly paidEntitlementActive?: boolean }).paidEntitlementActive;
  if (typeof maybePaid === "boolean") return maybePaid;
  return summary.tier !== "free" && summary.status === "active";
}

const SPEND_CAP_PRESETS_CENTS: readonly (number | null)[] = [null, 2000, 5000, 10000];

function formatWholeDollars(cents: number): string {
  return `$${(cents / 100).toFixed(0)}`;
}

function formatUsdCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

function deriveReceiptFromLedger(entry: CreditLedgerEntry): BillingReceiptLine {
  if (entry.entryType === "usage_debit") {
    const totalCents = Math.abs(entry.creditsDelta);
    const isOwn = totalCents === 0 || (entry.provider?.toLowerCase().startsWith("byok") ?? false);
    if (isOwn) {
      return {
        id: entry.id,
        createdAt: entry.createdAt,
        entryType: entry.entryType,
        meter: "OwnInference",
        label: "BYOK inference ($0)",
        modelId: entry.modelId,
        provider: entry.provider,
        bucket: entry.bucket,
        providerCents: 0,
        markupCents: 0,
        totalCents: 0,
        creditsDelta: entry.creditsDelta,
      };
    }
    const rawProvider =
      entry.costMicroUsd > 0
        ? Math.max(1, Math.floor(entry.costMicroUsd / 10_000))
        : Math.max(1, Math.ceil((totalCents * 100) / (100 + MARKUP_PERCENT)));
    const providerCents = Math.min(rawProvider, totalCents);
    const markupCents = totalCents - providerCents;
    return {
      id: entry.id,
      createdAt: entry.createdAt,
      entryType: entry.entryType,
      meter: "MeteredInference",
      label: entry.modelId ? `AI usage · ${entry.modelId}` : "AI usage",
      modelId: entry.modelId,
      provider: entry.provider,
      bucket: entry.bucket,
      providerCents,
      markupCents,
      totalCents,
      creditsDelta: entry.creditsDelta,
    };
  }
  return {
    id: entry.id,
    createdAt: entry.createdAt,
    entryType: entry.entryType,
    meter: "Building",
    label:
      entry.entryType === "monthly_grant"
        ? "Included monthly usage"
        : entry.entryType === "topup_purchase"
          ? "Prepaid wallet top-up"
          : entry.entryType,
    modelId: entry.modelId,
    provider: entry.provider,
    bucket: entry.bucket,
    providerCents: 0,
    markupCents: 0,
    totalCents: entry.creditsDelta,
    creditsDelta: entry.creditsDelta,
  };
}

function SpendCapControl({
  monthlySpendCents,
  monthlySpendCapCents,
  capAlertLevel,
  busy,
  onSaveCap,
}: {
  readonly monthlySpendCents: number;
  readonly monthlySpendCapCents: number | null;
  readonly capAlertLevel: 0 | 50 | 80 | 100;
  readonly busy: boolean;
  readonly onSaveCap: (cents: number | null) => void;
}) {
  const [customDollars, setCustomDollars] = useState(
    monthlySpendCapCents !== null ? String(Math.round(monthlySpendCapCents / 100)) : "",
  );

  const handleCustomSubmit = () => {
    const trimmed = customDollars.trim();
    if (!trimmed) {
      onSaveCap(null);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    onSaveCap(Math.round(parsed * 100));
  };

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/30 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Shield className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <span className="text-xs font-medium text-foreground">Hard Monthly Spend Cap</span>
          {capAlertLevel >= 80 && (
            <Badge variant={capAlertLevel === 100 ? "destructive" : "warn"}>
              {capAlertLevel}% of cap
            </Badge>
          )}
          {capAlertLevel === 50 && <Badge variant="info">50% of cap</Badge>}
        </div>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          Spent {formatUsdCents(monthlySpendCents)} /{" "}
          {monthlySpendCapCents === null ? "No cap" : formatUsdCents(monthlySpendCapCents)}
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {SPEND_CAP_PRESETS_CENTS.map((preset) => {
            const active = monthlySpendCapCents === preset;
            return (
              <Button
                key={preset === null ? "off" : String(preset)}
                variant={active ? "primary" : "outline"}
                size="sm"
                disabled={busy}
                onClick={() => {
                  setCustomDollars(preset === null ? "" : String(preset / 100));
                  onSaveCap(preset);
                }}
                className="h-7 px-2.5 font-mono text-xs"
              >
                {preset === null ? "Off" : formatWholeDollars(preset)}
              </Button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <Input
            id="billing-custom-spend-cap"
            name="customSpendCapUsd"
            type="number"
            min="0"
            step="1"
            aria-label="Custom monthly spend cap in USD"
            placeholder="Custom $"
            value={customDollars}
            onChange={(event) => setCustomDollars(event.target.value)}
            className="h-7 w-24 font-mono text-xs tabular-nums"
          />
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={handleCustomSubmit}
            className="h-7 px-2.5 text-xs"
          >
            Set Cap
          </Button>
        </div>
      </div>
    </div>
  );
}

function UsageReceiptsSection({
  receipts,
  providerTotalCents,
  markupTotalCents,
  totalPayCents,
}: {
  readonly receipts: readonly BillingReceiptLine[];
  readonly providerTotalCents: number;
  readonly markupTotalCents: number;
  readonly totalPayCents: number;
}) {
  if (receipts.length === 0) return null;

  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">Usage &amp; Receipts</h2>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          Provider {formatUsdCents(providerTotalCents)} + {MARKUP_PERCENT}% Markup{" "}
          {formatUsdCents(markupTotalCents)} = You pay {formatUsdCents(totalPayCents)}
        </span>
      </div>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-left text-xs">
          <caption className="sr-only">Dollars-only usage receipts showing provider cost, 20% markup, and total paid</caption>
          <thead className="border-b border-border bg-muted/60 text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Item</th>
              <th scope="col" className="px-3 py-2 font-medium">Meter</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Provider</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">20% Markup</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">You pay</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {receipts.slice(0, 8).map((line) => (
              <tr key={line.id}>
                <td className="px-3 py-2 font-medium text-foreground">
                  <span className="block truncate">{line.label}</span>
                </td>
                <td className="px-3 py-2 font-mono text-muted-foreground">
                  {line.meter === "OwnInference" ? "BYOK ($0)" : line.entryType === "usage_debit" ? "Metered" : line.bucket}
                </td>
                <td className="px-3 py-2 text-right font-mono text-muted-foreground tabular-nums">
                  {line.entryType === "usage_debit" ? formatUsdCents(line.providerCents) : "—"}
                </td>
                <td className="px-3 py-2 text-right font-mono text-muted-foreground tabular-nums">
                  {line.entryType === "usage_debit" ? formatUsdCents(line.markupCents) : "—"}
                </td>
                <td className="px-3 py-2 text-right font-mono font-medium text-foreground tabular-nums">
                  {line.entryType === "usage_debit"
                    ? formatUsdCents(line.totalCents)
                    : `+${formatUsdCents(Math.abs(line.totalCents))}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function RequiresPaidUpgradeAlert({
  freeByok,
  hybridFree,
  managedPaused,
  puter,
  onOpenPuterBridge,
}: {
  readonly freeByok: boolean;
  readonly hybridFree: boolean;
  readonly managedPaused: boolean;
  readonly puter: PlatformSnapshot["puter"];
  readonly onOpenPuterBridge: () => void;
}) {
  return (
    <Alert variant="info">
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1">
          <p className="font-semibold">
            {freeByok && !hybridFree
              ? "Hosted AI requires a paid plan"
              : "Upgrade for private cloud routing, vision & 50 MB+ storage"}
          </p>
          <p className="text-xs">
            {freeByok && !hybridFree
              ? "Use Models & BYOK to build in your browser with your own OpenRouter key. Upgrade for hosted AI."
              : hybridFree
                ? "Keep building free via Starter turns or Puter ($0 client-side AI), or upgrade to Pro ($20/mo) / Scale ($60/mo) for private cloud routing with zero popups, frontier models, and vision uploads."
                : "Upgrade to Pro ($20/mo) or Scale ($60/mo) for hosted AI builds. Your workspace history stays available."}
            {managedPaused && " Managed deployments are currently paused."}
          </p>
        </div>
        {hybridFree && (
          <div className="flex flex-wrap items-center gap-2">
            {puter.signedIn ? (
              <span className="font-mono text-xs text-foreground">
                Connected to Puter (@{puter.username ?? "active"}) · Unlimited $0 AI
              </span>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onOpenPuterBridge}
                className="h-7 px-2.5 text-xs"
              >
                <Sparkles className="size-3" aria-hidden="true" />
                <span>Continue Free with Puter</span>
              </Button>
            )}
          </div>
        )}
      </div>
    </Alert>
  );
}

function PlansBillingPanel({ snapshot, store }: BillingDialogProps) {
  const billing = snapshot.billing;
  const summary = billing?.summary ?? snapshot.auth.billing;
  const quotaBlocked = snapshot.quotaBlocked;
  const currentTier = summary?.tier ?? "free";
  const byokEnabled = snapshot.health?.byokEnabled !== false;
  const paidActive = isPaidEntitlementActive(summary);
  const managedPaused = snapshot.health?.managedProvisioningEnabled === false;
  const freeByok = isFreeOpenRouterAccount(snapshot);
  const hybridFree = isHybridFreeModeAvailable(snapshot);
  const requiresPaidUpgrade =
    snapshot.auth.authenticated && !snapshot.auth.isDemo && !paidActive;
  const includedAllowanceCents = requiresPaidUpgrade
    ? 0
    : (summary?.includedUsageCents ?? summary?.monthlyAllowance ?? 0);
  const includedRemainingCents = requiresPaidUpgrade
    ? 0
    : (summary?.includedRemainingCents ?? summary?.monthlyRemaining ?? 0);
  const walletBalanceCents = summary?.walletBalanceCents ?? summary?.topupRemaining ?? 0;
  const monthlySpendCents = summary?.monthlySpendCents ?? summary?.monthlyUsed ?? 0;
  const monthlySpendCapCents = summary?.monthlySpendCapCents ?? null;
  const capAlertLevel = summary?.capAlertLevel ?? 0;
  const receipts =
    billing?.receipts ??
    (billing?.ledger ? billing.ledger.map((entry) => deriveReceiptFromLedger(entry)) : []);
  const usageTotals = billing?.usageTotals ?? {
    providerCents: receipts
      .filter((item) => item.entryType === "usage_debit")
      .reduce((sum, item) => sum + item.providerCents, 0),
    markupCents: receipts
      .filter((item) => item.entryType === "usage_debit")
      .reduce((sum, item) => sum + item.markupCents, 0),
    totalCents: receipts
      .filter((item) => item.entryType === "usage_debit")
      .reduce((sum, item) => sum + item.totalCents, 0),
    ownInferenceTurns: receipts.filter((item) => item.meter === "OwnInference").length,
  };

  return (
    <div className="flex flex-col gap-5">
      {requiresPaidUpgrade && (
        <RequiresPaidUpgradeAlert
          freeByok={freeByok}
          hybridFree={hybridFree}
          managedPaused={managedPaused}
          puter={snapshot.puter}
          onOpenPuterBridge={() => store.openPuterAuthBridge()}
        />
      )}

      {quotaBlocked && (
        <Alert variant="warn">
          <div className="flex flex-col gap-1">
            <p className="font-semibold">Usage Limit Reached</p>
            <p className="text-xs">
              {quotaBlocked.message} (Required: {formatUsdCents(quotaBlocked.requiredCredits)} ·
              Available: {formatUsdCents(quotaBlocked.availableCredits)}). Upgrade your plan, raise
              your spend cap, or top up your prepaid wallet below to continue.
            </p>
          </div>
        </Alert>
      )}

      {summary && (
        <Card className="gap-3.5 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Badge variant="default">
                {requiresPaidUpgrade ? "NO PAID PLAN" : currentTier.toUpperCase()}
              </Badge>
              <Badge variant={summary.billingMode === "demo_sandbox" ? "info" : "ok"}>
                {summary.billingMode === "demo_sandbox" ? "Demo Sandbox Billing" : "Stripe Live"}
              </Badge>
              <span className="font-mono text-xs text-muted-foreground">
                Provider + {MARKUP_PERCENT}% floor markup
              </span>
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
                <span className="text-muted-foreground">
                  {requiresPaidUpgrade ? "Usable Plan Balance" : "Included Monthly Usage"}
                </span>
                <span className="font-mono font-medium tabular-nums">
                  {formatUsdCents(includedRemainingCents)} / {formatUsdCents(includedAllowanceCents)}
                </span>
              </div>
              <Progress
                value={includedRemainingCents}
                max={Math.max(1, includedAllowanceCents)}
                aria-label="Included monthly usage remaining"
              />
            </div>
            <div className="flex flex-col justify-between rounded-lg border border-border bg-muted/40 px-3 py-2">
              <span className="text-xs text-muted-foreground">Prepaid Wallet Balance (Rollover)</span>
              <span className="font-mono text-lg font-semibold tabular-nums">
                {formatUsdCents(walletBalanceCents)}
              </span>
            </div>
          </div>

          <SpendCapControl
            monthlySpendCents={monthlySpendCents}
            monthlySpendCapCents={monthlySpendCapCents}
            capAlertLevel={capAlertLevel}
            busy={snapshot.busyBilling}
            onSaveCap={(cents) => void store.setMonthlySpendCap(cents)}
          />
        </Card>
      )}

      <section className="grid gap-3 md:grid-cols-2">
        {PAID_TIERS.map((tierId) => {
          const def = TIER_DEFINITIONS[tierId];
          const isCurrent = currentTier === tierId && (paidActive || snapshot.auth.isDemo);
          const includedCents = def.includedUsageCents ?? def.monthlyCredits;
          return (
            <Card key={tierId} className="justify-between gap-4 p-4">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-foreground">{def.displayName}</h2>
                  {isCurrent && <Badge variant="ok">Current</Badge>}
                </div>
                <p className="font-mono text-2xl font-semibold tabular-nums">
                  {formatWholeDollars(def.priceMonthlyUsdCents)}
                  <span className="font-sans text-xs font-normal text-muted-foreground">/mo</span>
                </p>
                <ul className="flex flex-col gap-1.5 text-xs text-muted-foreground">
                  <li className="flex items-center gap-1.5">
                    <Check className="size-3.5 shrink-0 text-ok" aria-hidden="true" />
                    <span>Includes {formatUsdCents(includedCents)} {managedPaused ? "hosted AI usage" : "AI and cloud usage"}</span>
                  </li>
                  <li className="flex items-center gap-1.5">
                    <Check className="size-3.5 shrink-0 text-ok" aria-hidden="true" />
                    <span>Private cloud routing (zero popups) &amp; Vision image uploads</span>
                  </li>
                  <li className="flex items-center gap-1.5">
                    <Check className="size-3.5 shrink-0 text-ok" aria-hidden="true" />
                    <span>
                      {def.allowedLanes.includes("reasoning")
                        ? "Fast + Frontier Code + Reasoning lane"
                        : "Fast + Frontier Code models"}
                    </span>
                  </li>
                  <li className="flex items-center gap-1.5">
                    <Check className="size-3.5 shrink-0 text-ok" aria-hidden="true" />
                    <span>
                      {tierId === "scale"
                        ? "250 MB+ cloud storage · Up to 500 workspaces"
                        : "50 MB+ cloud storage · Up to 50 workspaces"}
                    </span>
                  </li>
                  <li className="flex items-center gap-1.5">
                    <Check className="size-3.5 shrink-0 text-ok" aria-hidden="true" />
                    <span>1-click runnable ZIP export &amp; live studio</span>
                  </li>
                  {def.allowByok && byokEnabled && (
                    <li className="flex items-center gap-1.5">
                      <Sparkles className="size-3.5 shrink-0 text-foreground" aria-hidden="true" />
                      <span>$0 BYOK inference &amp; Custom Domains</span>
                    </li>
                  )}
                </ul>
              </div>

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
                    : `Upgrade to ${def.displayName} (${formatWholeDollars(def.priceMonthlyUsdCents)}/mo)`}
              </Button>
            </Card>
          );
        })}
      </section>

      <Separator />

      <section className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-foreground">Prepaid Wallet Top-Ups</h2>
          <span className="text-xs text-muted-foreground">
            Non-expiring rollover · Billed at provider cost + {MARKUP_PERCENT}% floor markup
          </span>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {TOP_UP_PACKS.map((pack) => (
            <Card key={pack.id} className="justify-between gap-3 p-3.5">
              <div className="flex flex-col gap-0.5">
                <div className="flex items-center gap-1.5">
                  <Wallet className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  <span className="font-mono text-sm font-semibold text-foreground tabular-nums">
                    {formatWholeDollars(pack.priceUsdCents)}
                  </span>
                </div>
                <span className="text-xs text-muted-foreground">{pack.name}</span>
              </div>
              <Button
                variant="outline"
                size="sm"
                loading={snapshot.busyBilling}
                onClick={() => void store.checkoutTopUp(pack.id)}
                className="w-full"
              >
                Add {formatWholeDollars(pack.priceUsdCents)}
              </Button>
            </Card>
          ))}
        </div>
      </section>

      <UsageReceiptsSection
        receipts={receipts}
        providerTotalCents={usageTotals.providerCents}
        markupTotalCents={usageTotals.markupCents}
        totalPayCents={usageTotals.totalCents}
      />
    </div>
  );
}

export function BillingDialog({ snapshot, store }: BillingDialogProps) {
  const open = snapshot.openModal === "billing";
  const freeByok = isFreeOpenRouterAccount(snapshot);
  const byokEnabled =
    freeByok ||
    isRealFreeTierAccount(snapshot) ||
    snapshot.health?.byokEnabled !== false;
  const defaultTab = snapshot.billingTab ?? (freeByok ? "models" : "plans");
  const tabsKey = `${defaultTab}:${freeByok ? "free" : "paid"}`;

  return (
    <NativeDialog
      open={open}
      onOpenChange={(next) => store.openModal(next ? "billing" : null)}
      title={byokEnabled ? "vibecel Plans, Dollars-Only Billing & Models" : "vibecel Plans & Dollars-Only Billing"}
      description={
        byokEnabled
          ? "Compare plans, manage usage, or connect your own provider key."
          : "Paid Pro ($20/mo) and Scale ($60/mo) plans with transparent provider cost + 20% floor markup, prepaid rollover wallet, and hard monthly spend caps."
      }
      className="w-[min(94vw,54rem)]"
    >
      {byokEnabled ? (
        <Tabs key={tabsKey} defaultValue={defaultTab} className="flex flex-col gap-4">
          <TabsList className="w-fit">
            <TabsTrigger value="plans">
              <CreditCard className="size-3.5" aria-hidden="true" />
              <span>Plans &amp; Billing</span>
            </TabsTrigger>
            <TabsTrigger value="models">
              <Cpu className="size-3.5" aria-hidden="true" />
              <span>Models &amp; BYOK</span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="plans">
            <PlansBillingPanel snapshot={snapshot} store={store} />
          </TabsContent>

          <TabsContent value="models">
            <ModelsByokPanel snapshot={snapshot} store={store} />
          </TabsContent>
        </Tabs>
      ) : (
        <PlansBillingPanel snapshot={snapshot} store={store} />
      )}
    </NativeDialog>
  );
}
