import { randomUUID } from "node:crypto";
import type {
  BillingMode,
  BillingReceiptLine,
  BillingSummaryResponse,
  BillingUsageTotals,
  CreditBalanceRecord,
  CreditBucket,
  CreditHoldRecord,
  CreditLedgerEntry,
  CreditLedgerEntryType,
  CreditSummary,
  ModelLane,
  QuotaExceededPayload,
  SubscriptionRecord,
  SubscriptionStatus,
  SubscriptionTier,
  UsageMeter,
} from "@repo/contracts";
import type { DbStore } from "@repo/db";
import { z } from "zod";
import {
  BILLING_PERIOD_MS,
  calculateBillLine,
  calculateCapAlertLevel,
  calculateSettledCredits,
  convertMicroUsdToProviderCents,
  DAY_MS,
  DEFAULT_HOLD_TTL_MS,
  DEFAULT_MARGIN_MULTIPLIER,
  DEMO_SANDBOX_FREE_CREDITS,
  formatUsdCents,
  getLaneReservationFloor,
  getTierDefinition,
  getUpgradeOptions,
  isLaneAllowedForTier,
  isPaidSubscriptionTier,
  listTierDefinitions,
  listTopUpPacks,
  MARKUP_PERCENT,
  type UpgradeOptions,
} from "./catalog.ts";
import { BillingError } from "./errors.ts";

const SubscriptionTierSchema = z.enum(["free", "pro", "scale"]);
const SubscriptionStatusSchema = z.enum(["active", "past_due", "canceled", "trialing"]);
const ModelLaneSchema = z.enum(["fast", "frontier_code", "reasoning"]);
const CreditBucketSchema = z.enum(["monthly", "topup"]);
const CreditLedgerEntryTypeSchema = z.enum([
  "monthly_grant",
  "topup_purchase",
  "usage_debit",
  "refund",
  "adjustment",
]);

const SubscriptionRowSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  tier: SubscriptionTierSchema,
  status: SubscriptionStatusSchema,
  stripe_customer_id: z.string().nullable(),
  stripe_subscription_id: z.string().nullable(),
  seat_count: z.number(),
  period_start: z.number(),
  period_end: z.number(),
  cancel_at_period_end: z.number(),
});

const CreditBalanceRowSchema = z.object({
  user_id: z.string(),
  monthly_allowance: z.number(),
  monthly_used: z.number(),
  topup_remaining: z.number(),
  reset_at: z.number(),
  updated_at: z.number(),
});

const CreditHoldRowSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  workspace_id: z.string(),
  reserved_credits: z.number(),
  lane: ModelLaneSchema,
  expires_at: z.number(),
  settled_at: z.number().nullable(),
});

const CreditLedgerRowSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  workspace_id: z.string().nullable(),
  entry_type: CreditLedgerEntryTypeSchema,
  credits_delta: z.number(),
  bucket: CreditBucketSchema,
  provider: z.string().nullable(),
  model_id: z.string().nullable(),
  cost_microusd: z.number(),
  idempotency_key: z.string(),
  created_at: z.number(),
});

export interface BillingSummaryView extends BillingSummaryResponse {
  readonly tier: SubscriptionTier;
  readonly status: SubscriptionStatus;
  readonly monthlyRemaining: number;
  readonly topupRemaining: number;
  readonly totalAvailable: number;
  readonly reservedCredits: number;
  readonly resetAt: number;
  readonly demoMode: boolean;
  readonly receipts: readonly BillingReceiptLine[];
  readonly usageTotals: BillingUsageTotals;
}

export interface EnsureAccountOptions {
  readonly tier?: SubscriptionTier;
}

export interface BillingSummaryOptions {
  readonly ledgerLimit?: number;
  readonly isDemo?: boolean;
}

export interface ReserveHoldOptions {
  readonly reservedCredits?: number;
  readonly ttlMs?: number;
  readonly skipDailyCap?: boolean;
  readonly meter?: UsageMeter;
  readonly isDemo?: boolean;
  readonly allowFreeOwnInference?: boolean;
}

export interface ReserveHoldGranted {
  readonly ok: true;
  readonly holdId: string;
  readonly reservedCredits: number;
  readonly expiresAt: number;
  readonly availableCreditsAfterHold: number;
}

export type ReserveHoldDeniedReason =
  | "INSUFFICIENT_CREDITS"
  | "SPEND_CAP_REACHED"
  | "LANE_NOT_ALLOWED"
  | "DAILY_FRONTIER_CAP_REACHED"
  | "SUBSCRIPTION_INACTIVE";

export interface ReserveHoldDenied {
  readonly ok: false;
  readonly code: "QUOTA_EXCEEDED";
  readonly reason: ReserveHoldDeniedReason;
  readonly message: string;
  readonly tier: SubscriptionTier;
  readonly requiredCredits: number;
  readonly availableCredits: number;
  readonly upgradeOptions: UpgradeOptions;
  readonly payload: QuotaExceededPayload;
}

export type ReserveHoldResult = ReserveHoldGranted | ReserveHoldDenied;

export interface SettleHoldUsage {
  readonly exactCostMicroUsd: number;
  readonly provider?: string | null;
  readonly modelId?: string | null;
  readonly model?: string | null;
  readonly marginMultiplier?: number;
  readonly meter?: UsageMeter;
  readonly strictCapacity?: boolean;
  readonly idempotencyKey?: string;
}

export interface SettleHoldResult {
  readonly settled: boolean;
  readonly alreadyReleased: boolean;
  readonly idempotentReplay: boolean;
  readonly holdId: string;
  readonly creditsCharged: number;
  readonly requestedCredits: number;
  readonly monthlyDebited: number;
  readonly topupDebited: number;
  readonly uncollectedCredits: number;
  readonly providerCents: number;
  readonly markupCents: number;
  readonly totalCents: number;
  readonly meter: UsageMeter;
  readonly ledgerEntries: readonly CreditLedgerEntry[];
  readonly summary: CreditSummary;
}

export interface ReleaseHoldResult {
  readonly released: boolean;
  readonly holdId: string;
  readonly releasedCredits: number;
  readonly reason?: "not_found" | "already_released" | "already_settled";
}

export interface GrantTopUpInput {
  readonly userId: string;
  readonly credits: number;
  readonly idempotencyKey: string;
  readonly costMicroUsd?: number;
}

export interface GrantTopUpResult {
  readonly granted: boolean;
  readonly idempotentReplay: boolean;
  readonly creditsAdded: number;
  readonly summary: CreditSummary;
}

export interface ApplySubscriptionChangeInput {
  readonly userId: string;
  readonly tier: SubscriptionTier;
  readonly status: SubscriptionStatus;
  readonly stripeCustomerId?: string | null;
  readonly stripeSubscriptionId?: string | null;
  readonly seatCount?: number;
  readonly periodStart?: number;
  readonly periodEnd?: number;
  readonly cancelAtPeriodEnd?: boolean;
  readonly grantMonthlyCredits?: boolean;
  readonly idempotencyKey: string;
}

