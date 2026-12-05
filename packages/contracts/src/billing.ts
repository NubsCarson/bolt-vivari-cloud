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

export type TopUpPackId = "pack_1000" | "pack_5000";

export type BillingMode = "stripe_live" | "demo_sandbox";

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
  readonly maxWorkspaces: number;
  readonly dailyFrontierBuildCap: number | null;
  readonly allowedLanes: readonly ModelLane[];
  readonly allowByok: boolean;
  readonly allowCloudDeploy: boolean;
  readonly allowContextSync: boolean;
  readonly allowTopUps: boolean;
  readonly stripePriceEnvKey: string | null;
}

export const TIER_DEFINITIONS: Readonly<Record<SubscriptionTier, TierDefinition>> = {
  free: {
    tier: "free",
    displayName: "Free",
    priceMonthlyUsdCents: 0,
    monthlyCredits: 150,
    maxWorkspaces: 3,
    dailyFrontierBuildCap: 3,
    allowedLanes: ["fast", "frontier_code"],
    allowByok: false,
    allowCloudDeploy: false,
    allowContextSync: true,
    allowTopUps: false,
    stripePriceEnvKey: null,
  },
  pro: {
    tier: "pro",
    displayName: "Pro",
    priceMonthlyUsdCents: 2900,
    monthlyCredits: 2000,
    maxWorkspaces: 50,
    dailyFrontierBuildCap: null,
    allowedLanes: ["fast", "frontier_code"],
    allowByok: false,
    allowCloudDeploy: true,
    allowContextSync: true,
    allowTopUps: true,
    stripePriceEnvKey: "STRIPE_PRICE_PRO_MONTHLY",
  },
  scale: {
    tier: "scale",
    displayName: "Scale",
    priceMonthlyUsdCents: 7900,
    monthlyCredits: 6500,
    maxWorkspaces: 500,
    dailyFrontierBuildCap: null,
    allowedLanes: ["fast", "frontier_code", "reasoning"],
    allowByok: true,
    allowCloudDeploy: true,
    allowContextSync: true,
    allowTopUps: true,
    stripePriceEnvKey: "STRIPE_PRICE_SCALE_MONTHLY",
  },
};

export const TOP_UP_PACKS: readonly TopUpPack[] = [
  {
    id: "pack_1000",
    name: "1,000 Build Credits",
    credits: 1000,
    priceUsdCents: 1200,
    stripePriceEnvKey: "STRIPE_PRICE_TOPUP_1000",
  },
  {
    id: "pack_5000",
    name: "5,000 Build Credits",
    credits: 5000,
    priceUsdCents: 5000,
    stripePriceEnvKey: "STRIPE_PRICE_TOPUP_5000",
  },
];

export const LANE_RESERVATION_FLOOR_CREDITS: Readonly<Record<ModelLane, number>> = {
  fast: 2,
  frontier_code: 15,
  reasoning: 30,
};

export const CREDIT_MICRO_USD_UNIT = 10_000;

export const DEFAULT_MARGIN_MULTIPLIER = 2.0;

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
  readonly settledAt: number | null;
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
}

export interface BillingSummaryResponse {
  readonly summary: CreditSummary;
  readonly subscription: SubscriptionRecord;
  readonly ledger: readonly CreditLedgerEntry[];
  readonly plans: readonly TierDefinition[];
  readonly topUpPacks: readonly TopUpPack[];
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

export interface CheckoutResponse {
  readonly mode: "stripe_redirect" | "demo_instant";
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
