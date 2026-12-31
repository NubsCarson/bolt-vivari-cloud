import type { ModelLane } from "./agent-runtime.ts";

export type SubscriptionTier = "free" | "pro" | "scale";

export type SubscriptionStatus = "active" | "past_due" | "canceled" | "trialing";

export type CreditBucket = "monthly" | "topup";

export type CreditLedgerEntryType =
  | "monthly_grant"
  | "topup_purchase"
  | "usage_debit"
  | "refund"
  | "adjustment";

export type UsageMeter = "Building" | "Production" | "MeteredInference" | "OwnInference";

export type CapAlertLevel = 0 | 50 | 80 | 100;

export type TopUpPackId = "pack_1000" | "pack_2500" | "pack_10000" | "pack_5000";

export type BillingMode = "stripe_live" | "demo_sandbox";

export const MARKUP_PERCENT = 20;

export interface TopUpPack {
  readonly id: TopUpPackId;
  readonly name: string;
  readonly credits: number;
  readonly priceUsdCents: number;
  readonly stripePriceEnvKey: string;
}

export interface TierDefinition {
  readonly tier: SubscriptionTier;
  readonly displayName: string;
  readonly priceMonthlyUsdCents: number;
  readonly monthlyCredits: number;
  readonly includedUsageCents?: number;
  readonly maxWorkspaces: number;
  readonly dailyFrontierBuildCap: number | null;
  readonly allowedLanes: readonly ModelLane[];
  readonly allowByok: boolean;
  readonly allowCloudDeploy: boolean;
  readonly allowCustomDomains?: boolean;
  readonly allowContextSync: boolean;
  readonly allowTopUps: boolean;
  readonly stripePriceEnvKey: string | null;
}

export const TIER_DEFINITIONS: Readonly<Record<SubscriptionTier, TierDefinition>> = {
  free: {
    tier: "free",
    displayName: "Free",
    priceMonthlyUsdCents: 0,
    monthlyCredits: 0,
    includedUsageCents: 0,
    maxWorkspaces: 3,
    dailyFrontierBuildCap: 3,
    allowedLanes: ["fast", "frontier_code"],
    allowByok: false,
    allowCloudDeploy: false,
    allowCustomDomains: false,
    allowContextSync: true,
    allowTopUps: false,
    stripePriceEnvKey: null,
  },
  pro: {
    tier: "pro",
    displayName: "Pro",
    priceMonthlyUsdCents: 2000,
    monthlyCredits: 2000,
    includedUsageCents: 2000,
    maxWorkspaces: 50,
    dailyFrontierBuildCap: null,
    allowedLanes: ["fast", "frontier_code"],
    allowByok: false,
    allowCloudDeploy: true,
    allowCustomDomains: false,
    allowContextSync: true,
    allowTopUps: true,
    stripePriceEnvKey: "STRIPE_PRICE_PRO_MONTHLY",
  },
  scale: {
    tier: "scale",
    displayName: "Scale",
    priceMonthlyUsdCents: 6000,
    monthlyCredits: 6000,
    includedUsageCents: 6000,
    maxWorkspaces: 500,
    dailyFrontierBuildCap: null,
    allowedLanes: ["fast", "frontier_code", "reasoning"],
    allowByok: true,
    allowCloudDeploy: true,
    allowCustomDomains: true,
    allowContextSync: true,
    allowTopUps: true,
    stripePriceEnvKey: "STRIPE_PRICE_SCALE_MONTHLY",
  },
};

export const KEPT_VERSIONS_BY_TIER: Readonly<Record<SubscriptionTier, number>> = { free: 5, pro: 25, scale: 50 };

export const TOP_UP_PACKS: readonly TopUpPack[] = [
  {
    id: "pack_1000",
    name: "$10 Wallet Top-Up",
    credits: 1000,
    priceUsdCents: 1000,
    stripePriceEnvKey: "STRIPE_PRICE_TOPUP_1000",
  },
  {
    id: "pack_2500",
    name: "$25 Wallet Top-Up",
    credits: 2500,
    priceUsdCents: 2500,
    stripePriceEnvKey: "STRIPE_PRICE_TOPUP_2500",
  },
  {
    id: "pack_10000",
    name: "$100 Wallet Top-Up",
    credits: 10000,
    priceUsdCents: 10000,
    stripePriceEnvKey: "STRIPE_PRICE_TOPUP_10000",
  },
];

export const LANE_RESERVATION_FLOOR_CREDITS: Readonly<Record<ModelLane, number>> = {
  fast: 5,
  frontier_code: 40,
  reasoning: 75,
};

export const CREDIT_MICRO_USD_UNIT = 10_000;

export const DEFAULT_MARGIN_MULTIPLIER = 1.2;

export interface SubscriptionRecord {
  readonly id: string;
  readonly userId: string;
  readonly tier: SubscriptionTier;
  readonly status: SubscriptionStatus;
  readonly stripeCustomerId: string | null;
  readonly stripeSubscriptionId: string | null;
  readonly seatCount: number;
  readonly periodStart: number;
  readonly periodEnd: number;
  readonly cancelAtPeriodEnd: boolean;
  readonly disputeFrozen?: boolean;
}

export interface CreditBalanceRecord {
  readonly userId: string;
  readonly monthlyAllowance: number;
  readonly monthlyUsed: number;
  readonly topupRemaining: number;
  readonly resetAt: number;
  readonly updatedAt: number;
}