export interface ApplySubscriptionChangeResult {
  readonly subscription: SubscriptionRecord;
  readonly balance: CreditBalanceRecord;
  readonly summary: CreditSummary;
  readonly monthlyCreditsGranted: boolean;
}

export interface CreditMeteringOptions {
  readonly now?: () => number;
  readonly holdTtlMs?: number;
  readonly marginMultiplier?: number;
  readonly defaultDemoMode?: boolean;
}

export interface CreditMeteringEngine {
  ensureAccount(
    userId: string,
    options?: EnsureAccountOptions,
  ): { readonly subscription: SubscriptionRecord; readonly balance: CreditBalanceRecord };
  getSubscription(userId: string): SubscriptionRecord | null;
  isPaidEntitlementActive(userId: string, options?: { readonly isDemo?: boolean }): boolean;
  getCreditSummary(userId: string, options?: { readonly isDemo?: boolean }): CreditSummary;
  getBillingSummary(userId: string, options?: BillingSummaryOptions): BillingSummaryView;
  reserveHold(
    userId: string,
    workspaceId: string,
    lane: ModelLane,
    options?: ReserveHoldOptions,
  ): ReserveHoldResult;
  settleHold(holdId: string, usage: SettleHoldUsage): SettleHoldResult;
  releaseHold(holdId: string): ReleaseHoldResult;
  grantTopUpCredits(input: GrantTopUpInput): GrantTopUpResult;
  applySubscriptionChange(input: ApplySubscriptionChangeInput): ApplySubscriptionChangeResult;
  getMonthlySpendCap(userId: string): number | null;
  setMonthlySpendCap(
    userId: string,
    monthlyCapCents: number | null,
    options?: BillingSummaryOptions,
  ): BillingSummaryView;
  findUserIdByStripeIdentifiers(input: {
    readonly stripeCustomerId?: string | null;
    readonly stripeSubscriptionId?: string | null;
  }): string | null;
  linkStripeCustomer(userId: string, stripeCustomerId: string): void;
}

interface MeteringContext {
  readonly db: DbStore;
  readonly clock: () => number;
  readonly defaultHoldTtlMs: number;
  readonly defaultMarginMultiplier: number;
  readonly defaultDemoMode: boolean;
}

