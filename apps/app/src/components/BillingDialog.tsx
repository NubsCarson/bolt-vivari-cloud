import { useState } from "react";
import { Check, CreditCard, ExternalLink, KeyRound, Shield, Sparkles } from "lucide-react";
import {
  formatBillingDay,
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
import { formatUsd } from "../lib/format-usd.ts";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";
import {
  getFreeStarterStatus,
  isFreeOpenRouterAccount,
  isHybridFreeModeAvailable,
  isRealFreeTierAccount,
} from "../state/types.ts";
import { ModelsByokPanel } from "./ModelsByokPanel.tsx";
import { PlanChangeCard, PlanStateNotice } from "./PlanNotices.tsx";

export interface BillingDialogProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

const PAID_TIERS: readonly Exclude<SubscriptionTier, "free">[] = ["pro", "scale"];
const SPEND_CAP_PRESETS_CENTS: readonly (number | null)[] = [null, 2000, 5000, 10000];

const PLAN_BULLETS: Readonly<Record<Exclude<SubscriptionTier, "free">, readonly string[]>> = {
  pro: [
    "US$20.00 of AI credit every month",
    "Smarter coding models & image uploads",
    "Up to 50 saved projects",
    "Download app as ZIP anytime",
  ],
  scale: [
    "US$60.00 of AI credit every month",
    "Top reasoning models & image uploads",
    "Up to 500 saved projects",
    "Download app as ZIP anytime",
  ],
};

function isPaidEntitlementActive(summary: PlatformSnapshot["auth"]["billing"]): boolean {
  if (!summary) return false;
  const maybePaid = (summary as { readonly paidEntitlementActive?: boolean }).paidEntitlementActive;
  if (typeof maybePaid === "boolean") return maybePaid;
  return summary.tier !== "free" && summary.status === "active";
}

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
        label: "Own API key ($0)",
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
        ? "Monthly credits"
        : entry.entryType === "topup_purchase"
          ? "Extra credits"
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
          <span className="text-xs font-medium text-foreground">Monthly spend limit</span>
          {capAlertLevel >= 80 && (
            <Badge variant={capAlertLevel === 100 ? "destructive" : "warn"}>
              {capAlertLevel}% of limit
            </Badge>
          )}
          {capAlertLevel === 50 && <Badge variant="info">50% of limit</Badge>}
        </div>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {formatUsdCents(monthlySpendCents)} /{" "}
          {monthlySpendCapCents === null ? "No limit" : formatUsdCents(monthlySpendCapCents)}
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
            aria-label="Custom monthly spend limit in USD"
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
            Save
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
        <h2 className="text-sm font-semibold text-foreground">Recent usage</h2>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          Base {formatUsdCents(providerTotalCents)} · Fee {formatUsdCents(markupTotalCents)} · Total{" "}
          {formatUsdCents(totalPayCents)}
        </span>
      </div>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-left text-xs">
          <caption className="sr-only">Recent credit usage and receipts</caption>
          <thead className="border-b border-border bg-muted/60 text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Item</th>
              <th scope="col" className="px-3 py-2 font-medium">Type</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Base</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Fee</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {receipts.slice(0, 8).map((line) => (
              <tr key={line.id}>
                <td className="px-3 py-2 font-medium text-foreground">
                  <span className="block truncate">{line.label}</span>
                </td>
                <td className="px-3 py-2 font-mono text-muted-foreground">
                  {line.meter === "OwnInference"
                    ? "API key ($0)"
                    : line.entryType === "usage_debit"
                      ? "Usage"
                      : line.bucket}
                </td>
                <td className="px-3 py-2 text-right font-mono text-muted-foreground tabular-nums">
                  {line.entryType === "usage_debit" ? formatUsdCents(line.providerCents) : ""}
                </td>
                <td className="px-3 py-2 text-right font-mono text-muted-foreground tabular-nums">
                  {line.entryType === "usage_debit" ? formatUsdCents(line.markupCents) : ""}
                </td>
                <td className="px-3 py-2 text-right font-mono font-medium text-foreground tabular-nums">
                  {line.entryType === "usage_debit"
                    ? formatUsdCents(line.totalCents)
                    : `${line.totalCents < 0 ? "-" : "+"}${formatUsdCents(Math.abs(line.totalCents))}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function BottomFreeCard({
  dailyLimit,
  puter,
  onOpenPuterBridge,
}: {
  readonly dailyLimit: number;
  readonly puter: PlatformSnapshot["puter"];
  readonly onOpenPuterBridge: () => void;
}) {
  return (
    <section
      aria-label="Free building option"
      className="flex flex-col gap-3 rounded-xl border border-border bg-surface-chrome/90 p-4 shadow-panel sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h2 className="text-sm font-semibold tracking-tight text-foreground">
          Want to build for free?
        </h2>
        <p className="text-xs leading-relaxed text-muted-foreground">
          You get {dailyLimit} free builds a day. Connect a free Puter account for unlimited free
          builds. No card needed.
        </p>
      </div>
      <div className="shrink-0">
        {puter.signedIn ? (
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 py-1.5 font-mono text-xs text-foreground shadow-control">
            @{puter.username ?? "puter"} connected · Unlimited free builds
          </span>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onOpenPuterBridge}
            className="h-8 gap-1.5 bg-surface-elevated px-3 text-xs shadow-control"
          >
            <Sparkles className="size-3.5" aria-hidden="true" />
            <span>Continue with Puter</span>
          </Button>
        )}
      </div>
    </section>
  );
}

function AccountBalanceCard({
  currentTier,
  includedRemainingCents,
  includedAllowanceCents,
  walletBalanceCents,
  monthlySpendCents,
  monthlySpendCapCents,
  capAlertLevel,
  busyBilling,
  onOpenPortal,
  onSaveCap,
}: {
  readonly currentTier: SubscriptionTier;
  readonly includedRemainingCents: number;
  readonly includedAllowanceCents: number;
  readonly walletBalanceCents: number;
  readonly monthlySpendCents: number;
  readonly monthlySpendCapCents: number | null;
  readonly capAlertLevel: 0 | 50 | 80 | 100;
  readonly busyBilling: boolean;
  readonly onOpenPortal: () => void;
  readonly onSaveCap: (cents: number | null) => void;
}) {
  return (
    <Card className="gap-3.5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Badge variant="default">{currentTier.toUpperCase()}</Badge>
          <span className="text-xs text-muted-foreground">Current balance</span>
        </div>
        <Button
          variant="outline"
          size="sm"
          loading={busyBilling}
          onClick={onOpenPortal}
        >
          <span>Manage billing</span>
          <ExternalLink className="size-3.5" aria-hidden="true" />
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <div className="flex justify-between text-xs">
            <span className="text-muted-foreground">Monthly credits</span>
            <span className="font-mono font-medium tabular-nums">
              {formatUsdCents(includedRemainingCents)} / {formatUsdCents(includedAllowanceCents)}
            </span>
          </div>
          <Progress
            value={includedRemainingCents}
            max={Math.max(1, includedAllowanceCents)}
            aria-label="Monthly credits remaining"
          />
        </div>
        <div className="flex flex-col justify-between rounded-lg border border-border bg-muted/40 px-3 py-2">
          <span className="text-xs text-muted-foreground">Extra credits</span>
          <span className="font-mono text-lg font-semibold tabular-nums">
            {formatUsdCents(walletBalanceCents)}
          </span>
        </div>
      </div>

      <SpendCapControl
        monthlySpendCents={monthlySpendCents}
        monthlySpendCapCents={monthlySpendCapCents}
        capAlertLevel={capAlertLevel}
        busy={busyBilling}
        onSaveCap={onSaveCap}
      />
    </Card>
  );
}

function describePlanButton(state: {
  readonly name: string;
  readonly isCurrent: boolean;
  readonly isNext: boolean;
  readonly isFrozen: boolean;
  readonly isPaymentDue: boolean;
  readonly isPlanEnding: boolean;
  readonly canTakeBack: boolean;
  readonly hasPlan: boolean;
  readonly renewalDay: string;
}): { readonly label: string; readonly isActive: boolean } {
  if (state.isFrozen) return { label: "Not available", isActive: false };
  if (state.isPaymentDue) {
    return { label: state.isCurrent ? "Payment due" : `Move to ${state.name}`, isActive: false };
  }
  if (state.isNext) return { label: `Starts on ${state.renewalDay}`, isActive: false };
  if (state.canTakeBack) return { label: `Keep ${state.name}`, isActive: true };
  if (state.isCurrent) return { label: "Current plan", isActive: false };
  if (state.hasPlan) return { label: `Move to ${state.name}`, isActive: !state.isPlanEnding };
  return { label: `Get ${state.name}`, isActive: true };
}

function PlansBillingPanel({ snapshot, store }: BillingDialogProps) {
  const billing = snapshot.billing;
  const summary = billing?.summary ?? snapshot.auth.billing;
  const quotaBlocked = snapshot.quotaBlocked;
  const currentTier = summary && !summary.planNotStarted ? summary.tier : "free";
  const paidActive = isPaidEntitlementActive(summary);
  const hybridFree = isHybridFreeModeAvailable(snapshot);
  const freeStarter = getFreeStarterStatus(snapshot);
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
  const showBalanceCard = Boolean(
    summary &&
      (!requiresPaidUpgrade ||
        walletBalanceCents > 0 ||
        receipts.length > 0 ||
        summary.billingMode === "demo_sandbox"),
  );
  const showBottomFreeCard =
    hybridFree && (!snapshot.auth.authenticated || requiresPaidUpgrade);

  const isFrozen = summary?.disputeFrozen === true;
  const isPaymentDue = currentTier !== "free" && summary?.status === "past_due";
  const canAddCredit = snapshot.auth.isDemo || (currentTier !== "free" && !isFrozen);
  const renewalDay = summary ? formatBillingDay(summary.resetAt) : "";

  return (
    <div className="flex flex-col gap-5">
      {snapshot.urgentAlert && <Alert variant="destructive">{snapshot.urgentAlert}</Alert>}
      {snapshot.billingDone && <Alert variant="ok">{snapshot.billingDone}</Alert>}
      <PlanStateNotice snapshot={snapshot} store={store} />
      <PlanChangeCard snapshot={snapshot} store={store} />
      {quotaBlocked && (
        <Alert variant="warn">
          <div className="flex flex-col gap-1">
            <p className="font-semibold">Usage limit reached</p>
            <p className="text-xs">
              {quotaBlocked.message} ({formatUsdCents(quotaBlocked.availableCredits)} available ·{" "}
              {formatUsdCents(quotaBlocked.requiredCredits)} needed). Upgrade a plan or add extra
              credits below.
            </p>
          </div>
        </Alert>
      )}

      <section className="grid gap-3 md:grid-cols-2">
        {PAID_TIERS.map((tierId) => {
          const def = TIER_DEFINITIONS[tierId];
          const isCurrent =
            currentTier === tierId && (paidActive || snapshot.auth.isDemo || isPaymentDue);
          const isNext = summary?.nextTier === tierId;
          const button = describePlanButton({
            name: def.displayName,
            isCurrent,
            isNext,
            isFrozen,
            isPaymentDue,
            isPlanEnding: summary?.cancelAtPeriodEnd === true && currentTier !== "free",
            canTakeBack: isCurrent && Boolean(summary?.nextTier),
            hasPlan: currentTier !== "free",
            renewalDay,
          });
          const isRecommended = tierId === "pro";
          const bullets = PLAN_BULLETS[tierId];
          return (
            <Card
              key={tierId}
              className={`justify-between gap-4 rounded-xl p-5 ${
                isRecommended
                  ? "border-input bg-surface-elevated shadow-elevated"
                  : "border-border bg-card shadow-panel"
              }`}
            >
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold tracking-tight text-foreground">
                    {def.displayName}
                  </h2>
                  {isCurrent ? (
                    <Badge variant="ok">Current</Badge>
                  ) : isRecommended ? (
                    <Badge variant="outline" className="bg-background/70 font-mono text-[10px]">
                      Popular
                    </Badge>
                  ) : null}
                </div>
                <p className="font-mono text-2xl font-semibold tracking-tight tabular-nums">
                  US{formatWholeDollars(def.priceMonthlyUsdCents)}
                  <span className="font-sans text-xs font-normal text-muted-foreground"> a month</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {isCurrent && !isPaymentDue && !summary?.cancelAtPeriodEnd && !summary?.nextTier
                    ? `Renews on ${renewalDay} for ${formatUsd(def.priceMonthlyUsdCents)}.`
                    : "Renews every month until you cancel."}
                </p>
                <ul className="flex flex-col gap-2 text-xs text-muted-foreground">
                  {bullets.map((bullet) => (
                    <li key={bullet} className="flex items-center gap-2">
                      <Check className="size-3.5 shrink-0 text-ok" aria-hidden="true" />
                      <span>{bullet}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <Button
                variant={isCurrent ? "secondary" : "primary"}
                size="sm"
                disabled={!button.isActive}
                loading={snapshot.busyBilling}
                data-story='spec/billingPlans.md, "Story: Keep one paid plan per customer"'
                data-quint="buyPlan"
                onClick={() => void store.checkoutSubscription(tierId)}
                className="shadow-control"
              >
                {button.label}
              </Button>
            </Card>
          );
        })}
      </section>

      <p className="text-xs leading-relaxed text-muted-foreground">
        All prices are in US dollars. AI use counts at the provider price plus {MARKUP_PERCENT}%. Monthly
        credit that you do not use ends with the month. To cancel, open Manage billing. You keep the
        plan until the end of the month you paid for.
      </p>

      <section className="flex flex-col gap-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold tracking-tight text-foreground">Extra credits</h2>
          <span className="text-xs text-muted-foreground">
            {canAddCredit || isFrozen ? "Paid once. Never expire." : "Never expire. You need a plan to add them."}
          </span>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-3">
          {TOP_UP_PACKS.map((pack) => {
            const amount = formatWholeDollars(pack.priceUsdCents);
            return (
              <Card
                key={pack.id}
                className="flex-row items-center justify-between gap-3 rounded-xl bg-surface-chrome/90 px-4 py-3 shadow-panel"
              >
                <span className="font-mono text-base font-semibold text-foreground tabular-nums">
                  US{amount}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Add US${amount} in extra credits`}
                  disabled={!canAddCredit}
                  loading={snapshot.busyBilling}
                  onClick={() => void store.checkoutTopUp(pack.id)}
                  className="h-8 bg-surface-elevated px-3 text-xs shadow-control"
                >
                  Add
                </Button>
              </Card>
            );
          })}
        </div>
      </section>

      {showBalanceCard && summary && (
        <>
          <Separator />
          <AccountBalanceCard
            currentTier={currentTier}
            includedRemainingCents={includedRemainingCents}
            includedAllowanceCents={includedAllowanceCents}
            walletBalanceCents={walletBalanceCents}
            monthlySpendCents={monthlySpendCents}
            monthlySpendCapCents={monthlySpendCapCents}
            capAlertLevel={capAlertLevel}
            busyBilling={snapshot.busyBilling}
            onOpenPortal={() => void store.openBillingPortal()}
            onSaveCap={(cents) => void store.setMonthlySpendCap(cents)}
          />
        </>
      )}

      <UsageReceiptsSection
        receipts={receipts}
        providerTotalCents={usageTotals.providerCents}
        markupTotalCents={usageTotals.markupCents}
        totalPayCents={usageTotals.totalCents}
      />

      {showBottomFreeCard && (
        <BottomFreeCard
          dailyLimit={freeStarter?.dailyLimit ?? 3}
          puter={snapshot.puter}
          onOpenPuterBridge={() => store.openPuterAuthBridge()}
        />
      )}
    </div>
  );
}

