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
  CREDIT_MICRO_USD_UNIT,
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
import {
  assertProjectSpendAllowance,
  computeProjectSpendSummary,
  ensureCostSafetySchema,
  findUserIdByDisputeOrCharge,
  findUserIdByPaymentRef,
  getAlreadyRefundedCentsForCharge,
  hasActiveFreezingDispute,
  insertProjectSpendEntry,
  listAuditEvents,
  readProjectSpendLimits,
  recordAuditEvent,
  recordBillingPaymentRef,
  recordDisputeOpenOrLost,
  recordDisputeWonOrReinstated,
  writeProjectSpendLimits,
  type BillingAuditEvent,
  type BillingPaymentRefType,
  type ProjectSpendLimits,
  type ProjectSpendSummary,
} from "./cost-safety.ts";
import {
  STALE_DISPATCHED_HOLD_MS,
  type HoldPhase,
  type StripeFundingBasis,
} from "./eliza-metering-contract.ts";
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
  dispute_frozen: z.number().optional(),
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
  dispatched_at: z.number().nullable().optional(),
  settled_at: z.number().nullable(),
  unresolved_exposure_cents: z.number().optional(),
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
  readonly requiredCredits?: number;
  readonly ttlMs?: number;
  readonly skipDailyCap?: boolean;
  readonly meter?: UsageMeter;
  readonly isDemo?: boolean;
  readonly allowFreeOwnInference?: boolean;
}

export interface MarkHoldDispatchedResult {
  readonly marked: boolean;
  readonly holdId: string;
  readonly phase: HoldPhase;
  readonly dispatchedAt: number | null;
}

export interface ReconcileStaleHoldsResult {
  readonly releasedCount: number;
  readonly releasedCredits: number;
  readonly settledCount: number;
  readonly settledCredits: number;
}

export interface ReconcileUnresolvedHoldOptions {
  readonly marginMultiplier?: number;
  readonly provider?: string | null;
  readonly modelId?: string | null;
}

export interface ReconcileUnresolvedHoldResult {
  readonly reconciled: boolean;
  readonly idempotentReplay: boolean;
  readonly holdId: string;
  readonly previousUnresolvedExposureCents: number;
  readonly releasedExposureCents: number;
  readonly additionalCreditsCharged: number;
  readonly uncollectedCredits: number;
  readonly providerOverrunDetected: boolean;
  readonly summary: CreditSummary;
  readonly projectSpend: ProjectSpendSummary;
}

export interface ReconcileOpeningBalanceInput {
  readonly reconciliationId: string;
  readonly verifiedNetStripeProceedsCents: number;
  readonly existingProviderSpendCents?: number;
  readonly operatorNote?: string | null;
}

export interface ReconcileOpeningBalanceResult {
  readonly applied: boolean;
  readonly idempotentReplay: boolean;
  readonly reconciliationId: string;
  readonly verifiedNetStripeProceedsCents: number;
  readonly existingProviderSpendCents: number;
  readonly projectSpend: ProjectSpendSummary;
}

export interface ApplyRefundClawbackInput {
  readonly userId: string;
  readonly chargeId: string;
  readonly cumulativeRefundedCents: number;
  readonly chargeAmountCents: number;
  readonly isSubscription: boolean;
  readonly isFullRefund: boolean;
}

export interface ApplyRefundClawbackResult {
  readonly applied: boolean;
  readonly deltaRefundCents: number;
  readonly monthlyClawedBack: number;
  readonly topupClawedBack: number;
  readonly entitlementRevoked: boolean;
  readonly summary: CreditSummary;
}

export interface ApplyDisputeEventInput {
  readonly userId: string;
  readonly disputeId: string;
  readonly chargeId: string | null;
  readonly amountCents: number;
  readonly action: "open" | "reinstated" | "won" | "lost";
  readonly statusLabel?: string;
}

export interface ApplyDisputeEventResult {
  readonly applied: boolean;
  readonly staleIgnored: boolean;
  readonly disputeFrozen: boolean;
  readonly summary: CreditSummary;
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
  readonly authoritativeUsage?: boolean;
  readonly idempotencyKey?: string;
}

export interface SettleHoldResult {
  readonly settled: boolean;
  readonly alreadyReleased: boolean;
  readonly idempotentReplay: boolean;
  readonly holdId: string;
  readonly reservedCredits: number;
  readonly creditsCharged: number;
  readonly requestedCredits: number;
  readonly monthlyDebited: number;
  readonly topupDebited: number;
  readonly uncollectedCredits: number;
  readonly unresolvedExposureCents: number;
  readonly providerOverrunDetected: boolean;
  readonly overrunCents: number;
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
  readonly netInflowCents?: number;
  readonly stripeObjectId?: string | null;
  readonly fundingBasis?: StripeFundingBasis;
  readonly fundingMetadata?: Readonly<Record<string, unknown>>;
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
  readonly monthlyAllowanceOverride?: number;
  readonly netInflowCents?: number;
  readonly stripeObjectId?: string | null;
  readonly fundingBasis?: StripeFundingBasis;
  readonly fundingMetadata?: Readonly<Record<string, unknown>>;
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
  readonly projectDailySpendCapCents?: number | null;
  readonly projectTotalSpendCapCents?: number | null;
  readonly globalAiKillSwitch?: boolean;
  readonly enforceNetInflowPool?: boolean;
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
  markHoldDispatched(holdId: string): MarkHoldDispatchedResult;
  settleHold(holdId: string, usage: SettleHoldUsage): SettleHoldResult;
  releaseHold(holdId: string): ReleaseHoldResult;
  reconcileStaleHolds(now?: number): ReconcileStaleHoldsResult;
  reconcileUnresolvedHold(
    holdId: string,
    authoritativeCostMicroUsd: number,
    options?: ReconcileUnresolvedHoldOptions,
  ): ReconcileUnresolvedHoldResult;
  reconcileOpeningBalance(input: ReconcileOpeningBalanceInput): ReconcileOpeningBalanceResult;
  grantTopUpCredits(input: GrantTopUpInput): GrantTopUpResult;
  applySubscriptionChange(input: ApplySubscriptionChangeInput): ApplySubscriptionChangeResult;
  applyRefundClawback(input: ApplyRefundClawbackInput): ApplyRefundClawbackResult;
  applyDisputeEvent(input: ApplyDisputeEventInput): ApplyDisputeEventResult;
  getProjectSpendSummary(): ProjectSpendSummary;
  setProjectSpendLimits(limits: Partial<ProjectSpendLimits>): ProjectSpendSummary;
  listAuditEvents(options?: {
    readonly eventType?: string;
    readonly holdId?: string;
    readonly limit?: number;
  }): readonly BillingAuditEvent[];
  getMonthlySpendCap(userId: string): number | null;
  setMonthlySpendCap(
    userId: string,
    monthlyCapCents: number | null,
    options?: BillingSummaryOptions,
  ): BillingSummaryView;
  findUserIdByStripeIdentifiers(input: {
    readonly stripeCustomerId?: string | null;
    readonly stripeSubscriptionId?: string | null;
    readonly paymentIntentId?: string | null;
    readonly chargeId?: string | null;
    readonly invoiceId?: string | null;
    readonly checkoutSessionId?: string | null;
    readonly disputeId?: string | null;
  }): string | null;
  recordPaymentReference(input: {
    readonly refId: string;
    readonly refType: BillingPaymentRefType;
    readonly userId: string;
    readonly customerId?: string | null;
  }): void;
  linkStripeCustomer(userId: string, stripeCustomerId: string): void;
}