interface NewLedgerRow {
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

function mapSubscriptionRow(row: unknown): SubscriptionRecord {
  const parsed = SubscriptionRowSchema.parse(row);
  return {
    id: parsed.id,
    userId: parsed.user_id,
    tier: parsed.tier,
    status: parsed.status,
    stripeCustomerId: parsed.stripe_customer_id,
    stripeSubscriptionId: parsed.stripe_subscription_id,
    seatCount: parsed.seat_count,
    periodStart: parsed.period_start,
    periodEnd: parsed.period_end,
    cancelAtPeriodEnd: parsed.cancel_at_period_end === 1,
  };
}

function mapBalanceRow(row: unknown): CreditBalanceRecord {
  const parsed = CreditBalanceRowSchema.parse(row);
  return {
    userId: parsed.user_id,
    monthlyAllowance: parsed.monthly_allowance,
    monthlyUsed: parsed.monthly_used,
    topupRemaining: parsed.topup_remaining,
    resetAt: parsed.reset_at,
    updatedAt: parsed.updated_at,
  };
}

function mapHoldRow(row: unknown): CreditHoldRecord {
  const parsed = CreditHoldRowSchema.parse(row);
  return {
    id: parsed.id,
    userId: parsed.user_id,
    workspaceId: parsed.workspace_id,
    reservedCredits: parsed.reserved_credits,
    lane: parsed.lane,
    expiresAt: parsed.expires_at,
    settledAt: parsed.settled_at,
  };
}

function mapLedgerRow(row: unknown): CreditLedgerEntry {
  const parsed = CreditLedgerRowSchema.parse(row);
  return {
    id: parsed.id,
    userId: parsed.user_id,
    workspaceId: parsed.workspace_id,
    entryType: parsed.entry_type,
    creditsDelta: parsed.credits_delta,
    bucket: parsed.bucket,
    provider: parsed.provider,
    modelId: parsed.model_id,
    costMicroUsd: parsed.cost_microusd,
    idempotencyKey: parsed.idempotency_key,
    createdAt: parsed.created_at,
  };
}

function isUserDemoInDb(db: DbStore, userId: string): boolean {
  const row = db.get<{ readonly is_demo: number }>(
    `SELECT is_demo FROM users WHERE id = ?`,
    [userId],
  );
  return row?.is_demo === 1;
}

const PERIOD_GRANT_CLOCK_SKEW_MS = 5_000;

function hasConfirmedPeriodGrantInTx(
  db: DbStore,
  userId: string,
  periodStart: number,
): boolean {
  const minCreatedAt = Math.max(0, periodStart - PERIOD_GRANT_CLOCK_SKEW_MS);
  const row = db.get<{ readonly id: string }>(
    `SELECT id FROM credit_ledger
     WHERE user_id = ?
       AND entry_type = 'monthly_grant'
       AND credits_delta > 0
       AND idempotency_key LIKE 'stripe:%'
       AND created_at >= ?
     LIMIT 1`,
    [userId, minCreatedAt],
  );
  return Boolean(row);
}

export function hasConfirmedPaidEntitlement(
  db: DbStore,
  subscription: SubscriptionRecord | null,
  options: { readonly isDemo?: boolean } = {},
): boolean {
  if (!subscription) {
    return false;
  }
  const userIsDemo = options.isDemo ?? isUserDemoInDb(db, subscription.userId);
  if (userIsDemo) {
    return subscription.status === "active";
  }
  if (!isPaidSubscriptionTier(subscription.tier) || subscription.status !== "active") {
    return false;
  }
  return hasConfirmedPeriodGrantInTx(db, subscription.userId, subscription.periodStart);
}

export function isPaidEntitlementActive(
  db: DbStore,
  userId: string,
  options: { readonly isDemo?: boolean } = {},
): boolean {
  const subscription = selectSubscription(db, userId);
  return hasConfirmedPaidEntitlement(db, subscription, options);
}

function buildDeniedResult(input: {
  readonly reason: ReserveHoldDeniedReason;
  readonly message: string;
  readonly tier: SubscriptionTier;
  readonly requiredCredits: number;
  readonly availableCredits: number;
  readonly requiredLane?: ModelLane;
}): ReserveHoldDenied {
  const upgradeOptions = getUpgradeOptions(input.tier, input.requiredLane);
  const payload: QuotaExceededPayload = {
    code: "QUOTA_EXCEEDED",
    message: input.message,
    requiredCredits: input.requiredCredits,
    availableCredits: input.availableCredits,
    tier: input.tier,
    upgradeTiers: upgradeOptions.upgradeTiers,
    topUpPacks: upgradeOptions.topUpPacks,
  };
  return {
    ok: false,
    code: "QUOTA_EXCEEDED",
    reason: input.reason,
    message: input.message,
    tier: input.tier,
    requiredCredits: input.requiredCredits,
    availableCredits: input.availableCredits,
    upgradeOptions,
    payload,
  };
}

function insertLedgerRow(db: DbStore, entry: NewLedgerRow): CreditLedgerEntry | null {
  const id = `led_${randomUUID()}`;
  const result = db.run(
    `INSERT OR IGNORE INTO credit_ledger (
      id, user_id, workspace_id, entry_type, credits_delta, bucket,
      provider, model_id, cost_microusd, idempotency_key, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      entry.userId,
      entry.workspaceId,
      entry.entryType,
      entry.creditsDelta,
      entry.bucket,
      entry.provider,
      entry.modelId,
      entry.costMicroUsd,
      entry.idempotencyKey,
      entry.createdAt,
    ],
  );
  if (result.changes === 0) {
    return null;
  }
  return {
    id,
    userId: entry.userId,
    workspaceId: entry.workspaceId,
    entryType: entry.entryType,
    creditsDelta: entry.creditsDelta,
    bucket: entry.bucket,
    provider: entry.provider,
    modelId: entry.modelId,
    costMicroUsd: entry.costMicroUsd,
    idempotencyKey: entry.idempotencyKey,
    createdAt: entry.createdAt,
  };
}

function getActiveHoldsTotal(db: DbStore, userId: string, now: number): number {
  const row = db.get<{ readonly total: number | null }>(
    `SELECT COALESCE(SUM(reserved_credits), 0) AS total
     FROM credit_holds
     WHERE user_id = ? AND settled_at IS NULL AND expires_at > ?`,
    [userId, now],
  );
  return Number(row?.total ?? 0);
}

function getOtherActiveHoldsTotal(
  db: DbStore,
  userId: string,
  excludeHoldId: string,
  now: number,
): number {
  const row = db.get<{ readonly total: number | null }>(
    `SELECT COALESCE(SUM(reserved_credits), 0) AS total
     FROM credit_holds
     WHERE user_id = ? AND id != ? AND settled_at IS NULL AND expires_at > ?`,
    [userId, excludeHoldId, now],
  );
  return Number(row?.total ?? 0);
}

function getDailyFrontierBuildCount(db: DbStore, userId: string, now: number): number {
  const dayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const row = db.get<{ readonly count: number | null }>(
    `SELECT COUNT(*) AS count
     FROM credit_holds
     WHERE user_id = ?
       AND lane = 'frontier_code'
       AND reserved_credits > 0
       AND ((settled_at IS NULL AND expires_at > ?) OR (settled_at IS NOT NULL AND settled_at >= ?))`,
    [userId, now, dayStart],
  );
  return Number(row?.count ?? 0);
}

function ensureSpendCapsTable(db: DbStore): void {
  db.exec(
    `CREATE TABLE IF NOT EXISTS billing_spend_caps (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      monthly_cap_cents INTEGER,
      updated_at INTEGER NOT NULL
    )`,
  );
}

function getMonthlySpendCapInTx(db: DbStore, userId: string): number | null {
  const row = db.get<{ readonly monthly_cap_cents: number | null }>(
    `SELECT monthly_cap_cents FROM billing_spend_caps WHERE user_id = ?`,
    [userId],
  );
  if (!row || row.monthly_cap_cents === null || row.monthly_cap_cents === undefined) {
    return null;
  }
  return Number(row.monthly_cap_cents);
}

function getPeriodSpendCents(db: DbStore, userId: string, periodStart: number): number {
  const row = db.get<{ readonly total: number | null }>(
    `SELECT COALESCE(SUM(ABS(credits_delta)), 0) AS total
     FROM credit_ledger
     WHERE user_id = ? AND entry_type = 'usage_debit' AND created_at >= ?`,
    [userId, periodStart],
  );
  return Number(row?.total ?? 0);
}

function mapLedgerEntryToReceipt(entry: CreditLedgerEntry): BillingReceiptLine {
  if (entry.entryType === "usage_debit") {
    const totalCents = Math.abs(entry.creditsDelta);
    const isOwn =
      totalCents === 0 || (entry.provider !== null && entry.provider.toLowerCase().startsWith("byok"));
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
        ? convertMicroUsdToProviderCents(entry.costMicroUsd, "MeteredInference")
        : Math.max(1, Math.ceil((totalCents * 100) / (100 + MARKUP_PERCENT)));
    const line = calculateBillLine(rawProvider, "MeteredInference", totalCents);
    const providerCents = line.totalCents === totalCents ? line.providerCents : Math.min(rawProvider, totalCents);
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
  const label =
    entry.entryType === "monthly_grant"
      ? "Included monthly usage"
      : entry.entryType === "topup_purchase"
        ? "Prepaid wallet top-up"
        : entry.entryType === "refund"
          ? "Refund"
          : "Plan adjustment";
  return {
    id: entry.id,
    createdAt: entry.createdAt,
    entryType: entry.entryType,
    meter: "Building",
    label,
    modelId: entry.modelId,
    provider: entry.provider,
    bucket: entry.bucket,
    providerCents: 0,
    markupCents: 0,
    totalCents: entry.creditsDelta,
    creditsDelta: entry.creditsDelta,
  };
}

function getPeriodUsageTotals(
  db: DbStore,
  userId: string,
  periodStart: number,
): BillingUsageTotals {
  const rows = db.query<Record<string, unknown>>(
    `SELECT id, user_id, workspace_id, entry_type, credits_delta, bucket,
            provider, model_id, cost_microusd, idempotency_key, created_at
     FROM credit_ledger
     WHERE user_id = ? AND entry_type = 'usage_debit' AND created_at >= ?
     ORDER BY created_at DESC, rowid DESC`,
    [userId, periodStart],
  );
  let providerCents = 0;
  let markupCents = 0;
  let totalCents = 0;
  let ownInferenceTurns = 0;
  for (const row of rows) {
    const receipt = mapLedgerEntryToReceipt(mapLedgerRow(row));
    if (receipt.meter === "OwnInference") {
      ownInferenceTurns += 1;
    } else {
      providerCents += receipt.providerCents;
      markupCents += receipt.markupCents;
      totalCents += receipt.totalCents;
    }
  }
  return { providerCents, markupCents, totalCents, ownInferenceTurns };
}

function buildCreditSummary(
  ctx: MeteringContext,
  subscription: SubscriptionRecord,
  balance: CreditBalanceRecord,
  now: number,
  isDemo?: boolean,
): CreditSummary {
  const userIsDemo = isDemo ?? isUserDemoInDb(ctx.db, subscription.userId);
  const paidEntitlementActive = hasConfirmedPaidEntitlement(ctx.db, subscription, {
    isDemo: userIsDemo,
  });
  const effectiveMonthlyAllowance =
    !userIsDemo && subscription.tier === "free" ? 0 : balance.monthlyAllowance;
  const effectiveMonthlyUsed =
    !userIsDemo && subscription.tier === "free"
      ? 0
      : Math.min(balance.monthlyUsed, effectiveMonthlyAllowance);
  const monthlyRemaining = Math.max(0, effectiveMonthlyAllowance - effectiveMonthlyUsed);
  const topupRemaining = Math.max(0, balance.topupRemaining);
  const totalRemaining = monthlyRemaining + topupRemaining;
  const activeHoldsCredits = getActiveHoldsTotal(ctx.db, subscription.userId, now);
  const availableCredits = paidEntitlementActive
    ? Math.max(0, totalRemaining - activeHoldsCredits)
    : 0;
  const demoActive = userIsDemo || ctx.defaultDemoMode;
  const billingMode: BillingMode = demoActive ? "demo_sandbox" : "stripe_live";
  const monthlySpendCents = getPeriodSpendCents(ctx.db, subscription.userId, subscription.periodStart);
  const monthlySpendCapCents = getMonthlySpendCapInTx(ctx.db, subscription.userId);
  const capAlertLevel = calculateCapAlertLevel(monthlySpendCents, monthlySpendCapCents);
  return {
    tier: subscription.tier,
    status: subscription.status,
    monthlyAllowance: effectiveMonthlyAllowance,
    monthlyUsed: effectiveMonthlyUsed,
    monthlyRemaining,
    topupRemaining,
    totalRemaining,
    activeHoldsCredits,
    availableCredits,
    resetAt: balance.resetAt,
    billingMode,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    paidEntitlementActive,
    includedUsageCents: effectiveMonthlyAllowance,
    includedUsedCents: effectiveMonthlyUsed,
    includedRemainingCents: monthlyRemaining,
    walletBalanceCents: topupRemaining,
    availableBalanceCents: availableCredits,
    monthlySpendCents,
    monthlySpendCapCents,
    capAlertLevel,
    markupPercent: MARKUP_PERCENT,
  };
}

function selectSubscription(db: DbStore, userId: string): SubscriptionRecord | null {
  const row = db.get<Record<string, unknown>>(
    `SELECT id, user_id, tier, status, stripe_customer_id, stripe_subscription_id,
            seat_count, period_start, period_end, cancel_at_period_end
     FROM subscriptions WHERE user_id = ?`,
    [userId],
  );
  return row ? mapSubscriptionRow(row) : null;
}

function selectBalance(db: DbStore, userId: string): CreditBalanceRecord | null {
  const row = db.get<Record<string, unknown>>(
    `SELECT user_id, monthly_allowance, monthly_used, topup_remaining, reset_at, updated_at
     FROM credit_balances WHERE user_id = ?`,
    [userId],
  );
  return row ? mapBalanceRow(row) : null;
}

function ensureAccountInTx(
  ctx: MeteringContext,
  userId: string,
  accountOptions: EnsureAccountOptions = {},
): { readonly subscription: SubscriptionRecord; readonly balance: CreditBalanceRecord } {
  const now = ctx.clock();
  let subscription = selectSubscription(ctx.db, userId);
  if (!subscription) {
    const tier = accountOptions.tier ?? "free";
    const subId = `sub_${randomUUID()}`;
    const periodEnd = now + BILLING_PERIOD_MS;
    ctx.db.run(
      `INSERT INTO subscriptions (
        id, user_id, tier, status, stripe_customer_id, stripe_subscription_id,
        seat_count, period_start, period_end, cancel_at_period_end
      ) VALUES (?, ?, ?, 'active', NULL, NULL, 1, ?, ?, 0)`,
      [subId, userId, tier, now, periodEnd],
    );
    subscription = {
      id: subId,
      userId,
      tier,
      status: "active",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      seatCount: 1,
      periodStart: now,
      periodEnd,
      cancelAtPeriodEnd: false,
    };
  }

  let balance = selectBalance(ctx.db, userId);
  if (!balance) {
    const userIsDemo = isUserDemoInDb(ctx.db, userId);
    const allowance =
      subscription.tier === "free"
        ? userIsDemo
          ? DEMO_SANDBOX_FREE_CREDITS
          : 0
        : userIsDemo
          ? getTierDefinition(subscription.tier).monthlyCredits
          : 0;
    ctx.db.run(
      `INSERT INTO credit_balances (
        user_id, monthly_allowance, monthly_used, topup_remaining, reset_at, updated_at
      ) VALUES (?, ?, 0, 0, ?, ?)`,
      [userId, allowance, subscription.periodEnd, now],
    );
    if (allowance > 0) {
      insertLedgerRow(ctx.db, {
        userId,
        workspaceId: null,
        entryType: "monthly_grant",
        creditsDelta: allowance,
        bucket: "monthly",
        provider: null,
        modelId: null,
        costMicroUsd: 0,
        idempotencyKey: `grant:initial:${userId}:${String(subscription.periodStart)}`,
        createdAt: now,
      });
    }
    balance = {
      userId,
      monthlyAllowance: allowance,
      monthlyUsed: 0,
      topupRemaining: 0,
      resetAt: subscription.periodEnd,
      updatedAt: now,
    };
  }

  return { subscription, balance };
}

function getRecentLedger(db: DbStore, userId: string, limit: number): readonly CreditLedgerEntry[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = db.query<Record<string, unknown>>(
    `SELECT id, user_id, workspace_id, entry_type, credits_delta, bucket,
            provider, model_id, cost_microusd, idempotency_key, created_at
     FROM credit_ledger
     WHERE user_id = ?
     ORDER BY created_at DESC, rowid DESC
     LIMIT ?`,
    [userId, safeLimit],
  );
  return rows.map((row) => mapLedgerRow(row));
}

function reserveHoldInTx(
  ctx: MeteringContext,
  userId: string,
  workspaceId: string,
  lane: ModelLane,
  holdOptions: ReserveHoldOptions,
): ReserveHoldResult {
  const now = ctx.clock();
  const { subscription, balance } = ensureAccountInTx(ctx, userId);
  const meter: UsageMeter = holdOptions.meter ?? "MeteredInference";
  const isOwnInference = meter === "OwnInference";
  if (
    !isOwnInference &&
    holdOptions.reservedCredits !== undefined &&
    (!Number.isFinite(holdOptions.reservedCredits) || holdOptions.reservedCredits <= 0)
  ) {
    throw new RangeError("Reserved credits must be a positive finite number.");
  }
  const userIsDemo = holdOptions.isDemo ?? isUserDemoInDb(ctx.db, userId);
  const paidEntitlementActive = hasConfirmedPaidEntitlement(ctx.db, subscription, {
    isDemo: userIsDemo,
  });
  const freeOwnInferenceAllowed =
    holdOptions.allowFreeOwnInference === true &&
    isOwnInference &&
    subscription.tier === "free" &&
    (subscription.status === "active" || subscription.status === "canceled");
  if (!paidEntitlementActive && !freeOwnInferenceAllowed) {
    throw new BillingError(
      "PAID_PLAN_REQUIRED",
      "An active paid Pro or Scale subscription with confirmed payment is required.",
      402,
    );
  }
  const summary = buildCreditSummary(ctx, subscription, balance, now, userIsDemo);
  const requiredCredits = isOwnInference
    ? 0
    : Math.max(1, Math.ceil(holdOptions.reservedCredits ?? getLaneReservationFloor(lane)));

  if (!isLaneAllowedForTier(subscription.tier, lane)) {
    return buildDeniedResult({
      reason: "LANE_NOT_ALLOWED",
      message: `The ${lane} model lane requires a higher subscription plan.`,
      tier: subscription.tier,
      requiredCredits,
      availableCredits: summary.availableCredits,
      requiredLane: lane,
    });
  }

  if (!isOwnInference) {
    const tierDef = getTierDefinition(subscription.tier);
    if (
      !holdOptions.skipDailyCap &&
      tierDef.dailyFrontierBuildCap !== null &&
      lane === "frontier_code"
    ) {
      const dailyCount = getDailyFrontierBuildCount(ctx.db, userId, now);
      if (dailyCount >= tierDef.dailyFrontierBuildCap) {
        return buildDeniedResult({
          reason: "DAILY_FRONTIER_CAP_REACHED",
          message: `Free tier is limited to ${String(tierDef.dailyFrontierBuildCap)} frontier builds per day. Upgrade to Pro for unlimited frontier builds.`,
          tier: subscription.tier,
          requiredCredits,
          availableCredits: summary.availableCredits,
          requiredLane: lane,
        });
      }
    }

    const monthlySpendCapCents = summary.monthlySpendCapCents ?? null;
    if (monthlySpendCapCents !== null) {
      const monthlySpendCents = summary.monthlySpendCents ?? 0;
      const capRemaining = Math.max(0, monthlySpendCapCents - monthlySpendCents - summary.activeHoldsCredits);
      if (monthlySpendCents >= monthlySpendCapCents || capRemaining < requiredCredits) {
        return buildDeniedResult({
          reason: "SPEND_CAP_REACHED",
          message: `Hard monthly spend cap (${formatUsdCents(monthlySpendCapCents)}) reached. Raise your spend cap in Billing to continue.`,
          tier: subscription.tier,
          requiredCredits,
          availableCredits: capRemaining,
          requiredLane: lane,
        });
      }
    }

    if (summary.availableCredits < requiredCredits) {
      return buildDeniedResult({
        reason: "INSUFFICIENT_CREDITS",
        message: `Insufficient usage balance: ${formatUsdCents(requiredCredits)} required, ${formatUsdCents(summary.availableCredits)} available.`,
        tier: subscription.tier,
        requiredCredits,
        availableCredits: summary.availableCredits,
        requiredLane: lane,
      });
    }
  }

  const rawTtl = holdOptions.ttlMs ?? ctx.defaultHoldTtlMs;
  const ttlMs = Number.isFinite(rawTtl) ? Math.max(1_000, Math.floor(rawTtl)) : ctx.defaultHoldTtlMs;
  const holdId = `hold_${randomUUID()}`;
  const expiresAt = now + ttlMs;
  ctx.db.run(
    `INSERT INTO credit_holds (
      id, user_id, workspace_id, reserved_credits, lane, expires_at, settled_at
    ) VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    [holdId, userId, workspaceId, requiredCredits, lane, expiresAt],
  );

  return {
    ok: true,
    holdId,
    reservedCredits: requiredCredits,
    expiresAt,
    availableCreditsAfterHold: summary.availableCredits - requiredCredits,
  };
}

function buildAlreadySettledResult(
  ctx: MeteringContext,
  hold: CreditHoldRecord,
  baseKey: string,
  now: number,
): SettleHoldResult {
  const { subscription, balance } = ensureAccountInTx(ctx, hold.userId);
  const summary = buildCreditSummary(ctx, subscription, balance, now);
  const existingRows = ctx.db.query<Record<string, unknown>>(
    `SELECT id, user_id, workspace_id, entry_type, credits_delta, bucket,
            provider, model_id, cost_microusd, idempotency_key, created_at
     FROM credit_ledger
     WHERE user_id = ? AND idempotency_key IN (?, ?, ?, ?, ?, ?)
     ORDER BY created_at ASC, rowid ASC`,
    [
      hold.userId,
      baseKey,
      `${baseKey}:monthly`,
      `${baseKey}:topup`,
      `settle:${hold.id}`,
      `settle:${hold.id}:monthly`,
      `settle:${hold.id}:topup`,
    ],
  );
  const existingEntries = existingRows.map((row) => mapLedgerRow(row));
  if (hold.reservedCredits === 0 && existingEntries.length === 0) {
    return {
      settled: false,
      alreadyReleased: true,
      idempotentReplay: true,
      holdId: hold.id,
      creditsCharged: 0,
      requestedCredits: 0,
      monthlyDebited: 0,
      topupDebited: 0,
      uncollectedCredits: 0,
      providerCents: 0,
      markupCents: 0,
      totalCents: 0,
      meter: "MeteredInference",
      ledgerEntries: [],
      summary,
    };
  }
  const receipts = existingEntries.map((entry) => mapLedgerEntryToReceipt(entry));
  const monthlyDebited = existingEntries
    .filter((entry) => entry.bucket === "monthly")
    .reduce((sum, entry) => sum + Math.abs(entry.creditsDelta), 0);
  const topupDebited = existingEntries
    .filter((entry) => entry.bucket === "topup")
    .reduce((sum, entry) => sum + Math.abs(entry.creditsDelta), 0);
  const creditsCharged = monthlyDebited + topupDebited;
  const providerCents = receipts.reduce((sum, receipt) => sum + receipt.providerCents, 0);
  const markupCents = receipts.reduce((sum, receipt) => sum + receipt.markupCents, 0);
  const meter: UsageMeter = receipts[0]?.meter ?? "MeteredInference";
  return {
    settled: true,
    alreadyReleased: false,
    idempotentReplay: true,
    holdId: hold.id,
    creditsCharged,
    requestedCredits: creditsCharged,
    monthlyDebited,
    topupDebited,
    uncollectedCredits: 0,
    providerCents,
    markupCents,
    totalCents: creditsCharged,
    meter,
    ledgerEntries: existingEntries,
    summary,
  };
}

function appendSettlementLedgerEntries(input: {
  readonly db: DbStore;
  readonly hold: CreditHoldRecord;
  readonly monthlyDebited: number;
  readonly topupDebited: number;
  readonly safeMicroUsd: number;
  readonly provider: string | null;
  readonly modelId: string | null;
  readonly baseKey: string;
  readonly now: number;
}): readonly CreditLedgerEntry[] {
  const { db, hold, monthlyDebited, topupDebited, safeMicroUsd, provider, modelId, baseKey, now } =
    input;
  const totalDebited = monthlyDebited + topupDebited;
  const entries: CreditLedgerEntry[] = [];

  if (monthlyDebited > 0 && topupDebited > 0) {
    const monthlyCostMicroUsd = Math.round((safeMicroUsd * monthlyDebited) / totalDebited);
    const topupCostMicroUsd = Math.max(0, safeMicroUsd - monthlyCostMicroUsd);
    const monthlyEntry = insertLedgerRow(db, {
      userId: hold.userId,
      workspaceId: hold.workspaceId,
      entryType: "usage_debit",
      creditsDelta: -monthlyDebited,
      bucket: "monthly",
      provider,
      modelId,
      costMicroUsd: monthlyCostMicroUsd,
      idempotencyKey: `${baseKey}:monthly`,
      createdAt: now,
    });
    if (monthlyEntry) {
      entries.push(monthlyEntry);
    }
    const topupEntry = insertLedgerRow(db, {
      userId: hold.userId,
      workspaceId: hold.workspaceId,
      entryType: "usage_debit",
      creditsDelta: -topupDebited,
      bucket: "topup",
      provider,
      modelId,
      costMicroUsd: topupCostMicroUsd,
      idempotencyKey: `${baseKey}:topup`,
      createdAt: now,
    });
    if (topupEntry) {
      entries.push(topupEntry);
    }
    return entries;
  }

  if (monthlyDebited > 0 || topupDebited > 0) {
    const bucket: CreditBucket = monthlyDebited > 0 ? "monthly" : "topup";
    const debitAmount = monthlyDebited > 0 ? monthlyDebited : topupDebited;
    const entry = insertLedgerRow(db, {
      userId: hold.userId,
      workspaceId: hold.workspaceId,
      entryType: "usage_debit",
      creditsDelta: -debitAmount,
      bucket,
      provider,
      modelId,
      costMicroUsd: safeMicroUsd,
      idempotencyKey: baseKey,
      createdAt: now,
    });
    if (entry) {
      entries.push(entry);
    }
  }
  return entries;
}

function settleHoldInTx(
  ctx: MeteringContext,
  holdId: string,
  usage: SettleHoldUsage,
): SettleHoldResult {
  const now = ctx.clock();
  const holdRow = ctx.db.get<Record<string, unknown>>(
    `SELECT id, user_id, workspace_id, reserved_credits, lane, expires_at, settled_at
     FROM credit_holds WHERE id = ?`,
    [holdId],
  );
  if (!holdRow) {
    throw new BillingError("HOLD_NOT_FOUND", `Credit hold ${holdId} was not found.`, 404);
  }
  const hold = mapHoldRow(holdRow);
  const baseKey = usage.idempotencyKey ?? `settle:${hold.id}`;
  if (hold.settledAt !== null) {
    return buildAlreadySettledResult(ctx, hold, baseKey, now);
  }

  const { subscription, balance } = ensureAccountInTx(ctx, hold.userId);
  const meter: UsageMeter = usage.meter ?? "MeteredInference";

  if (meter === "OwnInference") {
    ctx.db.run(`UPDATE credit_holds SET settled_at = ? WHERE id = ? AND settled_at IS NULL`, [
      now,
      hold.id,
    ]);
    const ownProvider = usage.provider
      ? usage.provider.toLowerCase().startsWith("byok")
        ? usage.provider
        : `byok:${usage.provider}`
      : "byok";
    const ownEntry = insertLedgerRow(ctx.db, {
      userId: hold.userId,
      workspaceId: hold.workspaceId,
      entryType: "usage_debit",
      creditsDelta: 0,
      bucket: "monthly",
      provider: ownProvider,
      modelId: usage.modelId ?? usage.model ?? null,
      costMicroUsd: 0,
      idempotencyKey: baseKey,
      createdAt: now,
    });
    return {
      settled: true,
      alreadyReleased: false,
      idempotentReplay: false,
      holdId: hold.id,
      creditsCharged: 0,
      requestedCredits: 0,
      monthlyDebited: 0,
      topupDebited: 0,
      uncollectedCredits: 0,
      providerCents: 0,
      markupCents: 0,
      totalCents: 0,
      meter: "OwnInference",
      ledgerEntries: ownEntry ? [ownEntry] : [],
      summary: buildCreditSummary(ctx, subscription, balance, now),
    };
  }

  const marginMultiplier = usage.marginMultiplier ?? ctx.defaultMarginMultiplier;
  const requestedCredits = calculateSettledCredits(usage.exactCostMicroUsd, marginMultiplier, meter);
  const userIsDemo = isUserDemoInDb(ctx.db, hold.userId);
  const effectiveMonthlyAllowance =
    !userIsDemo && subscription.tier === "free" ? 0 : balance.monthlyAllowance;
  const monthlyRemaining = Math.max(0, effectiveMonthlyAllowance - balance.monthlyUsed);
  const topupRemaining = Math.max(0, balance.topupRemaining);
  const otherActiveHolds = getOtherActiveHoldsTotal(ctx.db, hold.userId, hold.id, now);
  const walletCapacity = Math.max(0, monthlyRemaining + topupRemaining - otherActiveHolds);
  const monthlySpendCapCents = getMonthlySpendCapInTx(ctx.db, hold.userId);
  const periodSpendCents =
    monthlySpendCapCents !== null
      ? getPeriodSpendCents(ctx.db, hold.userId, subscription.periodStart)
      : 0;
  const capCapacity =
    monthlySpendCapCents !== null
      ? Math.max(0, monthlySpendCapCents - periodSpendCents - otherActiveHolds)
      : walletCapacity;
  const effectiveCapacity = Math.min(walletCapacity, capCapacity);

  if (usage.strictCapacity && requestedCredits > effectiveCapacity) {
    return {
      settled: false,
      alreadyReleased: false,
      idempotentReplay: false,
      holdId: hold.id,
      creditsCharged: 0,
      requestedCredits,
      monthlyDebited: 0,
      topupDebited: 0,
      uncollectedCredits: requestedCredits,
      providerCents: 0,
      markupCents: 0,
      totalCents: 0,
      meter,
      ledgerEntries: [],
      summary: buildCreditSummary(ctx, subscription, balance, now),
    };
  }

  const rawProviderCents =
    usage.exactCostMicroUsd > 0 ? convertMicroUsdToProviderCents(usage.exactCostMicroUsd, meter) : 1;
  const usesDefaultMarkup = Math.abs(marginMultiplier - DEFAULT_MARGIN_MULTIPLIER) < 1e-9;
  const line = usesDefaultMarkup
    ? calculateBillLine(rawProviderCents, meter, effectiveCapacity)
    : (() => {
        const taken = Math.min(requestedCredits, effectiveCapacity);
        const toProvider = Math.min(rawProviderCents, taken);
        return { providerCents: toProvider, markupCents: taken - toProvider, totalCents: taken };
      })();

  const creditsCharged = line.totalCents;
  const monthlyDebited = Math.min(creditsCharged, monthlyRemaining);
  const topupDebited = creditsCharged - monthlyDebited;
  const uncollectedCredits = Math.max(0, requestedCredits - creditsCharged);

  const nextMonthlyUsed = balance.monthlyUsed + monthlyDebited;
  const nextTopupRemaining = balance.topupRemaining - topupDebited;

  ctx.db.run(
    `UPDATE credit_balances
     SET monthly_used = ?, topup_remaining = ?, updated_at = ?
     WHERE user_id = ?`,
    [nextMonthlyUsed, nextTopupRemaining, now, hold.userId],
  );
  ctx.db.run(`UPDATE credit_holds SET settled_at = ? WHERE id = ? AND settled_at IS NULL`, [
    now,
    hold.id,
  ]);

  const ledgerEntries = appendSettlementLedgerEntries({
    db: ctx.db,
    hold,
    monthlyDebited,
    topupDebited,
    safeMicroUsd: Math.max(0, Math.round(usage.exactCostMicroUsd)),
    provider: usage.provider ?? null,
    modelId: usage.modelId ?? usage.model ?? null,
    baseKey,
    now,
  });

  const updatedBalance: CreditBalanceRecord = {
    ...balance,
    monthlyUsed: nextMonthlyUsed,
    topupRemaining: nextTopupRemaining,
    updatedAt: now,
  };
  return {
    settled: true,
    alreadyReleased: false,
    idempotentReplay: false,
    holdId: hold.id,
    creditsCharged,
    requestedCredits,
    monthlyDebited,
    topupDebited,
    uncollectedCredits,
    providerCents: line.providerCents,
    markupCents: line.markupCents,
    totalCents: line.totalCents,
    meter,
    ledgerEntries,
    summary: buildCreditSummary(ctx, subscription, updatedBalance, now),
  };
}

function releaseHoldInTx(ctx: MeteringContext, holdId: string): ReleaseHoldResult {
  const now = ctx.clock();
  const holdRow = ctx.db.get<Record<string, unknown>>(
    `SELECT id, user_id, workspace_id, reserved_credits, lane, expires_at, settled_at
     FROM credit_holds WHERE id = ?`,
    [holdId],
  );
  if (!holdRow) {
    return { released: false, holdId, releasedCredits: 0, reason: "not_found" };
  }
  const hold = mapHoldRow(holdRow);
  if (hold.settledAt !== null) {
    if (hold.reservedCredits === 0) {
      const settledLedger = ctx.db.get<{ readonly id: string }>(
        `SELECT id FROM credit_ledger
         WHERE user_id = ? AND workspace_id = ? AND entry_type = 'usage_debit' AND created_at = ?
         LIMIT 1`,
        [hold.userId, hold.workspaceId, hold.settledAt],
      );
      return {
        released: false,
        holdId: hold.id,
        releasedCredits: 0,
        reason: settledLedger ? "already_settled" : "already_released",
      };
    }
    return {
      released: false,
      holdId: hold.id,
      releasedCredits: 0,
      reason: "already_settled",
    };
  }
  ctx.db.run(
    `UPDATE credit_holds
     SET reserved_credits = 0, settled_at = ?
     WHERE id = ? AND settled_at IS NULL`,
    [now, hold.id],
  );
  return { released: true, holdId: hold.id, releasedCredits: hold.reservedCredits };
}

function grantTopUpInTx(ctx: MeteringContext, input: GrantTopUpInput): GrantTopUpResult {
  if (!Number.isFinite(input.credits) || input.credits < 0) {
    throw new RangeError("Top-up credits must be a non-negative finite number.");
  }
  const now = ctx.clock();
  const creditsToAdd = Math.floor(input.credits);
  const { subscription, balance } = ensureAccountInTx(ctx, input.userId);
  if (creditsToAdd === 0) {
    return {
      granted: false,
      idempotentReplay: false,
      creditsAdded: 0,
      summary: buildCreditSummary(ctx, subscription, balance, now),
    };
  }
  const inserted = insertLedgerRow(ctx.db, {
    userId: input.userId,
    workspaceId: null,
    entryType: "topup_purchase",
    creditsDelta: creditsToAdd,
    bucket: "topup",
    provider: null,
    modelId: null,
    costMicroUsd: Math.max(0, Math.round(input.costMicroUsd ?? 0)),
    idempotencyKey: input.idempotencyKey,
    createdAt: now,
  });
  if (!inserted) {
    return {
      granted: false,
      idempotentReplay: true,
      creditsAdded: 0,
      summary: buildCreditSummary(ctx, subscription, balance, now),
    };
  }
  const nextTopup = balance.topupRemaining + creditsToAdd;
  ctx.db.run(
    `UPDATE credit_balances SET topup_remaining = ?, updated_at = ? WHERE user_id = ?`,
    [nextTopup, now, input.userId],
  );
  const updatedBalance: CreditBalanceRecord = {
    ...balance,
    topupRemaining: nextTopup,
    updatedAt: now,
  };
  return {
    granted: true,
    idempotentReplay: false,
    creditsAdded: creditsToAdd,
    summary: buildCreditSummary(ctx, subscription, updatedBalance, now),
  };
}

function applySubscriptionChangeInTx(
  ctx: MeteringContext,
  input: ApplySubscriptionChangeInput,
): ApplySubscriptionChangeResult {
  const now = ctx.clock();
  const { subscription: currentSub, balance: currentBalance } = ensureAccountInTx(
    ctx,
    input.userId,
  );
  const tierDef = getTierDefinition(input.tier);
  const nextCustomerId =
    input.stripeCustomerId === undefined ? currentSub.stripeCustomerId : input.stripeCustomerId;
  const nextStripeSubId =
    input.stripeSubscriptionId === undefined
      ? currentSub.stripeSubscriptionId
      : input.stripeSubscriptionId;
  const nextSeatCount = Math.max(1, Math.floor(input.seatCount ?? currentSub.seatCount));
  const nextPeriodStart = input.periodStart ?? now;
  const nextPeriodEnd = input.periodEnd ?? nextPeriodStart + BILLING_PERIOD_MS;
  const nextCancelAtPeriodEnd = input.cancelAtPeriodEnd ?? currentSub.cancelAtPeriodEnd;

  ctx.db.run(
    `UPDATE subscriptions
     SET tier = ?, status = ?, stripe_customer_id = ?, stripe_subscription_id = ?,
         seat_count = ?, period_start = ?, period_end = ?, cancel_at_period_end = ?
     WHERE user_id = ?`,
    [
      input.tier,
      input.status,
      nextCustomerId,
      nextStripeSubId,
      nextSeatCount,
      nextPeriodStart,
      nextPeriodEnd,
      nextCancelAtPeriodEnd ? 1 : 0,
      input.userId,
    ],
  );

  const userIsDemo = isUserDemoInDb(ctx.db, input.userId);
  const baseMonthlyAllowance =
    !userIsDemo && currentSub.tier === "free" ? 0 : currentBalance.monthlyAllowance;
  let nextMonthlyAllowance = baseMonthlyAllowance;
  let nextMonthlyUsed = Math.min(currentBalance.monthlyUsed, nextMonthlyAllowance);
  let monthlyCreditsGranted = false;

  if (input.grantMonthlyCredits) {
    const targetAllowance = tierDef.monthlyCredits;
    const ledgerRow = insertLedgerRow(ctx.db, {
      userId: input.userId,
      workspaceId: null,
      entryType: "monthly_grant",
      creditsDelta: targetAllowance,
      bucket: "monthly",
      provider: null,
      modelId: null,
      costMicroUsd: 0,
      idempotencyKey: input.idempotencyKey,
      createdAt: Math.max(now, nextPeriodStart),
    });
    if (ledgerRow) {
      nextMonthlyAllowance = targetAllowance;
      nextMonthlyUsed = 0;
      monthlyCreditsGranted = true;
    }
  } else if (tierDef.monthlyCredits < baseMonthlyAllowance) {
    nextMonthlyAllowance = tierDef.monthlyCredits;
    nextMonthlyUsed = Math.min(currentBalance.monthlyUsed, nextMonthlyAllowance);
  }

  ctx.db.run(
    `UPDATE credit_balances
     SET monthly_allowance = ?, monthly_used = ?, reset_at = ?, updated_at = ?
     WHERE user_id = ?`,
    [nextMonthlyAllowance, nextMonthlyUsed, nextPeriodEnd, now, input.userId],
  );

  const updatedSubscription: SubscriptionRecord = {
    ...currentSub,
    tier: input.tier,
    status: input.status,
    stripeCustomerId: nextCustomerId,
    stripeSubscriptionId: nextStripeSubId,
    seatCount: nextSeatCount,
    periodStart: nextPeriodStart,
    periodEnd: nextPeriodEnd,
    cancelAtPeriodEnd: nextCancelAtPeriodEnd,
  };
  const updatedBalance: CreditBalanceRecord = {
    ...currentBalance,
    monthlyAllowance: nextMonthlyAllowance,
    monthlyUsed: nextMonthlyUsed,
    resetAt: nextPeriodEnd,
    updatedAt: now,
  };
  return {
    subscription: updatedSubscription,
    balance: updatedBalance,
    summary: buildCreditSummary(ctx, updatedSubscription, updatedBalance, now),
    monthlyCreditsGranted,
  };
}

export function createCreditMeteringEngine(
  db: DbStore,
  options: CreditMeteringOptions = {},
): CreditMeteringEngine {
  ensureSpendCapsTable(db);
  const ctx: MeteringContext = {
    db,
    clock: options.now ?? (() => Date.now()),
    defaultHoldTtlMs: options.holdTtlMs ?? DEFAULT_HOLD_TTL_MS,
    defaultMarginMultiplier: options.marginMultiplier ?? DEFAULT_MARGIN_MULTIPLIER,
    defaultDemoMode: options.defaultDemoMode ?? false,
  };

  const buildBillingSummaryViewInTx = (
    userId: string,
    summaryOptions: BillingSummaryOptions = {},
  ): BillingSummaryView => {
    const { subscription, balance } = ensureAccountInTx(ctx, userId);
    const summary = buildCreditSummary(
      ctx,
      subscription,
      balance,
      ctx.clock(),
      summaryOptions.isDemo,
    );
    const ledger = getRecentLedger(db, userId, summaryOptions.ledgerLimit ?? 25);
    const receipts = ledger.map((entry) => mapLedgerEntryToReceipt(entry));
    const usageTotals = getPeriodUsageTotals(db, userId, subscription.periodStart);
    return {
      summary,
      subscription,
      ledger,
      receipts,
      usageTotals,
      plans: listTierDefinitions(),
      topUpPacks: listTopUpPacks(),
      tier: summary.tier,
      status: summary.status,
      monthlyRemaining: summary.monthlyRemaining,
      topupRemaining: summary.topupRemaining,
      totalAvailable: summary.availableCredits,
      reservedCredits: summary.activeHoldsCredits,
      resetAt: summary.resetAt,
      demoMode: summary.billingMode === "demo_sandbox",
    };
  };

  return {
    ensureAccount(userId, accountOptions) {
      return db.transaction(() => ensureAccountInTx(ctx, userId, accountOptions));
    },
    getSubscription(userId) {
      return selectSubscription(db, userId);
    },
    isPaidEntitlementActive(userId, entitlementOptions) {
      return isPaidEntitlementActive(db, userId, entitlementOptions);
    },
    getCreditSummary(userId, summaryOptions) {
      return db.transaction(() => {
        const { subscription, balance } = ensureAccountInTx(ctx, userId);
        return buildCreditSummary(ctx, subscription, balance, ctx.clock(), summaryOptions?.isDemo);
      });
    },
    getBillingSummary(userId, summaryOptions = {}) {
      return db.transaction(() => buildBillingSummaryViewInTx(userId, summaryOptions));
    },
    getMonthlySpendCap(userId) {
      return getMonthlySpendCapInTx(db, userId);
    },
    setMonthlySpendCap(userId, monthlyCapCents, summaryOptions = {}) {
      if (
        monthlyCapCents !== null &&
        (!Number.isFinite(monthlyCapCents) || monthlyCapCents < 0)
      ) {
        throw new RangeError("Monthly spend cap must be a non-negative finite number or null.");
      }
      return db.transaction(() => {
        ensureAccountInTx(ctx, userId);
        const now = ctx.clock();
        const normalized = monthlyCapCents === null ? null : Math.floor(monthlyCapCents);
        db.run(
          `INSERT INTO billing_spend_caps (user_id, monthly_cap_cents, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET monthly_cap_cents = excluded.monthly_cap_cents, updated_at = excluded.updated_at`,
          [userId, normalized, now],
        );
        return buildBillingSummaryViewInTx(userId, summaryOptions);
      });
    },
    reserveHold(userId, workspaceId, lane, holdOptions = {}) {
      return db.transaction(() => reserveHoldInTx(ctx, userId, workspaceId, lane, holdOptions));
    },
    settleHold(holdId, usage) {
      return db.transaction(() => settleHoldInTx(ctx, holdId, usage));
    },
    releaseHold(holdId) {
      return db.transaction(() => releaseHoldInTx(ctx, holdId));
    },
    grantTopUpCredits(input) {
      return db.transaction(() => grantTopUpInTx(ctx, input));
    },
    applySubscriptionChange(input) {
      return db.transaction(() => applySubscriptionChangeInTx(ctx, input));
    },
    findUserIdByStripeIdentifiers(input) {
      if (input.stripeSubscriptionId) {
        const bySub = db.get<{ readonly user_id: string }>(
          `SELECT user_id FROM subscriptions WHERE stripe_subscription_id = ?`,
          [input.stripeSubscriptionId],
        );
        if (bySub) {
          return bySub.user_id;
        }
      }
      if (input.stripeCustomerId) {
        const byCustomer = db.get<{ readonly user_id: string }>(
          `SELECT user_id FROM subscriptions WHERE stripe_customer_id = ?`,
          [input.stripeCustomerId],
        );
        if (byCustomer) {
          return byCustomer.user_id;
        }
      }
      return null;
    },
    linkStripeCustomer(userId, stripeCustomerId) {
      db.transaction(() => {
        ensureAccountInTx(ctx, userId);
        db.run(`UPDATE subscriptions SET stripe_customer_id = ? WHERE user_id = ?`, [
          stripeCustomerId,
          userId,
        ]);
      });
    },
  };
}
