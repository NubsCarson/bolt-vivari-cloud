import { formatBillingDay, hasPaidAi, TIER_DEFINITIONS, type SubscriptionTier } from "@repo/contracts";
import { Alert, Button } from "@repo/ui";
import { formatUsd } from "../lib/format-usd.ts";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";

const SUPPORT_EMAIL = "nubs@nubs.site";

export interface PlanNoticeProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

function planName(tier: SubscriptionTier): string {
  return TIER_DEFINITIONS[tier].displayName;
}

function monthlyPrice(tier: SubscriptionTier): string {
  return `${formatUsd(TIER_DEFINITIONS[tier].priceMonthlyUsdCents)} a month`;
}

function describeReturn(snapshot: PlatformSnapshot): {
  readonly variant: "ok" | "info";
  readonly title: string;
  readonly text: string;
  readonly isWaiting: boolean;
} | null {
  const summary = snapshot.billing?.summary ?? snapshot.auth.billing;
  if (!snapshot.billingReturn || !snapshot.auth.authenticated || !summary) return null;
  if (snapshot.billingReturn.status === "canceled") {
    return {
      variant: "info",
      title: "Payment not finished",
      text: "You were not charged. You can try again in Plans & Billing.",
      isWaiting: false,
    };
  }
  if (snapshot.billingReturn.bought === "topup") {
    return {
      variant: "ok",
      title: "Thank you for your payment",
      text: `Your extra credit is ${formatUsd(summary.walletBalanceCents ?? 0)}. A new payment can take a minute to show here.`,
      isWaiting: true,
    };
  }
  if (summary.paidEntitlementActive !== true) {
    return {
      variant: "info",
      title: "Thank you. We are waiting for your payment",
      text: "Stripe confirms it in about a minute. Then your plan switches on by itself.",
      isWaiting: true,
    };
  }
  return {
    variant: "ok",
    title: `Payment received. Your ${planName(summary.tier)} plan is active`,
    text: `You have ${formatUsd(summary.monthlyRemaining)} of AI credit this month. The plan renews on ${formatBillingDay(summary.resetAt)} for ${formatUsd(TIER_DEFINITIONS[summary.tier].priceMonthlyUsdCents)}.`,
    isWaiting: false,
  };
}