export interface CreditHoldRecord {
  readonly id: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly reservedCredits: number;
  readonly lane: ModelLane;
  readonly expiresAt: number;
  readonly dispatchedAt?: number | null;
  readonly settledAt: number | null;
  readonly unresolvedExposureCents?: number;
  readonly walletOnly?: boolean;
}

export interface CreditLedgerEntry {
  readonly id: string;
  readonly userId: string;
  readonly workspaceId: string | null;
  readonly entryType: CreditLedgerEntryType;
  readonly creditsDelta: number;
  readonly bucket: CreditBucket;
  readonly provider: string | null;
  readonly modelId: string | null;
  readonly costMicroUsd: number;
  readonly idempotencyKey: string;
  readonly createdAt: number;
}

export interface BillingReceiptLine {
  readonly id: string;
  readonly createdAt: number;
  readonly entryType: CreditLedgerEntryType;
  readonly meter: UsageMeter;
  readonly label: string;
  readonly modelId: string | null;
  readonly provider: string | null;
  readonly bucket: CreditBucket;
  readonly providerCents: number;
  readonly markupCents: number;
  readonly totalCents: number;
  readonly creditsDelta: number;
}

export interface BillingUsageTotals {
  readonly providerCents: number;
  readonly markupCents: number;
  readonly totalCents: number;
  readonly ownInferenceTurns: number;
}

export interface SpendCapUpdateRequest {
  readonly monthlyCapCents: number | null;
}

export interface FreeStarterStatus {
  readonly enabled: boolean;
  readonly dailyLimit: number;
  readonly usedToday: number;
  readonly remainingToday: number;
  readonly globalExhausted: boolean;
}

export interface CreditSummary {
  readonly tier: SubscriptionTier;
  readonly status: SubscriptionStatus;
  readonly monthlyAllowance: number;
  readonly monthlyUsed: number;
  readonly monthlyRemaining: number;
  readonly topupRemaining: number;
  readonly totalRemaining: number;
  readonly activeHoldsCredits: number;
  readonly availableCredits: number;
  readonly resetAt: number;
  readonly billingMode: BillingMode;
  readonly cancelAtPeriodEnd: boolean;
  readonly paidEntitlementActive?: boolean;
  readonly paidAiActive?: boolean;
  readonly nextTier?: SubscriptionTier | null;
  readonly firstPayment?: "waiting" | "failed" | null;
  readonly secondPlanTier?: SubscriptionTier | null;
  readonly secondPlanNeedsHelp?: boolean;
  readonly disputeFrozen?: boolean;
  readonly freeStarter?: FreeStarterStatus;
  readonly includedUsageCents?: number;
  readonly includedUsedCents?: number;
  readonly includedRemainingCents?: number;
  readonly walletBalanceCents?: number;
  readonly availableBalanceCents?: number;
  readonly monthlySpendCents?: number;
  readonly monthlySpendCapCents?: number | null;
  readonly capAlertLevel?: CapAlertLevel;
  readonly markupPercent?: number;
}

export function formatBillingDay(ms: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(ms);
}

export const PAID_PLAN_REQUIRED_ERROR = "This needs an active Pro or Scale plan, or extra credit.";

export function hasPaidAi(
  summary: Pick<CreditSummary, "paidAiActive" | "paidEntitlementActive"> | null | undefined,
): boolean {
  return summary?.paidAiActive ?? summary?.paidEntitlementActive === true;
}

export interface BillingSummaryResponse {
  readonly summary: CreditSummary;
  readonly subscription: SubscriptionRecord;
  readonly ledger: readonly CreditLedgerEntry[];
  readonly receipts?: readonly BillingReceiptLine[];
  readonly usageTotals?: BillingUsageTotals;
  readonly plans: readonly TierDefinition[];
  readonly topUpPacks: readonly TopUpPack[];
  readonly freeStarter?: FreeStarterStatus;
}

export type CheckoutRequest =
  | {
      readonly kind: "subscription";
      readonly tier: Exclude<SubscriptionTier, "free">;
      readonly returnUrl?: string;
    }
  | {
      readonly kind: "topup";
      readonly packId: TopUpPackId;
      readonly returnUrl?: string;
    };

export interface PlanChangeQuote {
  readonly fromTier: SubscriptionTier;
  readonly toTier: Exclude<SubscriptionTier, "free">;
  readonly dueTodayCents: number;
  readonly creditTodayCents: number;
  readonly renewalCents: number;
  readonly renewsAt: number;
  readonly quotedAt: number;
}

export interface CheckoutResponse {
  readonly mode: "stripe_redirect" | "demo_instant" | "plan_change";
  readonly url?: string;
  readonly summary?: CreditSummary;
  readonly quote?: PlanChangeQuote;
}

export interface PlanChangeRequest {
  readonly tier: Exclude<SubscriptionTier, "free">;
  readonly quotedAt: number;
  readonly dueTodayCents: number;
}

export interface PlanChangeResponse {
  readonly mode: "plan_changed" | "stripe_redirect";
  readonly url?: string;
  readonly summary?: CreditSummary;
}

export interface BillingPortalResponse {
  readonly mode: "stripe_redirect" | "demo_sandbox";
  readonly url?: string;
  readonly message?: string;
}

export interface QuotaExceededPayload {
  readonly code: "QUOTA_EXCEEDED";
  readonly message: string;
  readonly requiredCredits: number;
  readonly availableCredits: number;
  readonly tier: SubscriptionTier;
  readonly upgradeTiers: readonly SubscriptionTier[];
  readonly topUpPacks: readonly TopUpPack[];
}