export function BillingDialog({ snapshot, store }: BillingDialogProps) {
  const open = snapshot.openModal === "billing";
  const freeByok = isFreeOpenRouterAccount(snapshot);
  const showFreeAndKeyTab =
    freeByok ||
    isRealFreeTierAccount(snapshot) ||
    isHybridFreeModeAvailable(snapshot) ||
    snapshot.health?.byokEnabled !== false;
  const defaultTab = snapshot.billingTab ?? "plans";
  const tabsKey = `${defaultTab}:${open ? "open" : "closed"}`;

  return (
    <NativeDialog
      open={open}
      onOpenChange={(next) => store.openModal(next ? "billing" : null)}
      title="Plans & Pricing"
      description="Simple plans with built-in AI credits, or keep building for free."
      className="w-[min(94vw,48rem)]"
    >
      {showFreeAndKeyTab ? (
        <Tabs key={tabsKey} defaultValue={defaultTab} className="flex flex-col gap-4">
          <TabsList className="w-fit">
            <TabsTrigger value="plans">
              <CreditCard className="size-3.5" aria-hidden="true" />
              <span>Plans</span>
            </TabsTrigger>
            <TabsTrigger value="models">
              <KeyRound className="size-3.5" aria-hidden="true" />
              <span>Free &amp; API Key</span>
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