// spec/billingPlans.md, "Story: Keep one paid plan per customer"
export function BillingReturnNotice({ snapshot, store }: PlanNoticeProps) {
  const notice = describeReturn(snapshot);
  if (!notice) return null;
  return (
    <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-3">
      <Alert variant={notice.variant} className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-semibold">{notice.title}</p>
          <p className="text-xs text-muted-foreground">{notice.text}</p>
        </div>
        <div className="flex items-center gap-2">
          {notice.isWaiting && (
            <Button
              variant="outline"
              size="sm"
              loading={snapshot.busyBilling}
              onClick={() => void store.refreshBilling()}
            >
              Check again
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => store.dismissBillingReturn()}>
            Close
          </Button>
        </div>
      </Alert>
    </div>
  );
}

function describePlanState(snapshot: PlatformSnapshot): {
  readonly variant: "warn" | "info";
  readonly title: string;
  readonly text: string;
  readonly action: "portal" | "write" | null;
  readonly actionLabel: string;
} | null {
  const summary = snapshot.billing?.summary ?? snapshot.auth.billing;
  if (!summary || snapshot.auth.isDemo) return null;
  const name = planName(summary.tier);
  const day = formatBillingDay(summary.resetAt);
  if (summary.disputeFrozen) {
    return {
      variant: "warn",
      title: "Your account is frozen",
      text: "A payment was disputed with your bank. Paid AI is off and nothing can be bought until this is settled.",
      action: "write",
      actionLabel: "Write to us",
    };
  }
  if (summary.firstPayment === "waiting") {
    return {
      variant: "info",
      title: "We are waiting for your payment",
      text: "Stripe confirms it in about a minute. Then your plan switches on by itself.",
      action: null,
      actionLabel: "",
    };
  }
  if (summary.firstPayment === "failed") {
    return {
      variant: "warn",
      title: "Your payment did not go through",
      text: "You were not charged and no plan was started. You can try again below, with another card if you like.",
      action: null,
      actionLabel: "",
    };
  }
  if (summary.tier !== "free" && summary.status === "past_due") {
    return {
      variant: "warn",
      title: `Your ${name} payment failed`,
      text: hasPaidAi(summary)
        ? "Your plan is paused until it is paid. You can still use your extra credit. Update your card and Stripe tries again."
        : "Your plan is paused until it is paid. Update your card and Stripe tries again. You do not need to buy it again.",
      action: "portal",
      actionLabel: "Update your card",
    };
  }
  if (summary.secondPlanTier) {
    return {
      variant: "warn",
      title: "You pay for two plans",
      text: `You use ${name}. You also pay for a second plan, ${planName(summary.secondPlanTier)}, at ${monthlyPrice(summary.secondPlanTier)}. ${summary.secondPlanNeedsHelp ? "Write to us and we end it for you." : "Cancel the one you do not need."}`,
      action: summary.secondPlanNeedsHelp ? "write" : "portal",
      actionLabel: summary.secondPlanNeedsHelp ? "Write to us" : "Manage billing",
    };
  }
  if (summary.tier !== "free" && summary.cancelAtPeriodEnd) {
    return {
      variant: "info",
      title: `Your ${name} plan ends on ${day}`,
      text: "You keep it until then and will not be charged again. You can still keep the plan.",
      action: "portal",
      actionLabel: `Keep ${name}`,
    };
  }
  if (summary.nextTier) {
    return {
      variant: "info",
      title: `Your plan changes to ${planName(summary.nextTier)} on ${day}`,
      text: `You keep ${name} until then. After that you pay ${monthlyPrice(summary.nextTier)}.`,
      action: null,
      actionLabel: "",
    };
  }
  return null;
}

// spec/billingPlans.md, "Story: Keep one paid plan per customer"
export function PlanStateNotice({ snapshot, store }: PlanNoticeProps) {
  const notice = describePlanState(snapshot);
  if (!notice) return null;
  return (
    <Alert variant={notice.variant} className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="font-semibold">{notice.title}</p>
        <p className="text-xs text-muted-foreground">{notice.text}</p>
      </div>
      {notice.action === "portal" && (
        <Button
          size="sm"
          loading={snapshot.busyBilling}
          onClick={() => void store.openBillingPortal()}
        >
          {notice.actionLabel}
        </Button>
      )}
      {notice.action === "write" && (
        <Button size="sm" asChild>
          <a href={`mailto:${SUPPORT_EMAIL}`}>{notice.actionLabel}</a>
        </Button>
      )}
    </Alert>
  );
}

// spec/billingPlans.md, "Moving to Scale changes the running Pro plan and starts no second one"
export function PlanChangeCard({ snapshot, store }: PlanNoticeProps) {
  const quote = snapshot.planChange;
  if (!quote) return null;
  const target = planName(quote.toTier);
  const current = planName(quote.fromTier);
  const day = formatBillingDay(quote.renewsAt);
  const renewal = `${formatUsd(quote.renewalCents)} a month`;
  const keepsPlan = quote.fromTier === quote.toTier;
  const startsToday = quote.creditTodayCents > 0;
  const lines = startsToday
    ? [
        quote.dueTodayCents > 0
          ? `You pay ${formatUsd(quote.dueTodayCents)} today for the rest of this month.`
          : "You pay nothing today. Your balance at Stripe covers the rest of this month.",
        `You get ${formatUsd(quote.creditTodayCents)} more AI credit now.`,
        `From ${day} it renews at ${renewal}.`,
      ]
    : keepsPlan
      ? ["You pay nothing today.", `${target} goes on and renews on ${day} at ${renewal}.`]
      : [
          "You pay nothing today.",
          `You keep ${current} until ${day}. From then ${target} renews at ${renewal}.`,
        ];
  return (
    <section
      aria-label={`Move to ${target}`}
      data-story='spec/billingPlans.md, "Story: Keep one paid plan per customer"'
      className="flex flex-col gap-3 rounded-xl border border-input bg-surface-elevated p-5 shadow-elevated"
    >
      <h2 className="text-sm font-semibold tracking-tight text-foreground">
        {keepsPlan ? `Keep ${target}` : `Move from ${current} to ${target}`}
      </h2>
      <ul className="flex flex-col gap-1 text-sm text-foreground">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          loading={snapshot.busyBilling}
          data-story='spec/billingPlans.md, "Story: Keep one paid plan per customer"'
          data-quint="upgradePlan"
          onClick={() => void store.confirmPlanChange()}
        >
          {quote.dueTodayCents > 0
            ? `Pay ${formatUsd(quote.dueTodayCents)} and move to ${target}`
            : keepsPlan
              ? `Keep ${target}`
              : `Move to ${target}`}
        </Button>
        <Button variant="outline" size="sm" onClick={() => store.cancelPlanChange()}>
          Go back
        </Button>
      </div>
    </section>
  );
}
