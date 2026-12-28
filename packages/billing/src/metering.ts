// spec/billingQuota.md, "Story: Meter credits safely without overspend"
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
  type PaidSubscriptionTier,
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
  hasLostDispute,
  insertProjectSpendEntry,
  listAuditEvents,
  readCustomerOwnRoomCents,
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
import {
  capAllowance,
  effectiveTier,
  FIRST_PAYMENT_FAILED,
  ensurePlanSchema,
  getEarlierPayment,
  getPayment,
  getPlan,
  getSavedPayment,
  isDeadAtStripe,
  isFullyRefunded,
  isPlanPaid,
  isPlanRunning,
  listPlanPayments,
  listPlans,
  mapStripeSubscriptionStatus,
  pickCurrentPlan,
  planPaidThrough,
  readFirstPayment,
  savePayment,
  savePlan,
  tierRank,
  type PlanPaymentRecord,
  type PlanRecord,
} from "./plans.ts";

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
  wallet_only: z.number().optional(),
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
  readonly paymentKey?: string | null;
  readonly subscriptionId?: string | null;
  readonly kind: "plan" | "topup" | null;
  readonly isFullRefund: boolean;
  readonly eventId?: string;
}

export interface ApplyRefundClawbackResult {
  readonly applied: boolean;
  readonly deltaRefundCents: number;
  readonly monthlyClawedBack: number;
  readonly topupClawedBack: number;
  readonly entitlementRevoked: boolean;
  readonly summary: CreditSummary;
  readonly ownerNotes: readonly string[];
}

export interface ApplyDisputeEventInput {
  readonly userId: string;
  readonly disputeId: string;
  readonly chargeId: string | null;
  readonly amountCents: number;
  readonly action: "open" | "reinstated" | "won" | "lost";
  readonly statusLabel?: string;
  readonly paymentKey?: string | null;
  readonly subscriptionId?: string | null;
  readonly kind?: "plan" | "topup" | null;
  readonly eventId?: string;
}

export interface ApplyDisputeEventResult {
  readonly applied: boolean;
  readonly staleIgnored: boolean;
  readonly disputeFrozen: boolean;
  readonly summary: CreditSummary;
}

export interface PlanNoticeInput {
  readonly userId: string;
  readonly subscriptionId: string;
  readonly customerId: string | null;
  readonly tier: PaidSubscriptionTier | null;
  readonly labelTier: PaidSubscriptionTier | null;
  readonly stripeStatus: string;
  readonly seatCount: number;
  readonly periodStart: number;
  readonly periodEnd: number;
  readonly cancelAtPeriodEnd: boolean;
  readonly isFirstNotice: boolean;
  readonly occurredAt: number;
  readonly eventId: string;
}

export interface PlanPaymentInput {
  readonly userId: string;
  readonly paymentKey: string;
  readonly subscriptionId: string;
  readonly customerId: string | null;
  readonly tier: PaidSubscriptionTier;
  readonly amountCents: number;
  readonly credits: number;
  readonly netInflowCents: number;
  readonly isUpgrade: boolean;
  readonly periodStart: number;
  readonly periodEnd: number;
  readonly periodIsEstimate: boolean;
  readonly stripeObjectId: string;
  readonly fundingBasis: StripeFundingBasis;
  readonly fundingMetadata: Readonly<Record<string, unknown>>;
  readonly eventId: string;
}

export interface PlanPaymentFailedInput {
  readonly userId: string;
  readonly subscriptionId: string;
  readonly customerId: string | null;
  readonly invoicePaymentKey: string | null;
  readonly reason: string | null;
  readonly labelTier: PaidSubscriptionTier | null;
  readonly eventId: string;
}