interface MeteringContext {
  readonly db: DbStore;
  readonly clock: () => number;
  readonly defaultHoldTtlMs: number;
  readonly defaultMarginMultiplier: number;
  readonly defaultDemoMode: boolean;
  readonly defaultProjectLimits: ProjectSpendLimits;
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
    disputeFrozen: parsed.dispute_frozen === 1,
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
    dispatchedAt: parsed.dispatched_at ?? null,
    settledAt: parsed.settled_at,
    unresolvedExposureCents: parsed.unresolved_exposure_cents ?? 0,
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
  if (!subscription || subscription.disputeFrozen) {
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
     WHERE user_id = ? AND settled_at IS NULL AND (expires_at > ? OR dispatched_at IS NOT NULL)`,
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
     WHERE user_id = ? AND id != ? AND settled_at IS NULL AND (expires_at > ? OR dispatched_at IS NOT NULL)`,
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
    disputeFrozen: Boolean(subscription.disputeFrozen),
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
  try {
    const row = db.get<Record<string, unknown>>(
      `SELECT id, user_id, tier, status, stripe_customer_id, stripe_subscription_id,
              seat_count, period_start, period_end, cancel_at_period_end, dispute_frozen
       FROM subscriptions WHERE user_id = ?`,
      [userId],
    );
    return row ? mapSubscriptionRow(row) : null;
  } catch {
    const row = db.get<Record<string, unknown>>(
      `SELECT id, user_id, tier, status, stripe_customer_id, stripe_subscription_id,
              seat_count, period_start, period_end, cancel_at_period_end
       FROM subscriptions WHERE user_id = ?`,
      [userId],
    );
    return row ? mapSubscriptionRow(row) : null;
  }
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
      disputeFrozen: false,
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
  const requestedHold = holdOptions.requiredCredits ?? holdOptions.reservedCredits;
  if (
    !isOwnInference &&
    requestedHold !== undefined &&
    (!Number.isFinite(requestedHold) || requestedHold <= 0)
  ) {
    throw new RangeError("Reserved credits must be a positive finite number.");
  }
  if (subscription.disputeFrozen) {
    throw new BillingError(
      "ACCOUNT_DISPUTE_FROZEN",
      "This account is frozen due to an open or unresolved payment dispute.",
      402,
    );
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
    : Math.max(1, Math.ceil(requestedHold ?? getLaneReservationFloor(lane)));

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

    if (!userIsDemo) {
      assertProjectSpendAllowance(ctx.db, now, requiredCredits, ctx.defaultProjectLimits);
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
      reservedCredits: hold.reservedCredits,
      creditsCharged: 0,
      requestedCredits: 0,
      monthlyDebited: 0,
      topupDebited: 0,
      uncollectedCredits: 0,
      unresolvedExposureCents: 0,
      providerOverrunDetected: false,
      overrunCents: 0,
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
  const overrunAudit = listAuditEvents(ctx.db, {
    eventType: "provider_cost_overrun",
    holdId: hold.id,
    limit: 1,
  })[0];
  const recordedRequested =
    typeof overrunAudit?.payload.requestedCredits === "number"
      ? overrunAudit.payload.requestedCredits
      : creditsCharged;
  const recordedUncollected =
    typeof overrunAudit?.payload.uncollectedCredits === "number"
      ? overrunAudit.payload.uncollectedCredits
      : 0;
  const recordedOverrunCents =
    typeof overrunAudit?.payload.overrunCents === "number"
      ? overrunAudit.payload.overrunCents
      : Math.max(0, recordedRequested - hold.reservedCredits);
  return {
    settled: true,
    alreadyReleased: false,
    idempotentReplay: true,
    holdId: hold.id,
    reservedCredits: hold.reservedCredits,
    creditsCharged,
    requestedCredits: recordedRequested,
    monthlyDebited,
    topupDebited,
    uncollectedCredits: recordedUncollected,
    unresolvedExposureCents: hold.unresolvedExposureCents ?? 0,
    providerOverrunDetected:
      Boolean(overrunAudit) || recordedRequested > hold.reservedCredits || recordedUncollected > 0,
    overrunCents: recordedOverrunCents,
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
    `SELECT id, user_id, workspace_id, reserved_credits, lane, expires_at,
            dispatched_at, settled_at, unresolved_exposure_cents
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
    ctx.db.run(
      `UPDATE credit_holds SET settled_at = ?, unresolved_exposure_cents = 0 WHERE id = ? AND settled_at IS NULL`,
      [now, hold.id],
    );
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
      reservedCredits: hold.reservedCredits,
      creditsCharged: 0,
      requestedCredits: 0,
      monthlyDebited: 0,
      topupDebited: 0,
      uncollectedCredits: 0,
      unresolvedExposureCents: 0,
      providerOverrunDetected: false,
      overrunCents: 0,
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
    const strictOverrunCents = Math.max(0, requestedCredits - hold.reservedCredits);
    return {
      settled: false,
      alreadyReleased: false,
      idempotentReplay: false,
      holdId: hold.id,
      reservedCredits: hold.reservedCredits,
      creditsCharged: 0,
      requestedCredits,
      monthlyDebited: 0,
      topupDebited: 0,
      uncollectedCredits: requestedCredits,
      unresolvedExposureCents: 0,
      providerOverrunDetected: strictOverrunCents > 0,
      overrunCents: strictOverrunCents,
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
  const overrunCents = Math.max(0, requestedCredits - hold.reservedCredits);
  const providerOverrunDetected = overrunCents > 0 || uncollectedCredits > 0;
  const safeMicroUsd = Math.max(0, Math.round(usage.exactCostMicroUsd));
  const projectExposureCents = Math.max(creditsCharged, requestedCredits);
  const isDispatched = hold.dispatchedAt !== null && hold.dispatchedAt !== undefined;
  const authoritativeUsage = usage.authoritativeUsage ?? true;
  const unresolvedExposureCents =
    !userIsDemo && isDispatched && !authoritativeUsage
      ? Math.max(0, hold.reservedCredits - projectExposureCents)
      : 0;

  const nextMonthlyUsed = balance.monthlyUsed + monthlyDebited;
  const nextTopupRemaining = balance.topupRemaining - topupDebited;

  ctx.db.run(
    `UPDATE credit_balances
     SET monthly_used = ?, topup_remaining = ?, updated_at = ?
     WHERE user_id = ?`,
    [nextMonthlyUsed, nextTopupRemaining, now, hold.userId],
  );
  ctx.db.run(
    `UPDATE credit_holds
     SET settled_at = ?, unresolved_exposure_cents = ?
     WHERE id = ? AND settled_at IS NULL`,
    [now, unresolvedExposureCents, hold.id],
  );

  const ledgerEntries = appendSettlementLedgerEntries({
    db: ctx.db,
    hold,
    monthlyDebited,
    topupDebited,
    safeMicroUsd,
    provider: usage.provider ?? null,
    modelId: usage.modelId ?? usage.model ?? null,
    baseKey,
    now,
  });

  if (!userIsDemo && projectExposureCents > 0) {
    insertProjectSpendEntry(ctx.db, {
      entryType: "platform_usage",
      amountCents: -projectExposureCents,
      userId: hold.userId,
      stripeObjectId: hold.id,
      idempotencyKey: `platform_usage:${baseKey}`,
      createdAt: now,
    });
  }

  if (providerOverrunDetected) {
    recordAuditEvent(ctx.db, {
      eventType: "provider_cost_overrun",
      userId: hold.userId,
      workspaceId: hold.workspaceId,
      holdId: hold.id,
      payload: {
        holdId: hold.id,
        lane: hold.lane,
        reservedCredits: hold.reservedCredits,
        requestedCredits,
        creditsCharged,
        uncollectedCredits,
        overrunCents,
        exactCostMicroUsd: safeMicroUsd,
        provider: usage.provider ?? null,
        modelId: usage.modelId ?? usage.model ?? null,
      },
      createdAt: now,
    });
  }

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
    reservedCredits: hold.reservedCredits,
    creditsCharged,
    requestedCredits,
    monthlyDebited,
    topupDebited,
    uncollectedCredits,
    unresolvedExposureCents,
    providerOverrunDetected,
    overrunCents,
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
    `SELECT id, user_id, workspace_id, reserved_credits, lane, expires_at, dispatched_at, settled_at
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

function markHoldDispatchedInTx(
  ctx: MeteringContext,
  holdId: string,
): MarkHoldDispatchedResult {
  const now = ctx.clock();
  const holdRow = ctx.db.get<Record<string, unknown>>(
    `SELECT id, user_id, workspace_id, reserved_credits, lane, expires_at, dispatched_at, settled_at
     FROM credit_holds WHERE id = ?`,
    [holdId],
  );
  if (!holdRow) {
    throw new BillingError("HOLD_NOT_FOUND", `Credit hold ${holdId} was not found.`, 404);
  }
  const hold = mapHoldRow(holdRow);
  if (hold.settledAt !== null) {
    let phase: HoldPhase = "settled";
    if (hold.reservedCredits === 0) {
      const settledLedger = ctx.db.get<{ readonly id: string }>(
        `SELECT id FROM credit_ledger
         WHERE user_id = ? AND workspace_id = ? AND entry_type = 'usage_debit' AND created_at = ?
         LIMIT 1`,
        [hold.userId, hold.workspaceId, hold.settledAt],
      );
      phase = settledLedger ? "settled" : "released";
    }
    return {
      marked: false,
      holdId: hold.id,
      phase,
      dispatchedAt: hold.dispatchedAt ?? null,
    };
  }
  if (hold.dispatchedAt !== null && hold.dispatchedAt !== undefined) {
    return {
      marked: true,
      holdId: hold.id,
      phase: "dispatched",
      dispatchedAt: hold.dispatchedAt,
    };
  }
  if (hold.expiresAt <= now) {
    return {
      marked: false,
      holdId: hold.id,
      phase: "released",
      dispatchedAt: null,
    };
  }
  const updated = ctx.db.run(
    `UPDATE credit_holds
     SET dispatched_at = ?
     WHERE id = ? AND settled_at IS NULL AND dispatched_at IS NULL AND expires_at > ?`,
    [now, hold.id, now],
  );
  if (updated.changes === 0) {
    return {
      marked: false,
      holdId: hold.id,
      phase: "released",
      dispatchedAt: null,
    };
  }
  return {
    marked: true,
    holdId: hold.id,
    phase: "dispatched",
    dispatchedAt: now,
  };
}

function reconcileStaleHoldsInTx(
  ctx: MeteringContext,
  nowOverride?: number,
): ReconcileStaleHoldsResult {
  const now = nowOverride ?? ctx.clock();
  const staleDispatchedCutoff = now - STALE_DISPATCHED_HOLD_MS;
  const openRows = ctx.db.query<Record<string, unknown>>(
    `SELECT id, user_id, workspace_id, reserved_credits, lane, expires_at, dispatched_at, settled_at
     FROM credit_holds
     WHERE settled_at IS NULL
       AND (
         (dispatched_at IS NULL AND expires_at <= ?)
         OR (dispatched_at IS NOT NULL AND (dispatched_at <= ? OR expires_at <= ?))
       )
     ORDER BY rowid ASC`,
    [now, staleDispatchedCutoff, now],
  );
  let releasedCount = 0;
  let releasedCredits = 0;
  let settledCount = 0;
  let settledCredits = 0;

  for (const row of openRows) {
    const hold = mapHoldRow(row);
    if (hold.dispatchedAt === null || hold.dispatchedAt === undefined) {
      const released = releaseHoldInTx(ctx, hold.id);
      if (released.released) {
        releasedCount += 1;
        releasedCredits += released.releasedCredits;
      }
      continue;
    }
    const settled =
      hold.reservedCredits === 0
        ? settleHoldInTx(ctx, hold.id, {
            exactCostMicroUsd: 0,
            meter: "OwnInference",
            idempotencyKey: `reconcile:${hold.id}`,
          })
        : settleHoldInTx(ctx, hold.id, {
            exactCostMicroUsd: hold.reservedCredits * CREDIT_MICRO_USD_UNIT,
            marginMultiplier: 1,
            meter: "MeteredInference",
            idempotencyKey: `reconcile:${hold.id}`,
          });
    if (settled.settled) {
      settledCount += 1;
      settledCredits += settled.creditsCharged;
    }
  }

  return { releasedCount, releasedCredits, settledCount, settledCredits };
}

function reconcileUnresolvedHoldInTx(
  ctx: MeteringContext,
  holdId: string,
  authoritativeCostMicroUsd: number,
  options: ReconcileUnresolvedHoldOptions = {},
): ReconcileUnresolvedHoldResult {
  if (!Number.isFinite(authoritativeCostMicroUsd) || authoritativeCostMicroUsd < 0) {
    throw new RangeError("authoritativeCostMicroUsd must be a non-negative finite number.");
  }
  const now = ctx.clock();
  const holdRow = ctx.db.get<Record<string, unknown>>(
    `SELECT id, user_id, workspace_id, reserved_credits, lane, expires_at,
            dispatched_at, settled_at, unresolved_exposure_cents
     FROM credit_holds WHERE id = ?`,
    [holdId],
  );
  if (!holdRow) {
    throw new BillingError("HOLD_NOT_FOUND", `Credit hold ${holdId} was not found.`, 404);
  }
  const hold = mapHoldRow(holdRow);
  if (hold.settledAt === null) {
    const settled = settleHoldInTx(ctx, holdId, {
      exactCostMicroUsd: authoritativeCostMicroUsd,
      marginMultiplier: options.marginMultiplier,
      provider: options.provider,
      modelId: options.modelId,
      authoritativeUsage: true,
    });
    return {
      reconciled: settled.settled,
      idempotentReplay: settled.idempotentReplay,
      holdId: hold.id,
      previousUnresolvedExposureCents: 0,
      releasedExposureCents: 0,
      additionalCreditsCharged: settled.creditsCharged,
      uncollectedCredits: settled.uncollectedCredits,
      providerOverrunDetected: settled.providerOverrunDetected,
      summary: settled.summary,
      projectSpend: computeProjectSpendSummary(ctx.db, now, ctx.defaultProjectLimits),
    };
  }

  const previousUnresolved = Math.max(0, hold.unresolvedExposureCents ?? 0);
  const { subscription, balance } = ensureAccountInTx(ctx, hold.userId);
  if (previousUnresolved === 0) {
    return {
      reconciled: false,
      idempotentReplay: true,
      holdId: hold.id,
      previousUnresolvedExposureCents: 0,
      releasedExposureCents: 0,
      additionalCreditsCharged: 0,
      uncollectedCredits: 0,
      providerOverrunDetected: false,
      summary: buildCreditSummary(ctx, subscription, balance, now),
      projectSpend: computeProjectSpendSummary(ctx.db, now, ctx.defaultProjectLimits),
    };
  }

  const marginMultiplier = options.marginMultiplier ?? ctx.defaultMarginMultiplier;
  const authoritativeTotalCredits =
    authoritativeCostMicroUsd > 0
      ? calculateSettledCredits(authoritativeCostMicroUsd, marginMultiplier, "MeteredInference")
      : 0;
  const existingUsageRow = ctx.db.get<{ readonly total: number | null }>(
    `SELECT COALESCE(SUM(ABS(amount_cents)), 0) AS total
     FROM project_spend_ledger
     WHERE entry_type = 'platform_usage' AND stripe_object_id = ?`,
    [hold.id],
  );
  const existingPlatformUsage = Number(existingUsageRow?.total ?? 0);
  const additionalRequested = Math.max(0, authoritativeTotalCredits - existingPlatformUsage);

  const userIsDemo = isUserDemoInDb(ctx.db, hold.userId);
  let nextBalance = balance;
  let additionalCreditsCharged = 0;
  let additionalUncollected = 0;

  if (additionalRequested > 0) {
    const effectiveMonthlyAllowance =
      !userIsDemo && subscription.tier === "free" ? 0 : balance.monthlyAllowance;
    const monthlyRemaining = Math.max(0, effectiveMonthlyAllowance - balance.monthlyUsed);
    const topupRemaining = Math.max(0, balance.topupRemaining);
    const otherActiveHolds = getOtherActiveHoldsTotal(ctx.db, hold.userId, hold.id, now);
    const walletCapacity = Math.max(0, monthlyRemaining + topupRemaining - otherActiveHolds);
    additionalCreditsCharged = Math.min(additionalRequested, walletCapacity);
    additionalUncollected = Math.max(0, additionalRequested - additionalCreditsCharged);
    const monthlyDebited = Math.min(additionalCreditsCharged, monthlyRemaining);
    const topupDebited = additionalCreditsCharged - monthlyDebited;

    if (additionalCreditsCharged > 0) {
      const nextMonthlyUsed = balance.monthlyUsed + monthlyDebited;
      const nextTopupRemaining = balance.topupRemaining - topupDebited;
      ctx.db.run(
        `UPDATE credit_balances
         SET monthly_used = ?, topup_remaining = ?, updated_at = ?
         WHERE user_id = ?`,
        [nextMonthlyUsed, nextTopupRemaining, now, hold.userId],
      );
      appendSettlementLedgerEntries({
        db: ctx.db,
        hold,
        monthlyDebited,
        topupDebited,
        safeMicroUsd: Math.max(0, Math.round(authoritativeCostMicroUsd)),
        provider: options.provider ?? null,
        modelId: options.modelId ?? null,
        baseKey: `reconcile_unresolved:${hold.id}`,
        now,
      });
      nextBalance = {
        ...balance,
        monthlyUsed: nextMonthlyUsed,
        topupRemaining: nextTopupRemaining,
        updatedAt: now,
      };
    }

    if (!userIsDemo) {
      insertProjectSpendEntry(ctx.db, {
        entryType: "platform_usage",
        amountCents: -additionalRequested,
        userId: hold.userId,
        stripeObjectId: hold.id,
        idempotencyKey: `platform_usage:reconcile_unresolved:${hold.id}`,
        createdAt: now,
      });
    }
  }

  ctx.db.run(`UPDATE credit_holds SET unresolved_exposure_cents = 0 WHERE id = ?`, [hold.id]);

  const overrunCents = Math.max(0, authoritativeTotalCredits - hold.reservedCredits);
  const providerOverrunDetected = overrunCents > 0 || additionalUncollected > 0;
  if (providerOverrunDetected) {
    recordAuditEvent(ctx.db, {
      eventType: "provider_cost_overrun",
      userId: hold.userId,
      workspaceId: hold.workspaceId,
      holdId: hold.id,
      payload: {
        holdId: hold.id,
        lane: hold.lane,
        reservedCredits: hold.reservedCredits,
        requestedCredits: authoritativeTotalCredits,
        creditsCharged: existingPlatformUsage + additionalCreditsCharged,
        uncollectedCredits: additionalUncollected,
        overrunCents,
        exactCostMicroUsd: Math.max(0, Math.round(authoritativeCostMicroUsd)),
        provider: options.provider ?? null,
        modelId: options.modelId ?? null,
      },
      createdAt: now,
    });
  }

  const releasedExposureCents = Math.max(0, previousUnresolved - additionalRequested);
  recordAuditEvent(ctx.db, {
    eventType: "hold_exposure_reconciled",
    userId: hold.userId,
    workspaceId: hold.workspaceId,
    holdId: hold.id,
    payload: {
      holdId: hold.id,
      previousUnresolvedExposureCents: previousUnresolved,
      authoritativeCostMicroUsd: Math.max(0, Math.round(authoritativeCostMicroUsd)),
      authoritativeTotalCredits,
      existingPlatformUsage,
      additionalRequested,
      additionalCreditsCharged,
      releasedExposureCents,
    },
    createdAt: now,
  });

  return {
    reconciled: true,
    idempotentReplay: false,
    holdId: hold.id,
    previousUnresolvedExposureCents: previousUnresolved,
    releasedExposureCents,
    additionalCreditsCharged,
    uncollectedCredits: additionalUncollected,
    providerOverrunDetected,
    summary: buildCreditSummary(ctx, subscription, nextBalance, now),
    projectSpend: computeProjectSpendSummary(ctx.db, now, ctx.defaultProjectLimits),
  };
}

function reconcileOpeningBalanceInTx(
  ctx: MeteringContext,
  input: ReconcileOpeningBalanceInput,
): ReconcileOpeningBalanceResult {
  const reconciliationId = input.reconciliationId.trim();
  if (reconciliationId.length === 0) {
    throw new RangeError("reconciliationId must be a non-empty string.");
  }
  if (
    !Number.isInteger(input.verifiedNetStripeProceedsCents) ||
    input.verifiedNetStripeProceedsCents < 0
  ) {
    throw new RangeError("verifiedNetStripeProceedsCents must be a non-negative integer.");
  }
  const existingProviderSpendCents = input.existingProviderSpendCents ?? 0;
  if (!Number.isInteger(existingProviderSpendCents) || existingProviderSpendCents < 0) {
    throw new RangeError("existingProviderSpendCents must be a non-negative integer.");
  }

  const now = ctx.clock();
  const inserted = ctx.db.run(
    `INSERT OR IGNORE INTO billing_opening_reconciliations (
      reconciliation_id, verified_net_stripe_proceeds_cents,
      existing_provider_spend_cents, operator_note, created_at
    ) VALUES (?, ?, ?, ?, ?)`,
    [
      reconciliationId,
      input.verifiedNetStripeProceedsCents,
      existingProviderSpendCents,
      input.operatorNote ?? null,
      now,
    ],
  );
  if (inserted.changes === 0) {
    const existing = ctx.db.get<{
      readonly verified_net_stripe_proceeds_cents: number;
      readonly existing_provider_spend_cents: number;
    }>(
      `SELECT verified_net_stripe_proceeds_cents, existing_provider_spend_cents
       FROM billing_opening_reconciliations
       WHERE reconciliation_id = ?`,
      [reconciliationId],
    );
    return {
      applied: false,
      idempotentReplay: true,
      reconciliationId,
      verifiedNetStripeProceedsCents: Number(
        existing?.verified_net_stripe_proceeds_cents ?? input.verifiedNetStripeProceedsCents,
      ),
      existingProviderSpendCents: Number(
        existing?.existing_provider_spend_cents ?? existingProviderSpendCents,
      ),
      projectSpend: computeProjectSpendSummary(ctx.db, now, ctx.defaultProjectLimits),
    };
  }

  if (input.verifiedNetStripeProceedsCents > 0) {
    insertProjectSpendEntry(ctx.db, {
      entryType: "net_inflow",
      amountCents: input.verifiedNetStripeProceedsCents,
      userId: null,
      stripeObjectId: reconciliationId,
      fundingBasis: "reconciled_balance_tx",
      idempotencyKey: `opening_reconciliation:inflow:${reconciliationId}`,
      createdAt: now,
    });
  }
  if (existingProviderSpendCents > 0) {
    insertProjectSpendEntry(ctx.db, {
      entryType: "opening_provider_spend",
      amountCents: -existingProviderSpendCents,
      userId: null,
      stripeObjectId: reconciliationId,
      idempotencyKey: `opening_reconciliation:spend:${reconciliationId}`,
      createdAt: now,
    });
  }

  recordAuditEvent(ctx.db, {
    eventType: "opening_balance_reconciled",
    userId: null,
    workspaceId: null,
    holdId: null,
    payload: {
      reconciliationId,
      verifiedNetStripeProceedsCents: input.verifiedNetStripeProceedsCents,
      existingProviderSpendCents,
      operatorNote: input.operatorNote ?? null,
    },
    createdAt: now,
  });

  return {
    applied: true,
    idempotentReplay: false,
    reconciliationId,
    verifiedNetStripeProceedsCents: input.verifiedNetStripeProceedsCents,
    existingProviderSpendCents,
    projectSpend: computeProjectSpendSummary(ctx.db, now, ctx.defaultProjectLimits),
  };
}

function applyRefundClawbackInTx(
  ctx: MeteringContext,
  input: ApplyRefundClawbackInput,
): ApplyRefundClawbackResult {
  const now = ctx.clock();
  const { subscription, balance } = ensureAccountInTx(ctx, input.userId);
  const cumulative =
    Number.isFinite(input.cumulativeRefundedCents) && input.cumulativeRefundedCents > 0
      ? Math.floor(input.cumulativeRefundedCents)
      : 0;
  const alreadyRefunded = getAlreadyRefundedCentsForCharge(ctx.db, input.chargeId);
  const deltaRefundCents = Math.max(0, cumulative - alreadyRefunded);

  if (deltaRefundCents === 0 && !input.isFullRefund) {
    return {
      applied: false,
      deltaRefundCents: 0,
      monthlyClawedBack: 0,
      topupClawedBack: 0,
      entitlementRevoked: false,
      summary: buildCreditSummary(ctx, subscription, balance, now),
    };
  }

  let monthlyClawedBack = 0;
  let topupClawedBack = 0;
  let nextMonthlyAllowance = balance.monthlyAllowance;
  let nextMonthlyUsed = balance.monthlyUsed;
  let nextTopupRemaining = balance.topupRemaining;
  let nextSubscription = subscription;
  let entitlementRevoked = false;

  if (deltaRefundCents > 0) {
    insertProjectSpendEntry(ctx.db, {
      entryType: "refund_clawback",
      amountCents: -deltaRefundCents,
      userId: input.userId,
      stripeObjectId: input.chargeId,
      idempotencyKey: `stripe:refund_pool:${input.chargeId}:${String(cumulative)}`,
      createdAt: now,
    });

    const currentMonthlyRemaining = Math.max(0, nextMonthlyAllowance - nextMonthlyUsed);
    if (input.isSubscription) {
      monthlyClawedBack = Math.min(currentMonthlyRemaining, deltaRefundCents);
      nextMonthlyAllowance = Math.max(0, nextMonthlyAllowance - monthlyClawedBack);
      nextMonthlyUsed = Math.min(nextMonthlyUsed, nextMonthlyAllowance);
      const remainder = deltaRefundCents - monthlyClawedBack;
      if (remainder > 0) {
        topupClawedBack = Math.min(nextTopupRemaining, remainder);
        nextTopupRemaining = Math.max(0, nextTopupRemaining - topupClawedBack);
      }
    } else {
      topupClawedBack = Math.min(nextTopupRemaining, deltaRefundCents);
      nextTopupRemaining = Math.max(0, nextTopupRemaining - topupClawedBack);
      const remainder = deltaRefundCents - topupClawedBack;
      if (remainder > 0) {
        monthlyClawedBack = Math.min(currentMonthlyRemaining, remainder);
        nextMonthlyAllowance = Math.max(0, nextMonthlyAllowance - monthlyClawedBack);
        nextMonthlyUsed = Math.min(nextMonthlyUsed, nextMonthlyAllowance);
      }
    }

    const totalClawedBack = monthlyClawedBack + topupClawedBack;
    if (totalClawedBack > 0) {
      insertLedgerRow(ctx.db, {
        userId: input.userId,
        workspaceId: null,
        entryType: "refund",
        creditsDelta: -totalClawedBack,
        bucket: input.isSubscription ? "monthly" : "topup",
        provider: "stripe",
        modelId: null,
        costMicroUsd: 0,
        idempotencyKey: `stripe:refund:${input.chargeId}:${String(cumulative)}`,
        createdAt: now,
      });
    }
  }

  const alreadyRevoked =
    subscription.tier === "free" &&
    subscription.status === "canceled" &&
    subscription.stripeSubscriptionId === null &&
    balance.monthlyAllowance === 0;
  if (input.isSubscription && input.isFullRefund && !alreadyRevoked) {
    nextMonthlyAllowance = 0;
    nextMonthlyUsed = 0;
    ctx.db.run(
      `UPDATE subscriptions
       SET tier = 'free', status = 'canceled', stripe_subscription_id = NULL, cancel_at_period_end = 0
       WHERE user_id = ?`,
      [input.userId],
    );
    nextSubscription = {
      ...subscription,
      tier: "free",
      status: "canceled",
      stripeSubscriptionId: null,
      cancelAtPeriodEnd: false,
    };
    entitlementRevoked = true;
  }

  ctx.db.run(
    `UPDATE credit_balances
     SET monthly_allowance = ?, monthly_used = ?, topup_remaining = ?, updated_at = ?
     WHERE user_id = ?`,
    [nextMonthlyAllowance, nextMonthlyUsed, nextTopupRemaining, now, input.userId],
  );

  const updatedBalance: CreditBalanceRecord = {
    ...balance,
    monthlyAllowance: nextMonthlyAllowance,
    monthlyUsed: nextMonthlyUsed,
    topupRemaining: nextTopupRemaining,
    updatedAt: now,
  };
  return {
    applied: deltaRefundCents > 0 || entitlementRevoked,
    deltaRefundCents,
    monthlyClawedBack,
    topupClawedBack,
    entitlementRevoked,
    summary: buildCreditSummary(ctx, nextSubscription, updatedBalance, now),
  };
}

function applyDisputeEventInTx(
  ctx: MeteringContext,
  input: ApplyDisputeEventInput,
): ApplyDisputeEventResult {
  const now = ctx.clock();
  const { subscription, balance } = ensureAccountInTx(ctx, input.userId);

  if (input.action === "open" || input.action === "lost") {
    const recordOutcome = recordDisputeOpenOrLost(ctx.db, {
      disputeId: input.disputeId,
      userId: input.userId,
      chargeId: input.chargeId,
      amountCents: input.amountCents,
      terminalLost: input.action === "lost",
      now,
    });
    if (recordOutcome.staleIgnored) {
      const frozenNow = hasActiveFreezingDispute(ctx.db, input.userId);
      return {
        applied: false,
        staleIgnored: true,
        disputeFrozen: frozenNow,
        summary: buildCreditSummary(ctx, subscription, balance, now),
      };
    }

    let nextSub: SubscriptionRecord;
    let nextBal: CreditBalanceRecord = balance;
    if (input.action === "lost") {
      const topupClaw = recordOutcome.alreadyLost
        ? 0
        : Math.min(balance.topupRemaining, Math.max(0, Math.floor(input.amountCents)));
      const nextTopup = Math.max(0, balance.topupRemaining - topupClaw);
      if (topupClaw > 0) {
        insertLedgerRow(ctx.db, {
          userId: input.userId,
          workspaceId: null,
          entryType: "refund",
          creditsDelta: -topupClaw,
          bucket: "topup",
          provider: "stripe",
          modelId: null,
          costMicroUsd: 0,
          idempotencyKey: `stripe:dispute_lost:${input.disputeId}`,
          createdAt: now,
        });
      }
      ctx.db.run(
        `UPDATE subscriptions
         SET tier = 'free', status = 'canceled', stripe_subscription_id = NULL,
             cancel_at_period_end = 0, dispute_frozen = 1
         WHERE user_id = ?`,
        [input.userId],
      );
      ctx.db.run(
        `UPDATE credit_balances
         SET monthly_allowance = 0, monthly_used = 0, topup_remaining = ?, updated_at = ?
         WHERE user_id = ?`,
        [nextTopup, now, input.userId],
      );
      nextSub = {
        ...subscription,
        tier: "free",
        status: "canceled",
        stripeSubscriptionId: null,
        cancelAtPeriodEnd: false,
        disputeFrozen: true,
      };
      nextBal = {
        ...balance,
        monthlyAllowance: 0,
        monthlyUsed: 0,
        topupRemaining: nextTopup,
        updatedAt: now,
      };
    } else {
      ctx.db.run(`UPDATE subscriptions SET dispute_frozen = 1 WHERE user_id = ?`, [input.userId]);
      nextSub = { ...subscription, disputeFrozen: true };
    }
    return {
      applied: true,
      staleIgnored: false,
      disputeFrozen: true,
      summary: buildCreditSummary(ctx, nextSub, nextBal, now),
    };
  }

  const outcome = recordDisputeWonOrReinstated(ctx.db, {
    disputeId: input.disputeId,
    userId: input.userId,
    chargeId: input.chargeId,
    amountCents: input.amountCents,
    terminal: input.action === "won",
    statusLabel: input.statusLabel ?? (input.action === "won" ? "won" : "reinstated"),
    now,
  });
  if (outcome.staleIgnored) {
    return {
      applied: false,
      staleIgnored: true,
      disputeFrozen: outcome.hasRemainingDisputes,
      summary: buildCreditSummary(ctx, subscription, balance, now),
    };
  }
  const nextFrozen = outcome.hasRemainingDisputes;
  ctx.db.run(`UPDATE subscriptions SET dispute_frozen = ? WHERE user_id = ?`, [
    nextFrozen ? 1 : 0,
    input.userId,
  ]);
  const updatedSub: SubscriptionRecord = { ...subscription, disputeFrozen: nextFrozen };
  return {
    applied: true,
    staleIgnored: false,
    disputeFrozen: nextFrozen,
    summary: buildCreditSummary(ctx, updatedSub, balance, now),
  };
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
  const userIsDemo = isUserDemoInDb(ctx.db, input.userId);
  if (!userIsDemo && (input.netInflowCents !== undefined || input.idempotencyKey.startsWith("stripe:"))) {
    const inflow =
      input.netInflowCents !== undefined
        ? Math.max(0, Math.floor(input.netInflowCents))
        : creditsToAdd;
    if (inflow > 0) {
      insertProjectSpendEntry(ctx.db, {
        entryType: "net_inflow",
        amountCents: inflow,
        userId: input.userId,
        stripeObjectId: input.stripeObjectId ?? null,
        fundingBasis: input.fundingBasis ?? null,
        idempotencyKey: `inflow:${input.idempotencyKey}`,
        createdAt: now,
      });
      if (input.fundingBasis) {
        recordAuditEvent(ctx.db, {
          eventType: "stripe_funding_grant",
          userId: input.userId,
          workspaceId: null,
          holdId: null,
          payload: {
            kind: "topup",
            fundingBasis: input.fundingBasis,
            netInflowCents: inflow,
            creditsGranted: creditsToAdd,
            stripeObjectId: input.stripeObjectId ?? null,
            ...(input.fundingMetadata ?? {}),
          },
          createdAt: now,
        });
      }
    }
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
    const targetAllowance =
      input.monthlyAllowanceOverride !== undefined && Number.isFinite(input.monthlyAllowanceOverride)
        ? Math.max(0, Math.floor(input.monthlyAllowanceOverride))
        : tierDef.monthlyCredits;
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
      if (
        !userIsDemo &&
        (input.netInflowCents !== undefined || input.idempotencyKey.startsWith("stripe:"))
      ) {
        const inflow =
          input.netInflowCents !== undefined
            ? Math.max(0, Math.floor(input.netInflowCents))
            : targetAllowance;
        if (inflow > 0) {
          insertProjectSpendEntry(ctx.db, {
            entryType: "net_inflow",
            amountCents: inflow,
            userId: input.userId,
            stripeObjectId: input.stripeObjectId ?? nextStripeSubId,
            fundingBasis: input.fundingBasis ?? null,
            idempotencyKey: `inflow:${input.idempotencyKey}`,
            createdAt: now,
          });
          if (input.fundingBasis) {
            recordAuditEvent(ctx.db, {
              eventType: "stripe_funding_grant",
              userId: input.userId,
              workspaceId: null,
              holdId: null,
              payload: {
                kind: "subscription",
                tier: input.tier,
                fundingBasis: input.fundingBasis,
                netInflowCents: inflow,
                creditsGranted: targetAllowance,
                stripeObjectId: input.stripeObjectId ?? nextStripeSubId,
                ...(input.fundingMetadata ?? {}),
              },
              createdAt: now,
            });
          }
        }
      }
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
  ensureCostSafetySchema(db);
  const defaultProjectLimits: ProjectSpendLimits = {
    projectDailySpendCapCents:
      options.projectDailySpendCapCents === undefined ? null : options.projectDailySpendCapCents,
    projectTotalSpendCapCents:
      options.projectTotalSpendCapCents === undefined ? null : options.projectTotalSpendCapCents,
    globalAiKillSwitch: options.globalAiKillSwitch ?? false,
    enforceNetInflowPool: options.enforceNetInflowPool ?? true,
  };
  const ctx: MeteringContext = {
    db,
    clock: options.now ?? (() => Date.now()),
    defaultHoldTtlMs: options.holdTtlMs ?? DEFAULT_HOLD_TTL_MS,
    defaultMarginMultiplier: options.marginMultiplier ?? DEFAULT_MARGIN_MULTIPLIER,
    defaultDemoMode: options.defaultDemoMode ?? false,
    defaultProjectLimits,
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
    markHoldDispatched(holdId) {
      return db.transaction(() => markHoldDispatchedInTx(ctx, holdId));
    },
    settleHold(holdId, usage) {
      return db.transaction(() => settleHoldInTx(ctx, holdId, usage));
    },
    releaseHold(holdId) {
      return db.transaction(() => releaseHoldInTx(ctx, holdId));
    },
    reconcileStaleHolds(nowOverride) {
      return db.transaction(() => reconcileStaleHoldsInTx(ctx, nowOverride));
    },
    reconcileUnresolvedHold(holdId, authoritativeCostMicroUsd, reconcileOptions) {
      return db.transaction(() =>
        reconcileUnresolvedHoldInTx(ctx, holdId, authoritativeCostMicroUsd, reconcileOptions),
      );
    },
    reconcileOpeningBalance(input) {
      return db.transaction(() => reconcileOpeningBalanceInTx(ctx, input));
    },
    grantTopUpCredits(input) {
      return db.transaction(() => grantTopUpInTx(ctx, input));
    },
    applySubscriptionChange(input) {
      return db.transaction(() => applySubscriptionChangeInTx(ctx, input));
    },
    applyRefundClawback(input) {
      return db.transaction(() => applyRefundClawbackInTx(ctx, input));
    },
    applyDisputeEvent(input) {
      return db.transaction(() => applyDisputeEventInTx(ctx, input));
    },
    getProjectSpendSummary() {
      return db.transaction(() =>
        computeProjectSpendSummary(db, ctx.clock(), ctx.defaultProjectLimits),
      );
    },
    setProjectSpendLimits(limits) {
      return db.transaction(() => {
        const current = readProjectSpendLimits(db, ctx.defaultProjectLimits);
        writeProjectSpendLimits(
          db,
          {
            projectDailySpendCapCents:
              limits.projectDailySpendCapCents !== undefined
                ? limits.projectDailySpendCapCents
                : current.projectDailySpendCapCents,
            projectTotalSpendCapCents:
              limits.projectTotalSpendCapCents !== undefined
                ? limits.projectTotalSpendCapCents
                : current.projectTotalSpendCapCents,
            globalAiKillSwitch:
              limits.globalAiKillSwitch !== undefined
                ? limits.globalAiKillSwitch
                : current.globalAiKillSwitch,
            enforceNetInflowPool:
              limits.enforceNetInflowPool !== undefined
                ? limits.enforceNetInflowPool
                : current.enforceNetInflowPool,
          },
          ctx.clock(),
        );
        return computeProjectSpendSummary(db, ctx.clock(), ctx.defaultProjectLimits);
      });
    },
    listAuditEvents(auditOptions) {
      return listAuditEvents(db, auditOptions);
    },
    findUserIdByStripeIdentifiers(input) {
      const byPaymentRef = findUserIdByPaymentRef(db, [
        input.paymentIntentId,
        input.chargeId,
        input.invoiceId,
        input.checkoutSessionId,
      ]);
      if (byPaymentRef) {
        return byPaymentRef;
      }
      if (input.disputeId || input.chargeId) {
        const byDispute = findUserIdByDisputeOrCharge(db, {
          disputeId: input.disputeId,
          chargeId: input.chargeId,
        });
        if (byDispute) {
          return byDispute;
        }
      }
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
    recordPaymentReference(input) {
      db.transaction(() => {
        recordBillingPaymentRef(db, {
          refId: input.refId,
          refType: input.refType,
          userId: input.userId,
          customerId: input.customerId,
          createdAt: ctx.clock(),
        });
      });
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