export interface PlanChangeOutcome {
  readonly handled: boolean;
  readonly ownerNotes: readonly string[];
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
  readonly amountCents?: number;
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
  recordPlanNotice(input: PlanNoticeInput): PlanChangeOutcome;
  recordPlanPayment(input: PlanPaymentInput): PlanChangeOutcome;
  recordPlanPaymentFailed(input: PlanPaymentFailedInput): PlanChangeOutcome;
  holdTierUntil(subscriptionId: string, tier: PaidSubscriptionTier, until: number): void;
  recordCollectionStopped(subscriptionId: string): string;
  listRunningPlans(userId: string): readonly PlanRecord[];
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
    readonly paymentKey?: string | null;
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
    walletOnly: parsed.wallet_only === 1,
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

function hasConfirmedGrantSince(db: DbStore, userId: string, since: number): boolean {
  const row = db.get<{ readonly id: string }>(
    `SELECT id FROM credit_ledger
     WHERE user_id = ?
       AND entry_type = 'monthly_grant'
       AND credits_delta > 0
       AND idempotency_key LIKE 'stripe:%'
       AND created_at >= ?
     LIMIT 1`,
    [userId, Math.max(0, since)],
  );
  return Boolean(row);
}

export function hasConfirmedPaidEntitlement(
  db: DbStore,
  subscription: SubscriptionRecord | null,
  options: { readonly isDemo?: boolean; readonly now?: number } = {},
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
  const plan = subscription.stripeSubscriptionId
    ? getPlan(db, subscription.stripeSubscriptionId)
    : null;
  if (plan) {
    return isPlanPaid(db, plan, options.now ?? Date.now());
  }
  return hasConfirmedGrantSince(
    db,
    subscription.userId,
    subscription.periodStart - PERIOD_GRANT_CLOCK_SKEW_MS,
  );
}

export function isPaidEntitlementActive(
  db: DbStore,
  userId: string,
  options: { readonly isDemo?: boolean; readonly now?: number } = {},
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

function spendMonthStart(subscription: SubscriptionRecord, now: number): number {
  return Math.max(subscription.periodStart, now - 31 * DAY_MS);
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

function describePlans(
  db: DbStore,
  subscription: SubscriptionRecord,
  now: number,
): Pick<CreditSummary, "nextTier" | "firstPayment" | "secondPlanTier" | "secondPlanNeedsHelp"> {
  const plans = listPlans(db, subscription.userId);
  const current = plans.find((plan) => plan.subscriptionId === subscription.stripeSubscriptionId);
  const second = plans.find((plan) => plan !== current && isPlanRunning(plan));
  const isSeparateCustomer = Boolean(
    second?.customerId && second.customerId !== subscription.stripeCustomerId,
  );
  return {
    firstPayment: current ? readFirstPayment(current) : null,
    secondPlanNeedsHelp: isSeparateCustomer,
    nextTier: current && effectiveTier(current, now) !== current.tier ? current.tier : null,
    secondPlanTier: second?.tier ?? null,
  };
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
    now,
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
  const walletUsable =
    !userIsDemo &&
    !subscription.disputeFrozen &&
    topupRemaining >= getLaneReservationFloor("fast");
  const paidAiActive = paidEntitlementActive || walletUsable;
  const spendableCredits = paidEntitlementActive ? totalRemaining : walletUsable ? topupRemaining : 0;
  const availableCredits = Math.max(0, spendableCredits - activeHoldsCredits);
  const demoActive = userIsDemo || ctx.defaultDemoMode;
  const billingMode: BillingMode = demoActive ? "demo_sandbox" : "stripe_live";
  const monthlySpendCents = getPeriodSpendCents(
    ctx.db,
    subscription.userId,
    spendMonthStart(subscription, now),
  );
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
    paidAiActive,
    ...describePlans(ctx.db, subscription, now),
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
  const summary = buildCreditSummary(ctx, subscription, balance, now, userIsDemo);
  const paidEntitlementActive = summary.paidEntitlementActive === true;
  const walletOnly = !paidEntitlementActive && !isOwnInference && summary.paidAiActive === true;
  const freeOwnInferenceAllowed =
    holdOptions.allowFreeOwnInference === true &&
    isOwnInference &&
    subscription.tier === "free" &&
    (subscription.status === "active" || subscription.status === "canceled");
  if (!paidEntitlementActive && !walletOnly && !freeOwnInferenceAllowed) {
    throw new BillingError(
      "PAID_PLAN_REQUIRED",
      "An active paid Pro or Scale subscription with confirmed payment is required.",
      402,
    );
  }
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
      !walletOnly &&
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
      assertProjectSpendAllowance(ctx.db, now, requiredCredits, ctx.defaultProjectLimits, userId);
    }
  }

  const rawTtl = holdOptions.ttlMs ?? ctx.defaultHoldTtlMs;
  const ttlMs = Number.isFinite(rawTtl) ? Math.max(1_000, Math.floor(rawTtl)) : ctx.defaultHoldTtlMs;
  const holdId = `hold_${randomUUID()}`;
  const expiresAt = now + ttlMs;
  ctx.db.run(
    `INSERT INTO credit_holds (
      id, user_id, workspace_id, reserved_credits, lane, expires_at, settled_at, wallet_only
    ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
    [holdId, userId, workspaceId, requiredCredits, lane, expiresAt, walletOnly ? 1 : 0],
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
            dispatched_at, settled_at, unresolved_exposure_cents, wallet_only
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
    hold.walletOnly || (!userIsDemo && subscription.tier === "free") ? 0 : balance.monthlyAllowance;
  const monthlyRemaining = Math.max(0, effectiveMonthlyAllowance - balance.monthlyUsed);
  const topupRemaining = Math.max(0, balance.topupRemaining);
  const otherActiveHolds = getOtherActiveHoldsTotal(ctx.db, hold.userId, hold.id, now);
  const walletCapacity = Math.max(0, monthlyRemaining + topupRemaining - otherActiveHolds);
  const monthlySpendCapCents = getMonthlySpendCapInTx(ctx.db, hold.userId);
  const periodSpendCents =
    monthlySpendCapCents !== null
      ? getPeriodSpendCents(ctx.db, hold.userId, spendMonthStart(subscription, now))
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
            dispatched_at, settled_at, unresolved_exposure_cents, wallet_only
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
      hold.walletOnly || (!userIsDemo && subscription.tier === "free") ? 0 : balance.monthlyAllowance;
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

function describePlan(plan: PlanRecord, tier: SubscriptionTier = plan.tier): string {
  const definition = getTierDefinition(tier);
  return `${definition.displayName} (${plan.subscriptionId}, ${formatUsdCents(definition.priceMonthlyUsdCents)} a month)`;
}

function applyUnusedPlanPayments(
  ctx: MeteringContext,
  plan: PlanRecord,
  start: { readonly allowance: number; readonly used: number },
  now: number,
): { readonly plan: PlanRecord; readonly allowance: number; readonly used: number } {
  let { allowance, used } = start;
  let creditPeriodStart = plan.creditPeriodStart;
  const unused = listPlanPayments(ctx.db, plan.subscriptionId).filter(
    (payment) => payment.amountCents > 0 && !payment.applied && !isFullyRefunded(payment),
  );
  const newestMonthStart = unused
    .filter((payment) => !payment.isUpgrade)
    .reduce((newest, payment) => Math.max(newest, payment.periodStart), creditPeriodStart);
  for (const payment of unused) {
    savePayment(ctx.db, { ...payment, applied: true });
    const lapsed = payment.periodStart + DAY_MS < newestMonthStart;
    const credits = payment.credits - payment.creditsTaken;
    if (lapsed || credits <= 0) {
      continue;
    }
    const granted = insertLedgerRow(ctx.db, {
      userId: plan.userId,
      workspaceId: null,
      entryType: "monthly_grant",
      creditsDelta: credits,
      bucket: "monthly",
      provider: null,
      modelId: null,
      costMicroUsd: 0,
      idempotencyKey: payment.paymentKey,
      createdAt: Math.max(now, payment.periodStart),
    });
    if (!granted) {
      continue;
    }
    if (payment.isUpgrade) {
      allowance = capAllowance(allowance + credits, payment.tier ?? plan.tier);
    } else {
      allowance = credits;
      used = 0;
      creditPeriodStart = payment.periodStart;
    }
  }
  return { plan: { ...plan, creditPeriodStart }, allowance, used };
}

function refreshPlanInTx(ctx: MeteringContext, userId: string): readonly string[] {
  const now = ctx.clock();
  const { subscription, balance } = ensureAccountInTx(ctx, userId);
  const plans = listPlans(ctx.db, userId);
  const best = pickCurrentPlan(ctx.db, plans, subscription.stripeSubscriptionId, now);
  const previous = plans.find((plan) => plan.subscriptionId === subscription.stripeSubscriptionId);

  if (previous && previous.subscriptionId !== best?.subscriptionId) {
    savePlan(ctx.db, {
      ...previous,
      monthlyAllowance: balance.monthlyAllowance,
      monthlyUsed: balance.monthlyUsed,
    });
  }
  if (!best) {
    if (plans.length > 0) {
      ctx.db.run(
        `UPDATE subscriptions
         SET tier = 'free', status = 'canceled', stripe_subscription_id = NULL,
             seat_count = 1, cancel_at_period_end = 0
         WHERE user_id = ?`,
        [userId],
      );
      ctx.db.run(
        `UPDATE credit_balances SET monthly_allowance = 0, monthly_used = 0, updated_at = ? WHERE user_id = ?`,
        [now, userId],
      );
    }
    return [];
  }

  const isSamePlan = best.subscriptionId === subscription.stripeSubscriptionId;
  const applied = applyUnusedPlanPayments(
    ctx,
    best,
    isSamePlan
      ? { allowance: balance.monthlyAllowance, used: balance.monthlyUsed }
      : { allowance: best.monthlyAllowance, used: best.monthlyUsed },
    now,
  );
  const current = savePlan(ctx.db, applied.plan);
  const paidTier = effectiveTier(current, now);
  const tier = readFirstPayment(current) === null ? paidTier : "free";
  const wasLowered = isSamePlan && tierRank(paidTier) < tierRank(subscription.tier);
  const allowance = wasLowered ? capAllowance(applied.allowance, paidTier) : applied.allowance;

  ctx.db.run(
    `UPDATE subscriptions
     SET tier = ?, status = ?, stripe_customer_id = COALESCE(?, stripe_customer_id),
         stripe_subscription_id = ?, seat_count = ?, period_start = ?, period_end = ?,
         cancel_at_period_end = ?
     WHERE user_id = ?`,
    [
      tier,
      mapStripeSubscriptionStatus(current.stripeStatus),
      current.customerId,
      current.subscriptionId,
      current.seatCount,
      current.periodStart,
      current.periodEnd,
      current.cancelAtPeriodEnd ? 1 : 0,
      userId,
    ],
  );
  ctx.db.run(
    `UPDATE credit_balances
     SET monthly_allowance = ?, monthly_used = ?, reset_at = ?, updated_at = ?
     WHERE user_id = ?`,
    [allowance, Math.min(applied.used, allowance), current.periodEnd, now, userId],
  );
  return noteSecondPlans(ctx, current, now);
}

function noteSecondPlans(
  ctx: MeteringContext,
  current: PlanRecord,
  now: number,
): readonly string[] {
  const notes: string[] = [];
  for (const other of listPlans(ctx.db, current.userId)) {
    if (
      other.subscriptionId === current.subscriptionId ||
      !isPlanRunning(other) ||
      other.secondNotedAt !== null
    ) {
      continue;
    }
    const note = `One customer (${current.customerId ?? "no customer id"}) pays for two plans. Kept: ${describePlan(current)}. Also charging: ${describePlan(other)}. Nothing was cancelled or refunded. Please cancel or refund the second one in Stripe.`;
    savePlan(ctx.db, { ...other, secondNotedAt: now });
    recordOwnerNote(ctx, "second_plan_running", current.userId, note, {
      keptSubscriptionId: current.subscriptionId,
      keptTier: current.tier,
      otherSubscriptionId: other.subscriptionId,
      otherTier: other.tier,
      otherCustomerId: other.customerId,
    });
    notes.push(note);
  }
  return notes;
}

function recordOwnerNote(
  ctx: MeteringContext,
  eventType: string,
  userId: string,
  note: string,
  details: Readonly<Record<string, unknown>>,
): void {
  recordAuditEvent(ctx.db, {
    eventType,
    userId,
    workspaceId: null,
    holdId: null,
    payload: { note, ...details },
    createdAt: ctx.clock(),
  });
}

function closeForLostDispute(ctx: MeteringContext, plan: PlanRecord, eventId: string): PlanRecord {
  return hasLostDispute(ctx.db, plan.userId) && plan.closed !== "ended"
    ? { ...plan, closed: "dispute_lost", stopEventId: plan.stopEventId ?? eventId }
    : plan;
}

function recordPlanNoticeInTx(ctx: MeteringContext, input: PlanNoticeInput): PlanChangeOutcome {
  ensureAccountInTx(ctx, input.userId);
  const existing = getPlan(ctx.db, input.subscriptionId);
  const hasEnded = isDeadAtStripe(input.stripeStatus);
  const isStale =
    existing !== null &&
    !hasEnded &&
    (existing.closed === "ended" ||
      input.occurredAt < existing.lastEventAt ||
      (input.isFirstNotice && existing.lastEventAt > 0) ||
      (input.stripeStatus === "incomplete" && planPaidThrough(ctx.db, existing) > 0) ||
      (existing.lastEventAt > 0 && input.periodStart < existing.periodStart));
  if (isStale) {
    return { handled: true, ownerNotes: [] };
  }
  const tier = input.tier ?? existing?.tier ?? input.labelTier;
  if (!tier && !hasEnded) {
    return { handled: false, ownerNotes: [] };
  }
  const next: PlanRecord = {
    ...(existing ?? newPlanRecord(input)),
    userId: input.userId,
    customerId: input.customerId ?? existing?.customerId ?? null,
    tier: tier ?? "pro",
    stripeStatus:
      input.stripeStatus === "incomplete" && existing?.stripeStatus === FIRST_PAYMENT_FAILED
        ? FIRST_PAYMENT_FAILED
        : input.stripeStatus,
    seatCount: input.seatCount,
    ...(hasEnded ? {} : { periodStart: input.periodStart, periodEnd: input.periodEnd }),
    cancelAtPeriodEnd: input.cancelAtPeriodEnd,
    lastEventAt: Math.max(existing?.lastEventAt ?? 0, input.occurredAt),
    ...(hasEnded ? { closed: "ended" as const } : {}),
  };
  savePlan(ctx.db, closeForLostDispute(ctx, next, input.eventId));
  return { handled: true, ownerNotes: refreshPlanInTx(ctx, input.userId) };
}

function newPlanRecord(input: {
  readonly userId: string;
  readonly subscriptionId: string;
  readonly customerId: string | null;
  readonly periodStart: number;
  readonly periodEnd: number;
}): PlanRecord {
  return {
    subscriptionId: input.subscriptionId,
    userId: input.userId,
    customerId: input.customerId,
    tier: "pro",
    stripeStatus: "active",
    seatCount: 1,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    cancelAtPeriodEnd: false,
    lastEventAt: 0,
    paidThrough: 0,
    closed: null,
    tierOverride: null,
    overrideUntil: 0,
    monthlyAllowance: 0,
    monthlyUsed: 0,
    creditPeriodStart: 0,
    stopEventId: null,
    collectionStoppedAt: null,
    secondNotedAt: null,
  };
}

function recordFundingInTx(
  ctx: MeteringContext,
  input: {
    readonly userId: string;
    readonly paymentKey: string;
    readonly kind: "subscription" | "topup";
    readonly netInflowCents: number;
    readonly credits: number;
    readonly stripeObjectId: string | null;
    readonly fundingBasis?: StripeFundingBasis;
    readonly details: Readonly<Record<string, unknown>>;
  },
): void {
  const inserted = insertProjectSpendEntry(ctx.db, {
    entryType: "net_inflow",
    amountCents: input.netInflowCents,
    userId: input.userId,
    stripeObjectId: input.stripeObjectId,
    fundingBasis: input.fundingBasis ?? null,
    idempotencyKey: `inflow:${input.paymentKey}`,
    createdAt: ctx.clock(),
  });
  if (inserted && input.fundingBasis) {
    recordAuditEvent(ctx.db, {
      eventType: "stripe_funding_grant",
      userId: input.userId,
      workspaceId: null,
      holdId: null,
      payload: {
        kind: input.kind,
        fundingBasis: input.fundingBasis,
        netInflowCents: input.netInflowCents,
        creditsGranted: input.credits,
        stripeObjectId: input.stripeObjectId,
        ...input.details,
      },
      createdAt: ctx.clock(),
    });
  }
}

function recordPlanPaymentInTx(ctx: MeteringContext, input: PlanPaymentInput): PlanChangeOutcome {
  const now = ctx.clock();
  const { subscription } = ensureAccountInTx(ctx, input.userId);
  recordFundingInTx(ctx, {
    userId: input.userId,
    paymentKey: input.paymentKey,
    kind: "subscription",
    netInflowCents: input.netInflowCents,
    credits: input.credits,
    stripeObjectId: input.stripeObjectId,
    fundingBasis: input.fundingBasis,
    details: { tier: input.tier, ...input.fundingMetadata },
  });

  const earlier = getPayment(ctx.db, input.paymentKey);
  const isNewPayment = earlier === null || earlier.amountCents === 0;
  const payment = savePayment(ctx.db, {
    paymentKey: input.paymentKey,
    userId: input.userId,
    kind: "plan",
    subscriptionId: input.subscriptionId,
    tier: input.tier,
    amountCents: isNewPayment ? input.amountCents : earlier.amountCents,
    credits: isNewPayment ? input.credits : earlier.credits,
    netCents: isNewPayment ? input.netInflowCents : earlier.netCents,
    isUpgrade: input.isUpgrade,
    periodStart: isNewPayment || !input.periodIsEstimate ? input.periodStart : earlier.periodStart,
    periodEnd: isNewPayment || !input.periodIsEstimate ? input.periodEnd : earlier.periodEnd,
    refundedCents: earlier?.refundedCents ?? 0,
    creditsTaken: earlier?.creditsTaken ?? 0,
    applied: isNewPayment ? false : earlier.applied,
    createdAt: earlier?.createdAt ?? now,
  });

  const existing = getPlan(ctx.db, input.subscriptionId);
  const base = existing ?? newPlanRecord(input);
  const isLatestPeriod = payment.periodEnd + DAY_MS >= base.periodEnd;
  const reopens =
    isNewPayment && base.closed === "refunded" && !isFullyRefunded(payment) && isLatestPeriod;
  savePlan(
    ctx.db,
    closeForLostDispute(
      ctx,
      {
        ...base,
        userId: input.userId,
        customerId: input.customerId ?? base.customerId,
        tier: existing && existing.lastEventAt > 0 ? existing.tier : input.tier,
        stripeStatus:
          isDeadAtStripe(base.stripeStatus) || !isLatestPeriod || !isNewPayment
            ? base.stripeStatus
            : "active",
        ...(base.lastEventAt === 0 && isLatestPeriod && !input.isUpgrade
          ? { periodStart: payment.periodStart, periodEnd: payment.periodEnd }
          : {}),
        ...(earlier?.applied && base.creditPeriodStart === earlier.periodStart
          ? { creditPeriodStart: payment.periodStart }
          : {}),
        ...(reopens ? { closed: null, stopEventId: null, collectionStoppedAt: null } : {}),
      },
      input.eventId,
    ),
  );

  const notes = [...refreshPlanInTx(ctx, input.userId)];
  if (payment.refundedCents > 0) {
    notes.push(
      ...takeBackCreditsInTx(ctx, getPayment(ctx.db, input.paymentKey) ?? payment, input.eventId)
        .ownerNotes,
    );
  }
  if (isNewPayment && subscription.disputeFrozen) {
    notes.push(notePaymentWhileFrozen(ctx, input.userId, input.paymentKey, input.amountCents));
  } else if (isNewPayment && base.closed === "ended" && !isFullyRefunded(payment)) {
    const note = `${formatUsdCents(input.amountCents)} was paid for ${input.subscriptionId}, but that plan has already ended. The customer got no credit for it. Please refund it in Stripe.`;
    recordOwnerNote(ctx, "payment_after_end", input.userId, note, {
      paymentKey: input.paymentKey,
      subscriptionId: input.subscriptionId,
      amountCents: input.amountCents,
    });
    notes.push(note);
  }
  const kept = selectSubscription(ctx.db, input.userId)?.stripeSubscriptionId;
  if (isNewPayment && base.closed !== "ended" && kept && kept !== input.subscriptionId) {
    const note = `${formatUsdCents(input.amountCents)} was paid for a second plan (${input.subscriptionId}). The customer keeps ${kept}. Please refund the second payment in Stripe.`;
    recordOwnerNote(ctx, "second_plan_paid", input.userId, note, {
      paymentKey: input.paymentKey,
      keptSubscriptionId: kept,
      otherSubscriptionId: input.subscriptionId,
      amountCents: input.amountCents,
    });
    notes.push(note);
  }
  return { handled: true, ownerNotes: notes };
}

function notePaymentWhileFrozen(
  ctx: MeteringContext,
  userId: string,
  paymentKey: string,
  amountCents: number,
): string {
  const note = `A frozen customer paid ${formatUsdCents(amountCents)} (${paymentKey}). The account stays frozen. If this is the disputed payment, the bank already took it back. If not, please decide on a refund in Stripe.`;
  recordOwnerNote(ctx, "payment_while_frozen", userId, note, { paymentKey, amountCents });
  return note;
}

function recordPlanPaymentFailedInTx(
  ctx: MeteringContext,
  input: PlanPaymentFailedInput,
): PlanChangeOutcome {
  const now = ctx.clock();
  ensureAccountInTx(ctx, input.userId);
  const wasPaidLater =
    input.invoicePaymentKey !== null &&
    (getPayment(ctx.db, input.invoicePaymentKey)?.amountCents ?? 0) > 0;
  if (wasPaidLater || input.reason === "subscription_update") {
    return { handled: true, ownerNotes: [] };
  }
  const existing = getPlan(ctx.db, input.subscriptionId);
  const isFirstPayment = input.reason === "subscription_create";
  if (existing && (existing.closed !== null || (isFirstPayment && planPaidThrough(ctx.db, existing) > 0))) {
    return { handled: true, ownerNotes: [] };
  }
  savePlan(ctx.db, {
    ...(existing ?? {
      ...newPlanRecord({ ...input, periodStart: now, periodEnd: now + BILLING_PERIOD_MS }),
      tier: input.labelTier ?? "pro",
    }),
    stripeStatus: isFirstPayment ? FIRST_PAYMENT_FAILED : "past_due",
  });
  return { handled: true, ownerNotes: refreshPlanInTx(ctx, input.userId) };
}

interface TakenBack {
  readonly unspentCredits: number;
  readonly ownerNotes: readonly string[];
}

function takeBackCreditsInTx(
  ctx: MeteringContext,
  payment: PlanPaymentRecord,
  eventId: string,
): TakenBack {
  const now = ctx.clock();
  const { balance, subscription } = ensureAccountInTx(ctx, payment.userId);
  const isFull = isFullyRefunded(payment);
  const target = isFull
    ? payment.credits
    : Math.min(
        payment.credits,
        Math.round((payment.credits * payment.refundedCents) / Math.max(1, payment.amountCents)),
      );
  const due = Math.max(0, target - payment.creditsTaken);
  savePayment(ctx.db, { ...payment, creditsTaken: Math.max(target, payment.creditsTaken) });

  if (payment.kind === "topup") {
    const taken = Math.min(due, Math.max(0, balance.topupRemaining));
    if (taken > 0) {
      ctx.db.run(
        `UPDATE credit_balances SET topup_remaining = topup_remaining - ?, updated_at = ? WHERE user_id = ?`,
        [taken, now, payment.userId],
      );
      insertTakenBackRow(ctx, payment, target, taken);
    }
    return { unspentCredits: taken, ownerNotes: [] };
  }

  const plan = payment.subscriptionId ? getPlan(ctx.db, payment.subscriptionId) : null;
  if (!plan) {
    return { unspentCredits: 0, ownerNotes: [] };
  }
  let unspentCredits = payment.applied ? 0 : due;
  const isCurrentCredit =
    payment.applied && payment.periodStart + DAY_MS >= plan.creditPeriodStart;
  if (isCurrentCredit && due > 0) {
    const isCurrentPlan = plan.subscriptionId === subscription.stripeSubscriptionId;
    const held = isCurrentPlan
      ? { allowance: balance.monthlyAllowance, used: balance.monthlyUsed }
      : { allowance: plan.monthlyAllowance, used: plan.monthlyUsed };
    const taken = Math.min(due, Math.max(0, held.allowance - held.used));
    if (taken > 0 && isCurrentPlan) {
      ctx.db.run(
        `UPDATE credit_balances SET monthly_allowance = monthly_allowance - ?, updated_at = ? WHERE user_id = ?`,
        [taken, now, payment.userId],
      );
    } else if (taken > 0) {
      savePlan(ctx.db, { ...plan, monthlyAllowance: plan.monthlyAllowance - taken });
    }
    insertTakenBackRow(ctx, payment, target, taken);
    unspentCredits = taken;
  }
  return {
    unspentCredits,
    ownerNotes: isFull ? closeRefundedPlanInTx(ctx, payment, eventId) : [],
  };
}

function insertTakenBackRow(
  ctx: MeteringContext,
  payment: PlanPaymentRecord,
  target: number,
  taken: number,
): void {
  if (taken <= 0) {
    return;
  }
  insertLedgerRow(ctx.db, {
    userId: payment.userId,
    workspaceId: null,
    entryType: "refund",
    creditsDelta: -taken,
    bucket: payment.kind === "topup" ? "topup" : "monthly",
    provider: "stripe",
    modelId: null,
    costMicroUsd: 0,
    idempotencyKey: `stripe:taken_back:${payment.paymentKey}:${String(target)}`,
    createdAt: ctx.clock(),
  });
}

function closeRefundedPlanInTx(
  ctx: MeteringContext,
  payment: PlanPaymentRecord,
  eventId: string,
): readonly string[] {
  const plan = payment.subscriptionId ? getPlan(ctx.db, payment.subscriptionId) : null;
  if (!plan || plan.closed !== null) {
    return [];
  }
  const kept = listPlanPayments(ctx.db, plan.subscriptionId).filter(
    (item) => item.paymentKey !== payment.paymentKey && !isFullyRefunded(item),
  );
  const isLaterMonthPaid =
    kept.some((item) => item.periodEnd > payment.periodEnd + DAY_MS) ||
    plan.paidThrough > payment.periodEnd + 5 * DAY_MS;
  if (isLaterMonthPaid) {
    return [];
  }
  const keptThisMonth = kept.filter((item) => item.periodEnd + DAY_MS >= payment.periodEnd);
  const isOldMonthPaid =
    payment.isUpgrade &&
    plan.paidThrough + DAY_MS >= payment.periodEnd &&
    !listPlanPayments(ctx.db, plan.subscriptionId).some((item) => !item.isUpgrade);
  if (keptThisMonth.length === 0 && !isOldMonthPaid) {
    savePlan(ctx.db, { ...plan, closed: "refunded", stopEventId: eventId });
    const note = `${describePlan(plan)} was refunded in full, so it ended here. Stripe is asked to stop future charges for it.`;
    recordOwnerNote(ctx, "plan_refunded", payment.userId, note, {
      subscriptionId: plan.subscriptionId,
      paymentKey: payment.paymentKey,
    });
    return [note, ...refreshPlanInTx(ctx, payment.userId)];
  }
  if (payment.isUpgrade) {
    const base = keptThisMonth.filter((item) => !item.isUpgrade).at(-1);
    savePlan(ctx.db, {
      ...plan,
      tierOverride: base?.tier ?? "pro",
      overrideUntil: plan.periodEnd,
    });
  }
  const keptCents = keptThisMonth.reduce((sum, item) => sum + item.amountCents - item.refundedCents, 0);
  const note = payment.isUpgrade
    ? `The payment for moving to Scale (${plan.subscriptionId}) was refunded, so the customer is back on Pro until the month ends. The plan renews at ${formatUsdCents(getTierDefinition(plan.tier).priceMonthlyUsdCents)} a month.`
    : `One payment for ${describePlan(plan)} was refunded, but ${formatUsdCents(keptCents)} for the same month was kept, so the plan stays on. Refund that too if the plan should end.`;
  recordOwnerNote(ctx, "plan_partly_refunded", payment.userId, note, {
    subscriptionId: plan.subscriptionId,
    paymentKey: payment.paymentKey,
    keptCents,
  });
  return [note, ...refreshPlanInTx(ctx, payment.userId)];
}

function applyRefundClawbackInTx(
  ctx: MeteringContext,
  input: ApplyRefundClawbackInput,
): ApplyRefundClawbackResult {
  const now = ctx.clock();
  const eventId = input.eventId ?? `refund:${input.chargeId}`;
  const before = ensureAccountInTx(ctx, input.userId);
  const cumulative =
    Number.isFinite(input.cumulativeRefundedCents) && input.cumulativeRefundedCents > 0
      ? Math.floor(input.cumulativeRefundedCents)
      : 0;
  const deltaRefundCents = Math.max(
    0,
    cumulative - getAlreadyRefundedCentsForCharge(ctx.db, input.chargeId),
  );
  const payment = findRefundedPayment(ctx, input);
  const ownerNotes: string[] = [];
  let unspentNetCents = 0;

  if (payment && (deltaRefundCents > 0 || input.isFullRefund)) {
    const refundedCents = input.isFullRefund
      ? Math.max(payment.amountCents, payment.refundedCents + deltaRefundCents)
      : payment.refundedCents + deltaRefundCents;
    const taken = takeBackCreditsInTx(
      ctx,
      savePayment(ctx.db, { ...payment, refundedCents }),
      eventId,
    );
    ownerNotes.push(...taken.ownerNotes);
    unspentNetCents = Math.round(
      (payment.netCents * taken.unspentCredits) / Math.max(1, payment.credits),
    );
  } else if (!payment && deltaRefundCents > 0 && input.kind === "topup") {
    unspentNetCents = takeFromWalletInTx(
      ctx,
      input.userId,
      deltaRefundCents,
      `stripe:refund:${input.chargeId}:${String(cumulative)}`,
    );
  } else if (!payment && deltaRefundCents > 0) {
    ownerNotes.push(noteUnmatchedRefund(ctx, input.userId, input.chargeId, deltaRefundCents));
  }
  if (deltaRefundCents > 0) {
    recordRefundedMoneyInTx(ctx, input, { cumulative, deltaRefundCents, unspentNetCents });
  }

  const after = ensureAccountInTx(ctx, input.userId);
  const monthlyBefore = Math.max(0, before.balance.monthlyAllowance - before.balance.monthlyUsed);
  const monthlyAfter = Math.max(0, after.balance.monthlyAllowance - after.balance.monthlyUsed);
  const entitlementRevoked = before.subscription.tier !== "free" && after.subscription.tier === "free";
  return {
    applied: deltaRefundCents > 0 || entitlementRevoked,
    deltaRefundCents,
    monthlyClawedBack: Math.max(0, monthlyBefore - monthlyAfter),
    topupClawedBack: Math.max(0, before.balance.topupRemaining - after.balance.topupRemaining),
    entitlementRevoked,
    summary: buildCreditSummary(ctx, after.subscription, after.balance, now),
    ownerNotes,
  };
}

function recordRefundedMoneyInTx(
  ctx: MeteringContext,
  input: Pick<ApplyRefundClawbackInput, "userId" | "chargeId">,
  refund: {
    readonly cumulative: number;
    readonly deltaRefundCents: number;
    readonly unspentNetCents: number;
  },
): void {
  const now = ctx.clock();
  const customerCents = Math.min(
    refund.deltaRefundCents,
    refund.unspentNetCents,
    Math.max(0, readCustomerOwnRoomCents(ctx.db, input.userId, now)),
  );
  const key = `stripe:refund_pool:${input.chargeId}:${String(refund.cumulative)}`;
  const parts = [
    { userId: input.userId, cents: customerCents, idempotencyKey: `${key}:customer` },
    {
      userId: null,
      cents: refund.deltaRefundCents - customerCents,
      idempotencyKey: `${key}:owner_cost`,
    },
  ];
  for (const part of parts.filter((item) => item.cents > 0)) {
    insertProjectSpendEntry(ctx.db, {
      entryType: "refund_clawback",
      amountCents: -part.cents,
      userId: part.userId,
      stripeObjectId: input.chargeId,
      idempotencyKey: part.idempotencyKey,
      createdAt: now,
    });
  }
}

function findRefundedPayment(
  ctx: MeteringContext,
  input: {
    readonly userId: string;
    readonly chargeId?: string | null;
    readonly paymentKey?: string | null;
    readonly subscriptionId?: string | null;
    readonly kind?: "plan" | "topup" | null;
  },
): PlanPaymentRecord | null {
  if (!input.paymentKey) {
    const openPlans = listPlans(ctx.db, input.userId).filter((plan) => plan.closed === null);
    const onlyPlan = input.kind === "plan" && openPlans.length === 1 ? openPlans[0] : undefined;
    return onlyPlan ? (listPlanPayments(ctx.db, onlyPlan.subscriptionId).at(-1) ?? null) : null;
  }
  const known =
    getSavedPayment(ctx.db, input.paymentKey) ??
    getEarlierPayment(ctx.db, input.paymentKey, input.chargeId ?? null);
  if (known) {
    return { ...known, subscriptionId: known.subscriptionId ?? input.subscriptionId ?? null };
  }
  return input.kind
    ? {
        paymentKey: input.paymentKey,
        userId: input.userId,
        kind: input.kind,
        subscriptionId: input.subscriptionId ?? null,
        tier: null,
        amountCents: 0,
        credits: 0,
        netCents: 0,
        isUpgrade: false,
        periodStart: 0,
        periodEnd: 0,
        refundedCents: 0,
        creditsTaken: 0,
        applied: false,
        createdAt: ctx.clock(),
      }
    : null;
}

function takeFromWalletInTx(
  ctx: MeteringContext,
  userId: string,
  cents: number,
  ledgerKey: string,
): number {
  const { balance } = ensureAccountInTx(ctx, userId);
  const taken = Math.min(cents, Math.max(0, balance.topupRemaining));
  if (taken <= 0) {
    return 0;
  }
  ctx.db.run(
    `UPDATE credit_balances SET topup_remaining = topup_remaining - ?, updated_at = ? WHERE user_id = ?`,
    [taken, ctx.clock(), userId],
  );
  insertLedgerRow(ctx.db, {
    userId,
    workspaceId: null,
    entryType: "refund",
    creditsDelta: -taken,
    bucket: "topup",
    provider: "stripe",
    modelId: null,
    costMicroUsd: 0,
    idempotencyKey: ledgerKey,
    createdAt: ctx.clock(),
  });
  return taken;
}

function noteUnmatchedRefund(
  ctx: MeteringContext,
  userId: string,
  chargeId: string,
  cents: number,
): string {
  const note = `A refund of ${formatUsdCents(cents)} on ${chargeId} could not be matched to a plan or a top-up. No plan and no credit was changed. Please check this customer.`;
  recordOwnerNote(ctx, "refund_not_matched", userId, note, { chargeId, cents });
  return note;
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
    ctx.db.run(`UPDATE subscriptions SET dispute_frozen = 1 WHERE user_id = ?`, [input.userId]);
    if (input.action === "lost") {
      lockAfterLostDisputeInTx(ctx, input, recordOutcome.alreadyLost);
    }
    const locked = ensureAccountInTx(ctx, input.userId);
    return {
      applied: true,
      staleIgnored: false,
      disputeFrozen: true,
      summary: buildCreditSummary(ctx, locked.subscription, locked.balance, now),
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

function lockAfterLostDisputeInTx(
  ctx: MeteringContext,
  input: ApplyDisputeEventInput,
  alreadyLost: boolean,
): void {
  const eventId = input.eventId ?? `dispute:${input.disputeId}`;
  const cents = Math.max(0, Math.floor(input.amountCents));
  for (const plan of listPlans(ctx.db, input.userId)) {
    if (plan.closed !== "ended") {
      savePlan(ctx.db, {
        ...plan,
        closed: "dispute_lost",
        stopEventId: plan.stopEventId ?? eventId,
      });
    }
  }
  if (!alreadyLost) {
    const payment = findRefundedPayment(ctx, input);
    if (payment) {
      takeBackCreditsInTx(
        ctx,
        savePayment(ctx.db, { ...payment, refundedCents: payment.refundedCents + cents }),
        eventId,
      );
    } else {
      takeFromWalletInTx(ctx, input.userId, cents, `stripe:dispute_lost:${input.disputeId}`);
    }
  }
  refreshPlanInTx(ctx, input.userId);
  ctx.db.run(
    `UPDATE subscriptions
     SET tier = 'free', status = 'canceled', stripe_subscription_id = NULL, cancel_at_period_end = 0
     WHERE user_id = ?`,
    [input.userId],
  );
  ctx.db.run(
    `UPDATE credit_balances SET monthly_allowance = 0, monthly_used = 0, updated_at = ? WHERE user_id = ?`,
    [ctx.clock(), input.userId],
  );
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
    recordFundingInTx(ctx, {
      userId: input.userId,
      paymentKey: input.idempotencyKey,
      kind: "topup",
      netInflowCents: Math.max(0, Math.floor(input.netInflowCents ?? creditsToAdd)),
      credits: creditsToAdd,
      stripeObjectId: input.stripeObjectId ?? null,
      fundingBasis: input.fundingBasis,
      details: input.fundingMetadata ?? {},
    });
  }
  const nextTopup = balance.topupRemaining + creditsToAdd;
  ctx.db.run(
    `UPDATE credit_balances SET topup_remaining = ?, updated_at = ? WHERE user_id = ?`,
    [nextTopup, now, input.userId],
  );
  if (input.amountCents !== undefined) {
    recordTopUpPaymentInTx(ctx, input, creditsToAdd);
  }
  const updated = ensureAccountInTx(ctx, input.userId);
  return {
    granted: true,
    idempotentReplay: false,
    creditsAdded: creditsToAdd,
    summary: buildCreditSummary(ctx, updated.subscription, updated.balance, now),
  };
}

function recordTopUpPaymentInTx(
  ctx: MeteringContext,
  input: GrantTopUpInput,
  credits: number,
): void {
  const now = ctx.clock();
  const refundedEarlier = ctx.db.get<{ readonly refunded_cents: number }>(
    `SELECT refunded_cents FROM billing_payments WHERE payment_key = ?`,
    [input.idempotencyKey],
  );
  const payment = savePayment(ctx.db, {
    paymentKey: input.idempotencyKey,
    userId: input.userId,
    kind: "topup",
    subscriptionId: null,
    tier: null,
    amountCents: input.amountCents ?? credits,
    credits,
    netCents: input.netInflowCents ?? credits,
    isUpgrade: false,
    periodStart: now,
    periodEnd: now,
    refundedCents: Number(refundedEarlier?.refunded_cents ?? 0),
    creditsTaken: 0,
    applied: true,
    createdAt: now,
  });
  if (payment.refundedCents > 0) {
    takeBackCreditsInTx(ctx, payment, input.idempotencyKey);
  }
  if (selectSubscription(ctx.db, input.userId)?.disputeFrozen) {
    notePaymentWhileFrozen(ctx, input.userId, input.idempotencyKey, payment.amountCents);
  }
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

function findUserIdByStripeIdentifiers(
  db: DbStore,
  input: Parameters<CreditMeteringEngine["findUserIdByStripeIdentifiers"]>[0],
): string | null {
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
      `SELECT user_id FROM subscriptions WHERE stripe_subscription_id = ?
       UNION ALL SELECT user_id FROM billing_plans WHERE subscription_id = ? LIMIT 1`,
      [input.stripeSubscriptionId, input.stripeSubscriptionId],
    );
    if (bySub) {
      return bySub.user_id;
    }
  }
  if (input.stripeCustomerId) {
    const byCustomer = db.get<{ readonly user_id: string }>(
      `SELECT user_id FROM subscriptions WHERE stripe_customer_id = ?
       UNION ALL SELECT user_id FROM billing_plans WHERE customer_id = ? LIMIT 1`,
      [input.stripeCustomerId, input.stripeCustomerId],
    );
    if (byCustomer) {
      return byCustomer.user_id;
    }
  }
  return null;
}

export function createCreditMeteringEngine(
  db: DbStore,
  options: CreditMeteringOptions = {},
): CreditMeteringEngine {
  ensureSpendCapsTable(db);
  ensureCostSafetySchema(db);
  ensurePlanSchema(db);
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
    recordPlanNotice(input) {
      return db.transaction(() => recordPlanNoticeInTx(ctx, input));
    },
    recordPlanPayment(input) {
      return db.transaction(() => recordPlanPaymentInTx(ctx, input));
    },
    recordPlanPaymentFailed(input) {
      return db.transaction(() => recordPlanPaymentFailedInTx(ctx, input));
    },
    holdTierUntil(subscriptionId, tier, until) {
      db.transaction(() => {
        const plan = getPlan(db, subscriptionId);
        if (plan) {
          savePlan(db, { ...plan, tierOverride: tier, overrideUntil: until });
        }
      });
    },
    recordCollectionStopped(subscriptionId) {
      return db.transaction(() => {
        const plan = getPlan(db, subscriptionId);
        if (!plan) {
          return "";
        }
        savePlan(db, { ...plan, collectionStoppedAt: ctx.clock() });
        const note = `Stripe will not charge ${describePlan(plan)} again. Collection is paused and its unpaid invoices are no longer collected. Nothing was cancelled. To undo it in Stripe, resume the subscription and collect those invoices yourself.`;
        recordOwnerNote(ctx, "collection_stopped", plan.userId, note, { subscriptionId });
        return note;
      });
    },
    listRunningPlans(userId) {
      return listPlans(db, userId).filter((plan) => isPlanRunning(plan));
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
      return findUserIdByStripeIdentifiers(db, input);
    },
    recordPaymentReference(input) {
      db.transaction(() => {
        recordBillingPaymentRef(db, {
          refId: input.refId,
          refType: input.refType,
          userId: input.userId,
          customerId: input.customerId,
          paymentKey: input.paymentKey,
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
